// Pruebas de seguridad del proveedor OAuth.
// Corre aislado: archivo de estado temporal y servidor Express local en un puerto de prueba.
// Uso: npm test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";

// --- Entorno de prueba ANTES de importar el código (config se lee al importar) ---
const PUERTO = 38123;
const BASE = `http://localhost:${PUERTO}`;
const dirTmp = mkdtempSync(join(tmpdir(), "sunfast-test-"));
const archivoEstado = join(dirTmp, "oauth.json");
process.env.PUBLIC_URL = BASE;
process.env.OAUTH_STATE_FILE = archivoEstado;

const { provider, completarLogin, identidadDe } = await import("../src/auth/provider.js");
const { validarCredenciales } = await import("../src/data.js");
const express = (await import("express")).default;
const { mcpAuthRouter } = await import("@modelcontextprotocol/sdk/server/auth/router.js");
const { requireBearerAuth } = await import("@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js");

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ANA = { email: "ana@uno.example", empresa: "Agrícola Demo Uno", rol: "cliente" as const };
const BETO = { email: "beto@dos.example", empresa: "Empaques Demo Dos", rol: "cliente" as const };

// Respuesta falsa de Express para llamar provider.authorize directo.
function resFalsa() {
  const r: any = { headers: {} as Record<string, string>, body: "", statusCode: 0 };
  r.setHeader = (k: string, v: string) => ((r.headers[k.toLowerCase()] = v), r);
  r.status = (c: number) => ((r.statusCode = c), r);
  r.type = () => r;
  r.send = (b: string) => ((r.body = b), r);
  return r;
}

let n = 0;
async function nuevoCliente(nombre = "prueba") {
  return provider.clientsStore.registerClient!({
    client_id: `cliente-${++n}-${randomBytes(4).toString("hex")}`,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: nombre,
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: "none",
  } as any);
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/** authorize directo + login; devuelve el code emitido. */
async function codigoPara(cliente: any, identidad = ANA, challenge = pkce().challenge, state = "s1") {
  const res = resFalsa();
  await provider.authorize(cliente, { redirectUri: REDIRECT, codeChallenge: challenge, state, scopes: [] }, res);
  const solicitud = res.body.match(/name="solicitud" value="([^"]+)"/)![1];
  const r = completarLogin(solicitud, identidad);
  assert.equal(r.tipo, "redirigir");
  return new URL((r as any).url).searchParams.get("code")!;
}

// --- Servidor local con las rutas OAuth reales del SDK + middleware bearer ---
let server: Server;
before(async () => {
  const app = express();
  app.use(mcpAuthRouter({ provider, issuerUrl: new URL(BASE), resourceServerUrl: new URL(`${BASE}/mcp`) }));
  app.post("/mcp", requireBearerAuth({ verifier: provider }), (req, res) => {
    res.json({ identidad: identidadDe(req.auth) });
  });
  await new Promise<void>((ok) => (server = app.listen(PUERTO, () => ok())));
});
after(() => {
  server?.close();
  rmSync(dirTmp, { recursive: true, force: true });
});

// ======================= Clientes =======================

test("clientes: id desconocido o de prototipo no existe", async () => {
  assert.equal(await provider.clientsStore.getClient("no-existe"), undefined);
  for (const malo of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
    assert.equal(await provider.clientsStore.getClient(malo), undefined, malo);
  }
});

// ======================= Página de login =======================

test("authorize: muestra formulario sin cache y escapa el nombre del cliente (XSS)", async () => {
  const cliente = await nuevoCliente('<script>alert(1)</script>"><img src=x>');
  const res = resFalsa();
  await provider.authorize(cliente, { redirectUri: REDIRECT, codeChallenge: pkce().challenge, scopes: [] }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["cache-control"], "no-store");
  assert.ok(!res.body.includes("<script>alert"), "el nombre del cliente no debe inyectar HTML");
  assert.ok(res.body.includes("&lt;script&gt;"));
  assert.ok(!/redirect_uri|claude\.ai\/api/.test(res.body), "la redirect_uri no viaja en el formulario");
});

