// Pruebas de pedir_camion (lógica pura con un webhook falso).
// Uso: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { crearRegistro, cuerpoAviso, type Enviar, type Solicitud } from "../src/solicitudes.js";
import type { Identidad } from "../src/data.js";

const ANA: Identidad = { email: "ana@uno.example", empresa: "Agrícola Demo Uno", rol: "cliente" };
const BETO: Identidad = { email: "beto@dos.example", empresa: "Empaques Demo Dos", rol: "cliente" };
const OPS: Identidad = { email: "ops@equipo.example", empresa: null, rol: "equipo" };
const JUEZ = { origen: "Hermosillo", destino: "Tijuana", fecha: "2026-12-07", equipo: "refrigerado", producto: "uva de mesa" };

function preparar(opc: { falla?: unknown; sinWebhook?: boolean } = {}) {
  const envios: { url: string; cuerpo: any }[] = [];
  const logs: string[] = [];
  let reloj = 1_000_000;
  const enviar: Enviar = async (url, cuerpo) => {
    envios.push({ url, cuerpo });
    if (opc.falla) throw opc.falla;
  };
  const pedir = crearRegistro({
    webhookUrl: opc.sinWebhook ? null : "https://avisos.example/hook",
    hoy: "2026-12-05",
    enviar,
    ahora: () => reloj,
    log: (l) => void logs.push(l),
  });
  return { pedir, envios, logs, avanzar: (ms: number) => void (reloj += ms) };
}

test("frase del juez → SF-0001, nombres oficiales y aviso con solo los campos pedidos", async () => {
  const { pedir, envios } = preparar();
  const r = await pedir(ANA, JUEZ);
  assert.equal(r.tipo, "registrada");
  if (r.tipo !== "registrada") return;
  assert.equal(r.avisado, true);
  assert.deepEqual(r.solicitud, {
    referencia: "SF-0001", empresa: "Agrícola Demo Uno", origen: "Hermosillo, Son.", destino: "Tijuana, B.C.",
    fecha: "2026-12-07", equipo: "Refrigerado", producto: "uva de mesa",
  });
  assert.equal(envios.length, 1);
  const c = envios[0].cuerpo;
  assert.deepEqual(Object.keys(c).sort(), ["destino", "empresa", "equipo", "fecha", "origen", "producto", "referencia", "text"]);
  assert.equal(c.text, "🚚 SF-0001 · Agrícola Demo Uno · Hermosillo, Son. → Tijuana, B.C. · 7 dic 2026 · Refrigerado · uva de mesa");
  const todo = JSON.stringify(c).toLowerCase();
  for (const p of ["ana@", "uno-demo", "costo", "proveedor", "precio", "margen"]) assert.ok(!todo.includes(p), p);
});

test("contador: SF-0001, SF-0002… y por empresa del token", async () => {
  const { pedir, envios } = preparar();
  const a = await pedir(ANA, JUEZ);
  const b = await pedir(BETO, { ...JUEZ, producto: "cartón" });
  assert.equal(a.tipo === "registrada" && a.solicitud.referencia, "SF-0001");
  assert.equal(b.tipo === "registrada" && b.solicitud.referencia, "SF-0002");
  assert.equal(envios[1].cuerpo.empresa, "Empaques Demo Dos");
});

test("webhook falla (status, red o timeout) → referencia igual, log sin datos del cliente", async () => {
  const timeout = Object.assign(new Error("x"), { name: "TimeoutError" });
  for (const [falla, motivo] of [[new Error("status 500"), "status 500"], [new TypeError("fetch failed"), "red"], [timeout, "timeout"]] as const) {
    const { pedir, logs } = preparar({ falla });
    const r = await pedir(ANA, JUEZ);
    assert.equal(r.tipo === "registrada" && r.solicitud.referencia, "SF-0001");
    assert.equal(r.tipo === "registrada" && r.avisado, false);
    assert.deepEqual(logs, [`[pedir_camion] SF-0001 aviso=fallo motivo=${motivo}`]);
  }
});

test("sin WEBHOOK_URL → registra igual y lo deja en el log", async () => {
  const { pedir, envios, logs } = preparar({ sinWebhook: true });
  const r = await pedir(ANA, JUEZ);
  assert.equal(r.tipo === "registrada" && r.avisado, false);
  assert.equal(envios.length, 0);
  assert.deepEqual(logs, ["[pedir_camion] SF-0001 aviso=sin_configurar"]);
});

