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

const publicUrl = new URL(requerida("PUBLIC_URL"));

export const config = {
  /** URL pública https (túnel). Base del issuer OAuth y del recurso /mcp. */
  publicUrl,
  /** URL del recurso protegido (el endpoint MCP). */
  mcpUrl: new URL("/mcp", publicUrl),
  port: Number(process.env.PORT ?? 3000),
  /** Margen para cotizar: precio = costo / (1 - margen). */
  margen: margenDesdeEntorno(),
  webhookUrl: process.env.WEBHOOK_URL?.trim() || null,
  /** Vida de los códigos de autorización y tokens (segundos). */
  codigoTtlSeg: 5 * 60,
  accessTokenTtlSeg: 60 * 60,
  refreshTokenTtlSeg: 7 * 24 * 60 * 60,
  /** Archivo donde se persisten clientes OAuth y hashes de tokens (fuera de git). */
  oauthStateFile: process.env.OAUTH_STATE_FILE?.trim() || ".state/oauth.json",
} as const;
