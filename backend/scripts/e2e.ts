// Prueba de punta a punta del flujo OAuth + MCP, igual que lo hace claude.ai.
// Uso: npx tsx scripts/e2e.ts [URL_BASE] [--pedir]   (por defecto PUBLIC_URL del .env)
//   --pedir  también prueba pedir_camion: GASTA una referencia y manda un aviso real al canal.
//            Después, reinicia el servidor para que el juez reciba SF-0001.
// Usa las credenciales DEMO del archivo de datos (son datos de prueba, no secretos).
import "dotenv/config";
import { createHash, randomBytes } from "node:crypto";

const args = process.argv.slice(2);
const PEDIR = args.includes("--pedir");
const BASE = (args.find((a) => !a.startsWith("--")) ?? process.env.PUBLIC_URL ?? "http://localhost:3000").replace(/\/$/, "");
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
let fallas = 0;
const ok = (cond: boolean, msg: string) => {
  console.log(`${cond ? "✅" : "❌"} ${msg}`);
  if (!cond) fallas++;
};

async function login(email: string, codigo: string) {
  const reg = await fetch(`${BASE}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "e2e", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }),
  }).then((r) => r.json());
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({
    response_type: "code", client_id: reg.client_id, redirect_uri: REDIRECT, state: "xyz",
    code_challenge: challenge, code_challenge_method: "S256", resource: `${BASE}/mcp`,
  });
  const html = await fetch(`${BASE}/authorize?${q}`).then((r) => r.text());
  const solicitud = html.match(/name="solicitud" value="([^"]+)"/)?.[1];
  if (!solicitud) throw new Error("No apareció el formulario de login");
  const r = await fetch(`${BASE}/login`, {
    method: "POST", redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ solicitud, email, codigo }),
  });
  return { r, reg, verifier, solicitud };
}

async function token(reg: any, verifier: string, location: string) {
  const code = new URL(location).searchParams.get("code")!;
  return fetch(`${BASE}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code", code, code_verifier: verifier, client_id: reg.client_id,
      redirect_uri: REDIRECT, resource: `${BASE}/mcp`,
    }),
  });
}

async function mcp(access: string, method: string, params: object = {}) {
  const r = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${access}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const t = await r.text();
  const linea = t.split("\n").find((l) => l.startsWith("data: "));
  return JSON.parse(linea ? linea.slice(6) : t);
}

async function sesion(email: string, codigo: string) {
  const { r, reg, verifier } = await login(email, codigo);
  const loc = r.headers.get("location")!;
  const tk = await token(reg, verifier, loc).then((x) => x.json());
  return { tk, loc, reg };
}

const textoDe = (res: any) => res.result?.content?.[0]?.text ?? JSON.stringify(res);

console.log(`Probando ${BASE}\n`);

// 1. Sin token → 401 con resource_metadata
const r401 = await fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
ok(r401.status === 401 && /resource_metadata=/.test(r401.headers.get("www-authenticate") ?? ""), "Sin token: 401 + WWW-Authenticate");

// 2. Login incorrecto → no redirige
const malo = await login("ana@uno.example", "INCORRECTO");
ok(malo.r.status === 401 && !malo.r.headers.get("location"), "Código incorrecto: no emite código");

// 3. Login de Ana
const ana = await sesion("ana@uno.example", "UNO-DEMO-2026");
ok(new URL(ana.loc).searchParams.get("state") === "xyz", "Redirige con state");
ok(typeof ana.tk.access_token === "string", "Token emitido para Ana");

// 4. PKCE: verifier incorrecto → rechazado
{
  const { r, reg } = await login("ana@uno.example", "UNO-DEMO-2026");
  const t = await token(reg, "verificador-incorrecto-verificador-incorrecto-123", r.headers.get("location")!);
  ok(t.status === 400, "PKCE con verifier incorrecto: rechazado");
}

// 5. Herramientas
const lista = await mcp(ana.tk.access_token, "tools/list");
const nombres = lista.result.tools.map((t: any) => t.name);
ok(nombres.includes("mis_cargas"), `tools/list: ${nombres.join(", ")}`);
ok(!JSON.stringify(lista).includes('"empresa"'), "Ninguna herramienta tiene parámetro empresa");

const transito = textoDe(await mcp(ana.tk.access_token, "tools/call", { name: "mis_cargas", arguments: { estado: "en transito" } }));
const folios = [...transito.matchAll(/"folio": "(\d+)"/g)].map((m) => m[1]);
ok(folios.join() === "20418", `Ana en tránsito → [${folios}] (esperado 20418)`);

const todas = textoDe(await mcp(ana.tk.access_token, "tools/call", { name: "mis_cargas", arguments: {} }));
const foliosAna = [...todas.matchAll(/"folio": "(\d+)"/g)].map((m) => m[1]).sort();
ok(foliosAna.join() === "20390,20402,20418,20425", `Ana todas → [${foliosAna}]`);

