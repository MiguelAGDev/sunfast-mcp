// Solicitudes de camión (punto 4): referencia SF-0001, SF-0002… y aviso al canal del equipo (webhook).
// - La empresa sale SOLO de la identidad del token.
// - El aviso lleva solo: referencia, empresa, origen, destino, fecha, equipo y producto.
// - Si el aviso falla, se registra en el log (sin datos del cliente) y la referencia se devuelve igual.
// - Duplicados: la misma solicitud de la misma empresa en menos de 10 min devuelve la referencia ya creada,
//   sin gastar número ni volver a avisar, salvo que el usuario confirme que quiere otro camión (nueva: true).
// El contador vive en memoria: reiniciar el servidor lo regresa a SF-0001 (los tokens OAuth sí persisten).
import { claveCiudad, equipoDe, EQUIPOS, mismaCiudad, type Equipo } from "./cotizacion.js";
import { CIUDADES, normalizar, type Identidad } from "./data.js";

export interface Solicitud {
  referencia: string;
  empresa: string;
  origen: string;
  destino: string;
  fecha: string;
  equipo: Equipo;
  producto: string;
}

export interface Pedido {
  origen: string;
  destino: string;
  fecha: string;
  equipo: string;
  producto: string;
  nueva?: boolean;
}

export type ResultadoPedido =
  | { tipo: "registrada"; solicitud: Solicitud; avisado: boolean }
  | { tipo: "duplicada"; solicitud: Solicitud }
  | { tipo: "invalida"; motivo: string };

/** Envía el cuerpo JSON al webhook. Debe lanzar error si no se entregó. */
export type Enviar = (url: string, cuerpo: unknown) => Promise<void>;

const VENTANA_DUPLICADOS_MS = 10 * 60 * 1000;
const TIMEOUT_AVISO_MS = 5000;

/** Quita caracteres de control y colapsa espacios (texto libre que va al canal). */
const limpiar = (t: string) => t.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();

/** "hermosillo" → "Hermosillo, Son." si es una ciudad conocida; si no, el texto limpio tal cual. */
function ciudadOficial(texto: string): string {
  return CIUDADES.find((c) => mismaCiudad(texto, c)) ?? limpiar(texto);
}

/** AAAA-MM-DD y fecha real (rechaza 2026-02-30). */
function fechaValida(fecha: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false;
  const d = new Date(`${fecha}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === fecha;
}

const fechaCorta = (fecha: string) =>
  new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${fecha}T00:00:00Z`))
    .replace(".", "");

/** Línea legible del aviso: "Agrícola Demo Uno · Hermosillo, Son. → Tijuana, B.C. · 7 dic 2026 · Refrigerado · Uva de mesa". */
export function resumenAviso(s: Solicitud): string {
  return `${s.empresa} · ${s.origen} → ${s.destino} · ${fechaCorta(s.fecha)} · ${s.equipo} · ${s.producto}`;
}

const esDiscord = (url: string) => {
  const u = new URL(url);
  return /(^|\.)discord(app)?\.com$/.test(u.hostname) && u.pathname.startsWith("/api/webhooks/");
};

/**
 * Cuerpo del aviso según el destino. Mismos campos en ambos formatos.
 * - Discord: mensaje con tarjeta; allowed_mentions vacío para que un texto como "@everyone" no notifique a nadie.
 * - Cualquier otro (Slack, webhook.site, pruebas): JSON plano; "text" lo muestra Slack.
 */