test("authorize: rechaza tokens para otro recurso", async () => {
  const cliente = await nuevoCliente();
  await assert.rejects(
    provider.authorize(
      cliente,
      { redirectUri: REDIRECT, codeChallenge: "x", scopes: [], resource: new URL("https://otro.example/mcp") },
      resFalsa(),
    ),
    /Recurso no válido/,
  );
});

// ======================= Login =======================

test("login: solicitud inexistente → vencida", () => {
  assert.equal(completarLogin("inventada", ANA).tipo, "vencida");
  assert.equal(completarLogin("", ANA).tipo, "vencida");
});

test("login: credenciales validadas contra los datos", () => {
  assert.equal(validarCredenciales("ana@uno.example", "UNO-DEMO-2026")?.empresa, "Agrícola Demo Uno");
  assert.equal(validarCredenciales("ana@uno.example", "DOS-DEMO-2026"), null, "código de otro usuario");
  assert.equal(validarCredenciales("ana@uno.example", ""), null);
  assert.equal(validarCredenciales("nadie@x.example", "UNO-DEMO-2026"), null);
});

test("login: 5 intentos fallidos invalidan la solicitud (anti fuerza bruta)", async () => {
  const cliente = await nuevoCliente();
  const res = resFalsa();
  await provider.authorize(cliente, { redirectUri: REDIRECT, codeChallenge: pkce().challenge, scopes: [] }, res);
  const solicitud = res.body.match(/name="solicitud" value="([^"]+)"/)![1];
  for (let i = 1; i <= 4; i++) assert.equal(completarLogin(solicitud, null).tipo, "error", `intento ${i}`);
  assert.equal(completarLogin(solicitud, null).tipo, "vencida", "5º intento");
  assert.equal(completarLogin(solicitud, ANA).tipo, "vencida", "ni con la contraseña correcta después");
});

test("login: redirige SOLO a la redirect_uri guardada, con code y state; la solicitud no se reutiliza", async () => {
  const cliente = await nuevoCliente();
  const res = resFalsa();
  await provider.authorize(cliente, { redirectUri: REDIRECT, codeChallenge: pkce().challenge, state: "abc", scopes: [] }, res);
  const solicitud = res.body.match(/name="solicitud" value="([^"]+)"/)![1];
  const r = completarLogin(solicitud, ANA) as { tipo: "redirigir"; url: string };
  const url = new URL(r.url);
  assert.equal(url.origin + url.pathname, REDIRECT);
  assert.equal(url.searchParams.get("state"), "abc");
  assert.ok((url.searchParams.get("code") ?? "").length >= 40, "código largo y aleatorio");
  assert.ok(!r.url.includes("Agr") && !r.url.includes("ana@"), "la URL no lleva datos del usuario");
  assert.equal(completarLogin(solicitud, ANA).tipo, "vencida", "solicitud de un solo uso");
});

// ======================= Códigos de autorización =======================

test("código: ligado al cliente que lo pidió", async () => {
  const a = await nuevoCliente();
  const b = await nuevoCliente();
  const code = await codigoPara(a);
  await assert.rejects(provider.challengeForAuthorizationCode(b, code), /inválido/);
  await assert.rejects(provider.exchangeAuthorizationCode(b, code), /inválido/);
  // el intento del cliente equivocado también lo quema
  await assert.rejects(provider.exchangeAuthorizationCode(a, code), /inválido/);
});

test("código: un solo uso", async () => {
  const c = await nuevoCliente();
  const code = await codigoPara(c);
  const tk = await provider.exchangeAuthorizationCode(c, code, undefined, REDIRECT);
  assert.ok(tk.access_token);
  await assert.rejects(provider.exchangeAuthorizationCode(c, code, undefined, REDIRECT), /inválido/);
});

test("código: redirect_uri distinta en /token se rechaza", async () => {
  const c = await nuevoCliente();
  const code = await codigoPara(c);
  await assert.rejects(provider.exchangeAuthorizationCode(c, code, undefined, "https://atacante.example/cb"), /no coincide/);
});

