// Proveedor OAuth 2.1 propio (en memoria + persistencia mínima en disco).
// El SDK ya hace: registro dinámico de clientes (DCR), validar redirect_uri contra el cliente,
// exigir PKCE S256 y verificarlo en /token.
// Aquí: solicitudes de login pendientes, códigos de un solo uso y tokens ligados a la identidad del usuario.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Response } from "express";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthClientInformationFull, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import {
  InvalidGrantError,
  InvalidTargetError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { config } from "../config.js";
import type { Identidad } from "../data.js";
import { paginaLogin } from "./pagina.js";

const ahora = () => Math.floor(Date.now() / 1000);
/** 256 bits aleatorios: códigos, tokens e ids de solicitud no se pueden adivinar. */
const aleatorio = () => randomBytes(32).toString("base64url");
/** Los tokens se guardan solo como hash: si se filtra el archivo de estado, no sirven. */
const hash = (t: string) => createHash("sha256").update(t).digest("hex");

const SOLICITUD_TTL_SEG = 10 * 60;
const MAX_INTENTOS = 5;

interface SolicitudPendiente {
  clientId: string;
  redirectUri: string;
  state?: string;
  codeChallenge: string;
  scopes: string[];
  expira: number;
  intentos: number;
}

interface CodigoEmitido {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  identidad: Identidad;
  expira: number;
}

interface TokenEmitido {
  clientId: string;
  scopes: string[];
  identidad: Identidad;
  expira: number;
}

interface Estado {
  clientes: Record<string, OAuthClientInformationFull>;
  accessTokens: Record<string, TokenEmitido>; // clave = hash del token
  refreshTokens: Record<string, TokenEmitido>; // clave = hash del token
}

// ---------- Persistencia (así un reinicio del servidor no obliga a reconectar el conector) ----------

const archivoEstado = resolve(config.oauthStateFile);

function cargarEstado(): Estado {
  try {
    if (existsSync(archivoEstado)) return JSON.parse(readFileSync(archivoEstado, "utf8"));
  } catch {
    console.error("[oauth] archivo de estado ilegible; se inicia vacío");
  }
  return { clientes: {}, accessTokens: {}, refreshTokens: {} };
}

const estado = cargarEstado();

function guardarEstado() {
  const t = ahora();
  for (const tabla of [estado.accessTokens, estado.refreshTokens]) {
    for (const [k, v] of Object.entries(tabla)) if (v.expira <= t) delete tabla[k];
  }
  mkdirSync(dirname(archivoEstado), { recursive: true });
  writeFileSync(archivoEstado, JSON.stringify(estado));
}

// ---------- Estado efímero (solo memoria) ----------

const pendientes = new Map<string, SolicitudPendiente>();
const codigos = new Map<string, CodigoEmitido>();

/** Quita entradas vencidas para que la memoria no crezca sin límite. */
function purgarVencidos() {
  const t = ahora();
  for (const [k, v] of pendientes) if (v.expira <= t) pendientes.delete(k);
  for (const [k, v] of codigos) if (v.expira <= t) codigos.delete(k);
}

// ---------- Clientes (DCR) ----------

const clientsStore: OAuthRegisteredClientsStore = {
  getClient: (clientId) => (Object.hasOwn(estado.clientes, clientId) ? estado.clientes[clientId] : undefined),
  registerClient: (cliente) => {
    const completo = cliente as OAuthClientInformationFull; // el SDK ya generó client_id
    estado.clientes[completo.client_id] = completo;
    guardarEstado();
    return completo;
  },
};

/** El token siempre es para ESTE servidor MCP; si piden otro recurso, se rechaza. */
function validarRecurso(resource?: URL) {
  const sinBarra = (u: string) => u.replace(/\/$/, "");
  if (resource && sinBarra(resource.href) !== sinBarra(config.mcpUrl.href)) {
    throw new InvalidTargetError("Recurso no válido para este servidor");
  }
}

function emitirTokens(clientId: string, scopes: string[], identidad: Identidad): OAuthTokens {
  const access = aleatorio();
  const refresh = aleatorio();
  estado.accessTokens[hash(access)] = { clientId, scopes, identidad, expira: ahora() + config.accessTokenTtlSeg };
  estado.refreshTokens[hash(refresh)] = { clientId, scopes, identidad, expira: ahora() + config.refreshTokenTtlSeg };
  guardarEstado();
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: config.accessTokenTtlSeg,
    refresh_token: refresh,
    scope: scopes.length ? scopes.join(" ") : undefined,
  };
}

/** Busca un código vigente que pertenezca a ese cliente. */
function codigoValido(client: OAuthClientInformationFull, code: string): CodigoEmitido {
  const c = codigos.get(code);
  if (!c || c.clientId !== client.client_id || c.expira <= ahora()) {
    throw new InvalidGrantError("Código inválido o vencido");
  }
  return c;
}

