// Herramientas MCP de Sunfast.
// REGLA: ninguna herramienta recibe "empresa". La identidad sale SOLO del token (extra.authInfo).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { identidadDe } from "./auth/provider.js";
import { cargasDe, ESTADOS } from "./data.js";

const texto = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const SIN_SESION = texto("No hay una sesión válida. Vuelve a conectar Sunfast e inicia sesión.");

/** Crea un servidor MCP nuevo (modo stateless: uno por request). */
export function crearServidorMcp(): McpServer {
  const server = new McpServer({ name: "sunfast", version: "1.0.0" });

  server.registerTool(
    "mis_cargas",
    {
      title: "Mis cargas",
      description:
        "Lista las cargas (viajes) de la empresa del usuario que inició sesión en Sunfast: folio, estado, origen, " +
        "destino, equipo, producto, fechas de carga y entrega, unidad, operador, liga de GPS, factura, precio y documentos. " +
        `Filtro opcional por estado (${ESTADOS.join(", ")}). ` +
        'Úsala para preguntas como "¿qué cargas tengo en tránsito?" o "¿qué viajes tengo facturados?".',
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

  return server;
}
