// Configuración leída del entorno (.env). Ningún secreto vive en el código.
import "dotenv/config";
import { MARGEN_DATOS } from "./data.js";

function requerida(nombre: string): string {
  const valor = process.env[nombre]?.trim();
  if (!valor) {
    throw new Error(`Falta la variable de entorno ${nombre} (ver .env.example)`);
  }
  return valor;
}

/** MARGEN del .env; si no existe, el "margen" del archivo de datos. Nunca un número fijo en el código. */
function margenDesdeEntorno(): number {
  const crudo = process.env.MARGEN?.trim();
  const margen = crudo ? Number(crudo) : MARGEN_DATOS;
  if (!Number.isFinite(margen) || margen < 0 || margen >= 1) {
    throw new Error("MARGEN debe ser un número entre 0 y 1 (ej. 0.12)");
  }
  return margen;
}

/**
 * WEBHOOK_URL: a dónde va el aviso de pedir_camion (canal de Discord, Slack o cualquier receptor JSON).
 * Debe ser https (http solo para localhost, en pruebas). Si falta, pedir_camion funciona pero no avisa.
 */
function webhookDesdeEntorno(): string | null {
  const crudo = process.env.WEBHOOK_URL?.trim();
  if (!crudo) {
    console.warn("[config] WEBHOOK_URL vacía: pedir_camion registrará solicitudes sin mandar aviso.");
    return null;
  }
  let url: URL;
  try {
    url = new URL(crudo);
  } catch {
    throw new Error("WEBHOOK_URL no es una URL válida");
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error("WEBHOOK_URL debe usar https");
  }
  return url.href;
}

const publicUrl = new URL(requerida("PUBLIC_URL"));

export const config = {
  /** URL pública https (túnel). Base del issuer OAuth y del recurso /mcp. */
  publicUrl,
  /** URL del recurso protegido (el endpoint MCP). */
  mcpUrl: new URL("/mcp", publicUrl),
  port: Number(process.env.PORT ?? 3000),
  /** Margen para cotizar: precio = costo / (1 - margen). */
  margen: margenDesdeEntorno(),
  /** Secreto: nunca se escribe en logs ni en respuestas. */
  webhookUrl: webhookDesdeEntorno(),
  /** Vida de los códigos de autorización y tokens (segundos). */
  codigoTtlSeg: 5 * 60,
  accessTokenTtlSeg: 60 * 60,
  refreshTokenTtlSeg: 7 * 24 * 60 * 60,
  /** Archivo donde se persisten clientes OAuth y hashes de tokens (fuera de git). */
  oauthStateFile: process.env.OAUTH_STATE_FILE?.trim() || ".state/oauth.json",
} as const;
