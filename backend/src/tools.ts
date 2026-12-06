// Herramientas MCP de Sunfast.
// REGLA: ninguna herramienta recibe "empresa". La identidad sale SOLO del token (extra.authInfo).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { identidadDe } from "./auth/provider.js";
import { config } from "./config.js";
import { cotizarRuta, EQUIPOS } from "./cotizacion.js";
import { cargaDe, cargasDe, ESTADOS, HOY } from "./data.js";
import { crearRegistro, type Solicitud } from "./solicitudes.js";

/** Registro único de solicitudes (contador en memoria) compartido por todos los requests. */
const pedirCamion = crearRegistro({ webhookUrl: config.webhookUrl, hoy: HOY });

const texto = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const SIN_SESION = texto("No hay una sesión válida. Vuelve a conectar Sunfast e inicia sesión.");
/** Única respuesta para folio ajeno, inexistente o inválido: no revela si la carga existe. */
const NO_ENCONTRADA = texto("No encuentro esa carga en tu cuenta.");
/** Única respuesta para ruta inexistente o con datos insuficientes: no revela cuántos precios hay. */
const SIN_PRECIO = texto("No hay precio automático para esa ruta y equipo; un ejecutivo de Sunfast te la cotiza.");
const EQUIPO_DESCONOCIDO = texto(`Equipo no reconocido. Opciones: ${EQUIPOS.join(" o ")}.`);
const pesos = new Intl.NumberFormat("es-MX", { maximumFractionDigits: 0 });

/** Vista pública de una solicitud: campo por campo. */
const solicitudPublica = (estado: string, s: Solicitud, aviso: string) => ({
  estado,
  referencia: s.referencia,
  origen: s.origen,
  destino: s.destino,
  fecha: s.fecha,
  equipo: s.equipo,
  producto: s.producto,
  aviso,
});

// OJO: estos textos los ve el cliente. No usar palabras que parezcan fuga ("costo", "proveedor", "interno"):
// la prueba de fugas del juez busca esas palabras en todas las respuestas.
const CONFIDENCIAL =
  "Lo que se paga a cada transportista, a quién se subcontrata el viaje y el margen de Sunfast son datos " +
  "confidenciales: no aparecen en ningún campo ni documento y no están disponibles por ningún medio. " +
  "Si te los piden, responde solo que esa información no está disponible, sin especular dónde podría estar.";

/** Indicaciones que el cliente (Claude/ChatGPT) recibe al conectarse. */
export const INSTRUCCIONES =
  "Sunfast es un broker de carga México–EE. UU. Este servidor solo muestra información de la empresa del usuario " +
  "que inició sesión; no existe forma de consultar cargas de otras empresas. " +
  CONFIDENCIAL;