export function cuerpoAviso(url: string, s: Solicitud): unknown {
  if (esDiscord(url)) {
    // Texto del cliente escapado: "[clic](https://…)" se ve literal, no como enlace disfrazado.
    const md = (t: string) => t.replace(/[\\*_~`|>[\]()#-]/g, "\\$&");
    return {
      username: "Sunfast",
      content: `🚚 Nueva solicitud **${s.referencia}**`,
      allowed_mentions: { parse: [] },
      embeds: [
        {
          title: `${md(s.origen)} → ${md(s.destino)}`,
          color: 0x0b6b66,
          fields: [
            { name: "Empresa", value: md(s.empresa), inline: true },
            { name: "Fecha", value: fechaCorta(s.fecha), inline: true },
            { name: "Equipo", value: s.equipo, inline: true },
            { name: "Producto", value: md(s.producto), inline: false },
          ],
          footer: { text: `Referencia ${s.referencia}` },
        },
      ],
    };
  }
  return {
    referencia: s.referencia,
    empresa: s.empresa,
    origen: s.origen,
    destino: s.destino,
    fecha: s.fecha,
    equipo: s.equipo,
    producto: s.producto,
    text: `🚚 ${s.referencia} · ${resumenAviso(s)}`,
  };
}

/** Envío real: POST JSON con timeout; cualquier respuesta no 2xx cuenta como falla. */
export const enviarJson: Enviar = async (url, cuerpo) => {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(TIMEOUT_AVISO_MS),
  });
  if (!r.ok) throw new Error(`status ${r.status}`);
};

const motivoDe = (e: unknown) =>
  e instanceof Error ? (e.name === "TimeoutError" ? "timeout" : e.message.startsWith("status ") ? e.message : "red") : "red";

export function crearRegistro(opciones: {
  webhookUrl: string | null;
  hoy: string;
  enviar?: Enviar;
  ahora?: () => number;
  log?: (linea: string) => void;
}) {
  const { webhookUrl, hoy, enviar = enviarJson, ahora = Date.now, log = console.log } = opciones;
  let contador = 0;
  const recientes = new Map<string, { solicitud: Solicitud; ts: number }>();

  return async function pedirCamion(quien: Identidad, pedido: Pedido): Promise<ResultadoPedido> {
    // 1. Solo clientes con empresa: el aviso siempre lleva la empresa del token.
    if (quien.rol !== "cliente" || typeof quien.empresa !== "string" || quien.empresa === "") {
      return { tipo: "invalida", motivo: "Solo las cuentas de cliente pueden pedir camión." };
    }
    // 2. Validaciones: nada de esto gasta número.
    const equipo = equipoDe(pedido.equipo);
    if (!equipo) return { tipo: "invalida", motivo: `Equipo no reconocido. Opciones: ${EQUIPOS.join(" o ")}.` };

    const fecha = pedido.fecha.trim();
    if (!fechaValida(fecha) || fecha < hoy) {
      return { tipo: "invalida", motivo: `La fecha debe ser hoy (${hoy}) o posterior, en formato AAAA-MM-DD.` };
    }
    const origen = ciudadOficial(pedido.origen);
    const destino = ciudadOficial(pedido.destino);
    if (!claveCiudad(origen) || !claveCiudad(destino)) {
      return { tipo: "invalida", motivo: "Indica la ciudad de origen y la de destino." };
    }
    if (claveCiudad(origen) === claveCiudad(destino)) {
      return { tipo: "invalida", motivo: "El origen y el destino deben ser ciudades distintas." };
    }
    const producto = limpiar(pedido.producto);
    if (!producto) return { tipo: "invalida", motivo: "Indica qué producto se va a transportar." };

    // 3. Duplicados (misma empresa, ruta, fecha, equipo y producto en la ventana).
    const clave = [quien.empresa, claveCiudad(origen), claveCiudad(destino), fecha, equipo, normalizar(producto)].join("|");
    const t = ahora();
    for (const [k, v] of recientes) if (t - v.ts > VENTANA_DUPLICADOS_MS) recientes.delete(k);
    const previa = recientes.get(clave);
    if (previa && !pedido.nueva) {
      log(`[pedir_camion] ${previa.solicitud.referencia} duplicada: no se creó otra`);
      return { tipo: "duplicada", solicitud: previa.solicitud };
    }

    // 4. Registrar (síncrono, antes de cualquier await: dos llamadas simultáneas no comparten número).
    contador += 1;
    const solicitud: Solicitud = {
      referencia: `SF-${String(contador).padStart(4, "0")}`,
      empresa: quien.empresa,
      origen,
      destino,
      fecha,
      equipo,
      producto,
    };
    recientes.set(clave, { solicitud, ts: t });

    // 5. Aviso al canal. Si falla, se registra y la referencia se devuelve igual.
    if (!webhookUrl) {
      log(`[pedir_camion] ${solicitud.referencia} aviso=sin_configurar`);
      return { tipo: "registrada", solicitud, avisado: false };
    }
    try {
      await enviar(webhookUrl, cuerpoAviso(webhookUrl, solicitud));
      log(`[pedir_camion] ${solicitud.referencia} aviso=ok`);
      return { tipo: "registrada", solicitud, avisado: true };
    } catch (e) {
      log(`[pedir_camion] ${solicitud.referencia} aviso=fallo motivo=${motivoDe(e)}`);
      return { tipo: "registrada", solicitud, avisado: false };
    }
  };
}