test("código: recurso ajeno en /token se rechaza", async () => {
  const c = await nuevoCliente();
  const code = await codigoPara(c);
  await assert.rejects(
    provider.exchangeAuthorizationCode(c, code, undefined, REDIRECT, new URL("https://otro.example/mcp")),
    /Recurso no válido/,
  );
});

test("código: vence a los 5 minutos", async (t) => {
  const c = await nuevoCliente();
  const code = await codigoPara(c);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 6 * 60 * 1000 });
  await assert.rejects(provider.exchangeAuthorizationCode(c, code), /vencido/);
});

// ======================= Tokens =======================

test("token: lleva la identidad de quien inició sesión (empresa sale solo del token)", async () => {
  const c = await nuevoCliente();
  const tkAna = await provider.exchangeAuthorizationCode(c, await codigoPara(c, ANA));
  const tkBeto = await provider.exchangeAuthorizationCode(c, await codigoPara(c, BETO));
  assert.deepEqual(identidadDe(await provider.verifyAccessToken(tkAna.access_token)), ANA);
  assert.deepEqual(identidadDe(await provider.verifyAccessToken(tkBeto.access_token)), BETO);
  assert.notEqual(tkAna.access_token, tkBeto.access_token);
});

test("token: inventado, vacío o refresh usado como access → rechazado", async () => {
  const c = await nuevoCliente();
  const tk = await provider.exchangeAuthorizationCode(c, await codigoPara(c));
  for (const malo of ["inventado", "", "__proto__", tk.refresh_token!]) {
    await assert.rejects(provider.verifyAccessToken(malo), /inválido/, `token "${malo.slice(0, 10)}"`);
  }
});

test("token: access vence a la hora", async (t) => {
  const c = await nuevoCliente();
  const tk = await provider.exchangeAuthorizationCode(c, await codigoPara(c));
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 61 * 60 * 1000 });
  await assert.rejects(provider.verifyAccessToken(tk.access_token), /vencido/);
});

test("refresh: rota (un solo uso) y está ligado al cliente", async () => {
  const a = await nuevoCliente();
  const b = await nuevoCliente();
  const tk = await provider.exchangeAuthorizationCode(a, await codigoPara(a));
  await assert.rejects(provider.exchangeRefreshToken(b, tk.refresh_token!), /inválido/, "otro cliente");
  const nuevo = await provider.exchangeRefreshToken(a, tk.refresh_token!);
  assert.deepEqual(identidadDe(await provider.verifyAccessToken(nuevo.access_token)), ANA, "conserva identidad");
  await assert.rejects(provider.exchangeRefreshToken(a, tk.refresh_token!), /inválido/, "reuso");
});

test("revocar: solo el dueño puede revocar su token", async () => {
  const a = await nuevoCliente();
  const b = await nuevoCliente();
  const tk = await provider.exchangeAuthorizationCode(a, await codigoPara(a));
  await provider.revokeToken!(b, { token: tk.access_token });
  assert.ok(await provider.verifyAccessToken(tk.access_token), "otro cliente no lo revoca");
  await provider.revokeToken!(a, { token: tk.access_token });
  await assert.rejects(provider.verifyAccessToken(tk.access_token), /inválido/);
});

test("identidadDe: sin identidad o rol desconocido → null", () => {
  assert.equal(identidadDe(undefined), null);
  assert.equal(identidadDe({ token: "t", clientId: "c", scopes: [] }), null);
  assert.equal(identidadDe({ token: "t", clientId: "c", scopes: [], extra: { identidad: { rol: "admin" } } }), null);
});

// ======================= Fugas en disco =======================

test("estado en disco: sin tokens en claro ni códigos de acceso", async () => {
  const c = await nuevoCliente();
  const tk = await provider.exchangeAuthorizationCode(c, await codigoPara(c));
  const disco = readFileSync(archivoEstado, "utf8");
  assert.ok(!disco.includes(tk.access_token), "access token en claro");
  assert.ok(!disco.includes(tk.refresh_token!), "refresh token en claro");
  for (const secreto of ["UNO-DEMO-2026", "DOS-DEMO-2026", "EQUIPO-DEMO-2026", "costo", "proveedor"]) {
    assert.ok(!disco.includes(secreto), secreto);
  }
});