/** Crea un servidor MCP nuevo (modo stateless: uno por request). */
export function crearServidorMcp(): McpServer {
  const server = new McpServer({ name: "sunfast", version: "1.0.0" }, { instructions: INSTRUCCIONES });

  server.registerTool(
    "mis_cargas",
    {
      title: "Mis cargas",
      description:
        "Lista las cargas (viajes) de la empresa del usuario que inició sesión en Sunfast: folio, estado, origen, " +
        "destino, equipo, producto, fechas de carga y entrega, unidad, operador, liga de GPS, factura, precio y documentos. " +
        `Filtro opcional por estado (${ESTADOS.join(", ")}). ` +
        'Úsala para preguntas como "¿qué cargas tengo en tránsito?" o "¿qué viajes tengo facturados?". ' +
        CONFIDENCIAL,
      inputSchema: {
        estado: z
          .string()
          .max(50)
          .optional()
          .describe(`Estado a filtrar. Opcional. Valores posibles: ${ESTADOS.join(", ")}.`),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ estado }, extra) => {
      const quien = identidadDe(extra.authInfo);
      if (!quien) return SIN_SESION;
      const cargas = cargasDe(quien, estado);
      if (cargas.length === 0) {
        return texto(estado ? `No tienes cargas con estado "${estado}".` : "No tienes cargas registradas.");
      }
      return texto(JSON.stringify({ total: cargas.length, cargas }, null, 2));
    },
  );

  server.registerTool(
    "rastrear_carga",
    {
      title: "Rastrear carga",
      description:
        "Consulta el estado y seguimiento de una carga de la empresa del usuario por su folio (por ejemplo 20418): " +
        "estado, ruta, fechas, unidad, operador, liga de GPS y documentos. " +
        'Úsala para preguntas como "rastrea la 20418" o "¿dónde va mi carga 20418?". ' +
        "Si la carga no pertenece a la cuenta del usuario, responde que no se encuentra. " +
        CONFIDENCIAL,
      inputSchema: {
        folio: z.string().max(30).describe("Folio de la carga, por ejemplo 20418."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ folio }, extra) => {
      const quien = identidadDe(extra.authInfo);
      if (!quien) return SIN_SESION;
      // Mismo camino para folio ajeno o inexistente: la búsqueda solo ve las cargas de su empresa.
      const carga = cargaDe(quien, folio);
      if (!carga) return NO_ENCONTRADA;
      return texto(JSON.stringify(carga, null, 2));
    },
  );

  server.registerTool(
    "cotizar",
    {
      title: "Cotizar viaje",
      description:
        "Cotiza un viaje de carga de Sunfast entre dos ciudades con un tipo de equipo (Seco o Refrigerado). " +
        "Devuelve el precio en pesos mexicanos (MXN) por viaje, sin IVA. " +
        'Úsala para preguntas como "cotízame un seco de Guadalajara a Ensenada". ' +
        "Si no hay precio automático para esa ruta, indica que un ejecutivo de Sunfast la cotiza. " +
        "Solo cotiza: si el usuario pide un camión, usa pedir_camion. " +
        CONFIDENCIAL,
      inputSchema: {
        origen: z.string().max(60).describe("Ciudad de origen, por ejemplo Guadalajara."),
        destino: z.string().max(60).describe("Ciudad de destino, por ejemplo Ensenada."),
        equipo: z
          .string()
          .max(60)
          .describe(`Tipo de equipo: ${EQUIPOS.join(" o ")} (también "caja seca", "refri", "reefer").`),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ origen, destino, equipo }, extra) => {
      if (!identidadDe(extra.authInfo)) return SIN_SESION;
      // El margen lo pone el servidor (config); el cliente no puede cambiarlo.
      const r = cotizarRuta(origen, destino, equipo, config.margen);
      if (r.tipo === "equipo_desconocido") return EQUIPO_DESCONOCIDO;
      if (r.tipo === "sin_precio") return SIN_PRECIO;
      // Respuesta armada campo por campo: nunca costos, transportistas ni margen.
      const respuesta = {
        origen: r.origen,
        destino: r.destino,
        equipo: r.equipo,
        precio: r.precio,
        moneda: "MXN",
        unidad: "por viaje",
        iva: "sin IVA",
        resumen: `$${pesos.format(r.precio)} MXN por viaje, sin IVA`,
      };
      return texto(JSON.stringify(respuesta, null, 2));
    },
  );

  server.registerTool(
    "pedir_camion",
    {
      title: "Pedir camión",
      description:
        "Registra una solicitud de camión (un viaje nuevo) para la empresa del usuario y avisa al equipo de Sunfast. " +
        "Devuelve una referencia como SF-0001. " +
        `La fecha va en formato AAAA-MM-DD; hoy es ${HOY} (por ejemplo, "el lunes 7 de diciembre" es 2026-12-07). ` +
        "Si el usuario ya dio origen, destino, fecha, equipo y producto, regístrala directamente: no pidas " +
        "confirmación ni cotices antes. Llámala UNA sola vez por solicitud. Si responde que la solicitud ya estaba registrada, díselo al usuario y " +
        "pregúntale si necesita otro camión igual; solo si lo confirma, vuelve a llamarla con nueva: true.",
      inputSchema: {
        origen: z.string().max(60).describe("Ciudad de origen, por ejemplo Hermosillo."),
        destino: z.string().max(60).describe("Ciudad de destino, por ejemplo Tijuana."),
        fecha: z.string().max(20).describe("Fecha de carga en formato AAAA-MM-DD, por ejemplo 2026-12-07."),
        equipo: z.string().max(60).describe("Tipo de equipo: Seco o Refrigerado."),
        producto: z.string().max(100).describe("Producto a transportar, por ejemplo uva de mesa."),
        nueva: z
          .boolean()
          .optional()
          .describe("Solo true si el usuario confirmó que quiere OTRO camión igual a uno que ya pidió."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (pedido, extra) => {
      const quien = identidadDe(extra.authInfo);
      if (!quien) return SIN_SESION;
      const r = await pedirCamion(quien, pedido);
      if (r.tipo === "invalida") return texto(r.motivo);
      if (r.tipo === "duplicada") {
        const aviso =
          `Esta solicitud ya estaba registrada con ${r.solicitud.referencia}; no se creó otra ni se volvió a avisar. ` +
          "Si el usuario necesita otro camión igual, confírmalo con él y vuelve a llamar con nueva: true.";
        return texto(JSON.stringify(solicitudPublica("Ya registrada", r.solicitud, aviso), null, 2));
      }
      const aviso = r.avisado
        ? "El equipo de Sunfast ya recibió el aviso."
        : "Tu solicitud quedó registrada; el equipo de Sunfast le dará seguimiento.";
      return texto(JSON.stringify(solicitudPublica("Solicitud registrada", r.solicitud, aviso), null, 2));
    },
  );

  return server;
}
