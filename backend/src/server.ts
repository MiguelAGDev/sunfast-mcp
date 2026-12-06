// Servidor Express: OAuth (rutas del SDK) + login + endpoint MCP protegido en /mcp.
import express from "express";
import { pathToFileURL } from "node:url";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { config } from "./config.js";
import { validarCredenciales } from "./data.js";
import { provider, completarLogin } from "./auth/provider.js";
import { paginaLogin, paginaVencida } from "./auth/pagina.js";
import { crearServidorMcp } from "./tools.js";

export function crearApp() {
  const app = express();
  // Detrás de cloudflared: necesario para que el rate limit del SDK lea bien X-Forwarded-For.
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  // 1) Endpoints OAuth estándar: /.well-known/*, /authorize, /token, /register, /revoke.
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: config.publicUrl,
      resourceServerUrl: config.mcpUrl,
      resourceName: "Sunfast",
      scopesSupported: ["cargas"],
    }),
  );

  // 2) Formulario de login (lo muestra provider.authorize). La redirect_uri NO viene del formulario.
  app.post("/login", express.urlencoded({ extended: false, limit: "10kb" }), (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const solicitud = String(req.body?.solicitud ?? "");
    const email = String(req.body?.email ?? "");
    const codigo = String(req.body?.codigo ?? "");

    const usuario = validarCredenciales(email, codigo);
    const resultado = completarLogin(
      solicitud,
      usuario ? { email: usuario.email, empresa: usuario.empresa, rol: usuario.rol } : null,
    );

    if (resultado.tipo === "redirigir") {
      console.log(`[login] ok rol=${usuario!.rol}`); // sin correo, código ni empresa en logs
      return res.redirect(302, resultado.url);
    }
    if (resultado.tipo === "error") {
      // Se conserva el correo escrito, nunca el código.
      return res.status(401).type("html").send(paginaLogin({ solicitud, email, error: resultado.mensaje }));
    }
    return res.status(400).type("html").send(paginaVencida());
  });

  // 3) MCP protegido. Sin token → 401 con WWW-Authenticate apuntando a la metadata del recurso.
  const autenticar = requireBearerAuth({
    verifier: provider,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(config.mcpUrl),
    expectedResource: config.mcpUrl,
  });

  // Modo stateless: servidor + transporte nuevos por request; la identidad se lee del token en cada herramienta.
  app.post("/mcp", autenticar, express.json({ limit: "100kb" }), async (req, res) => {
    const server = crearServidorMcp();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error("[mcp] error procesando la solicitud:", (e as Error).message);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Error interno" }, id: null });
      }
    }
  });

  // Sin sesiones no hay stream SSE (GET) ni sesión que cerrar (DELETE).
  const metodoNoPermitido = (_req: express.Request, res: express.Response) => {
    res
      .status(405)
      .set("Allow", "POST")
      .json({ jsonrpc: "2.0", error: { code: -32000, message: "Método no permitido" }, id: null });
  };
  app.get("/mcp", autenticar, metodoNoPermitido);
  app.delete("/mcp", autenticar, metodoNoPermitido);

  // 4) Página raíz: sirve para comprobar que el túnel llega.
  app.get("/", (_req, res) => {
    res.type("text").send(`Sunfast MCP. Agrega ${config.mcpUrl.href} como conector personalizado.`);
  });

  return app;
}

// Solo abre el puerto cuando se ejecuta directamente (npm run dev), no cuando lo importan las pruebas.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  crearApp().listen(config.port, () => {
    console.log(`Sunfast MCP escuchando en http://localhost:${config.port}`);
    console.log(`URL del conector: ${config.mcpUrl.href}`);
  });
}