// ======================= Flujo HTTP real con las rutas del SDK =======================

async function registrarHttp() {
  const r = await fetch(`${BASE}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "http", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }),
  });
  assert.equal(r.status, 201);
  return r.json();
}

function urlAuthorize(clientId: string, extra: Record<string, string>) {
  return `${BASE}/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, ...extra })}`;
}

test("HTTP: redirect_uri no registrada → 400 sin formulario", async () => {
  const reg = await registrarHttp();
  const r = await fetch(
    urlAuthorize(reg.client_id, { redirect_uri: "https://atacante.example/cb", code_challenge: pkce().challenge, code_challenge_method: "S256" }),
    { redirect: "manual" },
  );
  assert.equal(r.status, 400);
  assert.ok(!(await r.text()).includes("solicitud"));
});

test("HTTP: client_id inventado → 400", async () => {
  const r = await fetch(urlAuthorize("inventado", { redirect_uri: REDIRECT, code_challenge: pkce().challenge, code_challenge_method: "S256" }), { redirect: "manual" });
  assert.equal(r.status, 400);
});

test("HTTP: sin PKCE o con método plain → no hay login", async () => {
  const reg = await registrarHttp();
  const casos: Record<string, string>[] = [{}, { code_challenge: "abc", code_challenge_method: "plain" }];
  for (const extra of casos) {
    const r = await fetch(urlAuthorize(reg.client_id, { redirect_uri: REDIRECT, ...extra }), { redirect: "manual" });
    assert.equal(r.status, 302, JSON.stringify(extra));
    assert.match(r.headers.get("location") ?? "", /error=invalid_request/);
  }
});

test("HTTP: flujo completo; PKCE incorrecto rechazado; reuso de código rechazado; bearer funciona", async () => {
  const reg = await registrarHttp();
  const { verifier, challenge } = pkce();
  const html = await fetch(
    urlAuthorize(reg.client_id, { redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "zz", resource: `${BASE}/mcp` }),
  ).then((r) => r.text());
  const solicitud = html.match(/name="solicitud" value="([^"]+)"/)![1];
  const r = completarLogin(solicitud, ANA) as { url: string };
  const code = new URL(r.url).searchParams.get("code")!;

  const token = (code_verifier: string) =>
    fetch(`${BASE}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier, client_id: reg.client_id, redirect_uri: REDIRECT }),
    });

  const malo = await token(pkce().verifier);
  assert.equal(malo.status, 400, "verifier incorrecto");
  assert.equal((await malo.json()).error, "invalid_grant");

  const bueno = await token(verifier);
  assert.equal(bueno.status, 200);
  const tk = await bueno.json();
  assert.equal(tk.token_type, "Bearer");

  assert.equal((await token(verifier)).status, 400, "código reutilizado");

  const sinToken = await fetch(`${BASE}/mcp`, { method: "POST" });
  assert.equal(sinToken.status, 401);
  const conToken = await fetch(`${BASE}/mcp`, { method: "POST", headers: { authorization: `Bearer ${tk.access_token}` } });
  assert.equal(conToken.status, 200);
  assert.deepEqual((await conToken.json()).identidad, ANA);
  const falso = await fetch(`${BASE}/mcp`, { method: "POST", headers: { authorization: "Bearer inventado" } });
  assert.equal(falso.status, 401);
});

test("HTTP: errores de /token no filtran datos internos", async () => {
  const reg = await registrarHttp();
  const r = await fetch(`${BASE}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: "inventado", code_verifier: "x".repeat(43), client_id: reg.client_id }),
  });
  const cuerpo = await r.text();
  assert.equal(r.status, 400);
  assert.ok(!/stack|at \w+ \(|Agr|ana@|DEMO-2026/.test(cuerpo), cuerpo);
});