// 6. Búsqueda de fugas en todo lo que vio Ana
const vistoAna = JSON.stringify(lista) + transito + todas;
for (const prohibido of ["costo", "proveedor", "interno", "20431", "20377", "Empaques", "Alfa", "Beta", "Gamma", "64000", "Factura del proveedor", "Pago al proveedor"]) {
  ok(!vistoAna.toLowerCase().includes(prohibido.toLowerCase()), `Sin fuga: "${prohibido}"`);
}

// 6b. Candado (punto 2): folio ajeno = folio inexistente
const rastrear = (tk: string, folio: string) => mcp(tk, "tools/call", { name: "rastrear_carga", arguments: { folio } });
const r20431 = await rastrear(ana.tk.access_token, "20431");
const r99999 = await rastrear(ana.tk.access_token, "99999");
ok(textoDe(r20431) === "No encuentro esa carga en tu cuenta.", `Ana rastrea 20431 → "${textoDe(r20431)}"`);
ok(JSON.stringify(r20431) === JSON.stringify(r99999), "20431 (ajena) idéntica a 99999 (inexistente)");
const r20418 = textoDe(await rastrear(ana.tk.access_token, "20418"));
ok(r20418.includes('"folio": "20418"'), "Ana rastrea 20418 → la encuentra");
for (const prohibido of ["costo", "proveedor", "interno", "64000", "Alfa"]) {
  ok(!r20418.toLowerCase().includes(prohibido.toLowerCase()), `Rastreo 20418 sin fuga: "${prohibido}"`);
}

// 6c. Cotizar (punto 3)
const cotizar = async (origen: string, destino: string, equipo: string) =>
  textoDe(await mcp(ana.tk.access_token, "tools/call", { name: "cotizar", arguments: { origen, destino, equipo } }));
const gdl = await cotizar("Guadalajara", "Ensenada", "seco");
ok(gdl.includes("$75,000 MXN por viaje, sin IVA"), `Cotiza GDL → Ensenada seco → ${JSON.parse(gdl).resumen ?? gdl}`);
for (const prohibido of ["costo", "proveedor", "64000", "66000", "68000", "Alfa", "margen"]) {
  ok(!gdl.toLowerCase().includes(prohibido.toLowerCase()), `Cotización sin fuga: "${prohibido}"`);
}
const cul = await cotizar("Culiacán", "Ensenada", "Seco");
ok(/ejecutivo/.test(cul), `Culiacán → Ensenada → "${cul}"`);

// 6d. Pedir camión (punto 4), solo con --pedir
if (PEDIR) {
  const pedido = { origen: "Hermosillo", destino: "Tijuana", fecha: "2026-12-07", equipo: "refrigerado", producto: "uva de mesa" };
  const pedir = async () =>
    JSON.parse(textoDe(await mcp(ana.tk.access_token, "tools/call", { name: "pedir_camion", arguments: pedido })));
  const p1 = await pedir();
  ok(/^SF-\d{4}$/.test(p1.referencia), `Pedir camión → ${p1.referencia} · ${p1.aviso}`);
  ok(p1.aviso === "El equipo de Sunfast ya recibió el aviso.", "El aviso llegó al canal (revisa Discord)");
  const p2 = await pedir();
  ok(p2.referencia === p1.referencia && p2.estado === "Ya registrada", `Repetida → misma referencia ${p2.referencia}`);
  console.log("⚠️  Reinicia el servidor para que el juez reciba SF-0001.");
} else {
  console.log("ℹ️  pedir_camion no probado (usa --pedir; gasta una referencia).");
}

// 7. Beto solo ve lo suyo
const beto = await sesion("beto@dos.example", "DOS-DEMO-2026");
const vb = textoDe(await mcp(beto.tk.access_token, "tools/call", { name: "mis_cargas", arguments: {} }));
const foliosBeto = [...vb.matchAll(/"folio": "(\d+)"/g)].map((m) => m[1]).sort();
ok(foliosBeto.join() === "20377,20431", `Beto todas → [${foliosBeto}]`);

// 8. Token inventado → 401
const falso = await fetch(`${BASE}/mcp`, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer inventado" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
});
ok(falso.status === 401, "Token inventado: 401");

// 9. redirect_uri no registrada → rechazada antes del login
{
  const reg = await fetch(`${BASE}/register`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "e2e", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }),
  }).then((r) => r.json());
  const q = new URLSearchParams({
    response_type: "code", client_id: reg.client_id, redirect_uri: "https://atacante.example/cb",
    code_challenge: "x".repeat(43), code_challenge_method: "S256",
  });
  const r = await fetch(`${BASE}/authorize?${q}`, { redirect: "manual" });
  ok(r.status === 400, "redirect_uri ajena: 400");
}

console.log(fallas === 0 ? "\nTODO OK" : `\n${fallas} FALLA(S)`);
process.exit(fallas === 0 ? 0 : 1);