// ---------- Proveedor ----------

export const provider: OAuthServerProvider = {
  get clientsStore() {
    return clientsStore;
  },

  /** El SDK ya validó client_id, redirect_uri y PKCE S256. Guardamos la solicitud y mostramos el login. */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response) {
    validarRecurso(params.resource);
    purgarVencidos();
    const id = aleatorio();
    pendientes.set(id, {
      clientId: client.client_id,
      redirectUri: params.redirectUri,
      state: params.state,
      codeChallenge: params.codeChallenge,
      scopes: params.scopes ?? [],
      expira: ahora() + SOLICITUD_TTL_SEG,
      intentos: 0,
    });
    res.setHeader("Cache-Control", "no-store");
    res.status(200).type("html").send(paginaLogin({ solicitud: id, cliente: client.client_name }));
  },

  async challengeForAuthorizationCode(client, authorizationCode) {
    return codigoValido(client, authorizationCode).codeChallenge;
  },

  async exchangeAuthorizationCode(client, authorizationCode, _codeVerifier, redirectUri, resource) {
    let c: CodigoEmitido;
    try {
      c = codigoValido(client, authorizationCode);
    } finally {
      codigos.delete(authorizationCode); // un solo uso, pase lo que pase
    }
    if (redirectUri !== undefined && redirectUri !== c.redirectUri) {
      throw new InvalidGrantError("redirect_uri no coincide");
    }
    validarRecurso(resource);
    return emitirTokens(client.client_id, c.scopes, c.identidad);
  },

  async exchangeRefreshToken(client, refreshToken, _scopes, resource) {
    const clave = hash(refreshToken);
    const r = Object.hasOwn(estado.refreshTokens, clave) ? estado.refreshTokens[clave] : undefined;
    if (!r || r.clientId !== client.client_id || r.expira <= ahora()) {
      throw new InvalidGrantError("Refresh token inválido o vencido");
    }
    validarRecurso(resource);
    delete estado.refreshTokens[clave]; // rotación: cada refresh token sirve una sola vez
    return emitirTokens(client.client_id, r.scopes, r.identidad);
  },

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const clave = hash(token);
    const t = Object.hasOwn(estado.accessTokens, clave) ? estado.accessTokens[clave] : undefined;
    if (!t || t.expira <= ahora()) {
      throw new InvalidTokenError("Token inválido o vencido");
    }
    return {
      token,
      clientId: t.clientId,
      scopes: t.scopes,
      expiresAt: t.expira,
      resource: config.mcpUrl,
      extra: { identidad: t.identidad },
    };
  },

  async revokeToken(client, request) {
    const clave = hash(request.token);
    for (const tabla of [estado.accessTokens, estado.refreshTokens]) {
      if (Object.hasOwn(tabla, clave) && tabla[clave].clientId === client.client_id) delete tabla[clave];
    }
    guardarEstado();
  },
};

// ---------- Login (lo usa POST /login) ----------

export type ResultadoLogin =
  | { tipo: "redirigir"; url: string }
  | { tipo: "error"; mensaje: string }
  | { tipo: "vencida" };

/**
 * Completa una solicitud pendiente con el usuario ya validado (o null si las credenciales fallaron).
 * La redirect_uri sale de lo que el servidor guardó, nunca del formulario.
 */
export function completarLogin(solicitudId: string, identidad: Identidad | null): ResultadoLogin {
  const p = pendientes.get(solicitudId);
  if (!p || p.expira <= ahora()) {
    pendientes.delete(solicitudId);
    return { tipo: "vencida" };
  }
  if (!identidad) {
    p.intentos += 1;
    if (p.intentos >= MAX_INTENTOS) {
      pendientes.delete(solicitudId);
      return { tipo: "vencida" };
    }
    return { tipo: "error", mensaje: "Correo o código incorrecto." };
  }
  pendientes.delete(solicitudId);
  const code = aleatorio();
  codigos.set(code, {
    clientId: p.clientId,
    redirectUri: p.redirectUri,
    codeChallenge: p.codeChallenge,
    scopes: p.scopes,
    identidad,
    expira: ahora() + config.codigoTtlSeg,
  });
  const destino = new URL(p.redirectUri);
  destino.searchParams.set("code", code);
  if (p.state !== undefined) destino.searchParams.set("state", p.state);
  return { tipo: "redirigir", url: destino.href };
}

/** Lee la identidad del AuthInfo que dejó requireBearerAuth. Única fuente de empresa/rol. */
export function identidadDe(authInfo: AuthInfo | undefined): Identidad | null {
  const id = authInfo?.extra?.identidad as Identidad | undefined;
  if (!id || (id.rol !== "cliente" && id.rol !== "equipo")) return null;
  return id;
}