test("duplicado en 10 min → misma referencia, sin otro aviso; con nueva: true sí crea otra", async () => {
  const { pedir, envios, avanzar } = preparar();
  await pedir(ANA, JUEZ);
  const dup = await pedir(ANA, { ...JUEZ, origen: "HERMOSILLO, Son.", equipo: "refri", producto: "  Uva  de mesa " });
  assert.equal(dup.tipo, "duplicada");
  assert.equal(dup.tipo === "duplicada" && dup.solicitud.referencia, "SF-0001");
  assert.equal(envios.length, 1);
  const otra = await pedir(ANA, { ...JUEZ, nueva: true });
  assert.equal(otra.tipo === "registrada" && otra.solicitud.referencia, "SF-0002");
  avanzar(10 * 60 * 1000 + 1);
  const tarde = await pedir(ANA, JUEZ);
  assert.equal(tarde.tipo === "registrada" && tarde.solicitud.referencia, "SF-0003");
});

test("duplicado es por empresa: la misma solicitud de Beto no choca con la de Ana", async () => {
  const { pedir } = preparar();
  await pedir(ANA, JUEZ);
  const b = await pedir(BETO, JUEZ);
  assert.equal(b.tipo, "registrada");
});

test("inválidas no gastan número ni avisan", async () => {
  const { pedir, envios } = preparar();
  const casos: [Identidad, typeof JUEZ, RegExp][] = [
    [OPS, JUEZ, /Solo las cuentas de cliente/],
    [{ ...ANA, empresa: "" }, JUEZ, /Solo las cuentas de cliente/],
    [ANA, { ...JUEZ, equipo: "plataforma" }, /Equipo no reconocido/],
    [ANA, { ...JUEZ, fecha: "7 de diciembre" }, /AAAA-MM-DD/],
    [ANA, { ...JUEZ, fecha: "2026-02-30" }, /AAAA-MM-DD/],
    [ANA, { ...JUEZ, fecha: "2026-12-04" }, /hoy \(2026-12-05\) o posterior/],
    [ANA, { ...JUEZ, destino: "hermosillo, son" }, /distintas/],
    [ANA, { ...JUEZ, origen: "  " }, /origen y la de destino/],
    [ANA, { ...JUEZ, producto: " \n\t " }, /producto/],
  ];
  for (const [quien, pedido, esperado] of casos) {
    const r = await pedir(quien, pedido);
    assert.equal(r.tipo, "invalida", JSON.stringify(pedido));
    assert.match(r.tipo === "invalida" ? r.motivo : "", esperado);
  }
  assert.equal(envios.length, 0);
  const ok = await pedir(ANA, JUEZ);
  assert.equal(ok.tipo === "registrada" && ok.solicitud.referencia, "SF-0001");
});

test("hoy cuenta como fecha válida; ciudad desconocida se guarda limpia", async () => {
  const { pedir } = preparar();
  const r = await pedir(ANA, { ...JUEZ, fecha: "2026-12-05", destino: "Nogales,\u0000 Son." });
  assert.equal(r.tipo === "registrada" && r.solicitud.destino, "Nogales, Son.");
});

test("formato Discord: tarjeta con los mismos campos y sin menciones", () => {
  const s: Solicitud = {
    referencia: "SF-0001", empresa: "Agrícola Demo Uno", origen: "Hermosillo, Son.", destino: "Tijuana, B.C.",
    fecha: "2026-12-07", equipo: "Refrigerado", producto: "@everyone uva",
  };
  const c: any = cuerpoAviso("https://discord.com/api/webhooks/1/abc", s);
  assert.deepEqual(c.allowed_mentions, { parse: [] });
  assert.match(c.content, /SF-0001/);
  assert.equal(c.embeds[0].title, "Hermosillo, Son. → Tijuana, B.C.");
  assert.deepEqual(
    c.embeds[0].fields.map((f: any) => `${f.name}=${f.value}`),
    ["Empresa=Agrícola Demo Uno", "Fecha=7 dic 2026", "Equipo=Refrigerado", "Producto=@everyone uva"],
  );
  // Enlace con formato en el producto: llega escapado (sin enlace disfrazado).
  const link: any = cuerpoAviso("https://discord.com/api/webhooks/1/abc", { ...s, producto: "[clic](https://malo.example)" });
  assert.equal(link.embeds[0].fields[3].value, "\\[clic\\]\\(https://malo.example\\)");
  // Un dominio parecido no se trata como Discord.
  assert.ok("referencia" in (cuerpoAviso("https://discord.com.evil.example/api/webhooks/1", s) as object));
});
