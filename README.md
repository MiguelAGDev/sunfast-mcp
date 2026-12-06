# Sunfast MCP

Servidor MCP remoto que conecta el Claude o el ChatGPT de un cliente de Sunfast con sus viajes: consultar cargas,
rastrear, cotizar y pedir camión. Inicio de sesión por cliente con OAuth 2.1 (PKCE y registro dinámico).

| Herramienta | Qué hace |
|---|---|
| `mis_cargas(estado?)` | Cargas de la empresa del usuario, con filtro opcional por estado. |
| `rastrear_carga(folio)` | Detalle de una carga. Si no es de su empresa, responde igual que si no existiera. |
| `cotizar(origen, destino, equipo)` | Precio en MXN por viaje, sin IVA (regla abajo). |
| `pedir_camion(origen, destino, fecha, equipo, producto, nueva?)` | Registra la solicitud, devuelve `SF-0001`… y avisa al canal del equipo. |

## Cómo correrlo

Requisitos: Node.js 20 o superior (probado con 24) y [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) para la URL pública.

```bash
cd backend
npm install
cp .env.example .env

# Terminal 1: túnel público (no lo cierres: la URL cambia en cada arranque)
cloudflared tunnel --url http://localhost:3000
# → copia la URL https://….trycloudflare.com en PUBLIC_URL del .env

# Terminal 2: servidor
npm run dev
```

Conéctalo en Claude: **Settings → Connectors → Add custom connector** → `https://<tu-url>/mcp`.
Pide iniciar sesión con correo y código. Los usuarios del archivo de datos (por ejemplo `ana@uno.example` /
`UNO-DEMO-2026`) son **datos de prueba del reto**, no credenciales reales.

## Configuración (`backend/.env`)

| Variable | Obligatoria | Uso |
|---|---|---|
| `PUBLIC_URL` | Sí | URL https pública (el túnel). Es el emisor de OAuth y la base de `/mcp`. |
| `PORT` | No | Puerto local. Por defecto `3000`. |
| `MARGEN` | No | **Margen de la cotización**, entre 0 y 1 (`0.12` = 12 %). Si falta, se usa el `margen` del archivo de datos. Nunca está fijo en el código. |
| `WEBHOOK_URL` | No | A dónde va el aviso de `pedir_camion` (https). Un webhook de **Discord** recibe una tarjeta con formato; cualquier otra URL (Slack, webhook.site…) recibe JSON plano. Si falta, se registra la solicitud sin aviso. Es un secreto. |
| `OAUTH_STATE_FILE` | No | Dónde se guardan clientes OAuth y hashes de tokens. Por defecto `.state/oauth.json` (fuera de git). |

## Pruebas

```bash
cd backend
npm test                          # 82 pruebas: OAuth, candado por empresa, fugas, cotización y pedir camión
npm run typecheck                 # TypeScript estricto
npx tsx scripts/e2e.ts            # punta a punta contra PUBLIC_URL, como lo hace Claude
npx tsx scripts/e2e.ts --pedir    # además pide un camión (gasta una referencia y manda un aviso real)
```

## Reglas de negocio y decisiones

**Fecha actual.** Siempre el campo `hoy` del archivo de datos (2026-12-05), nunca el reloj del sistema.

**Cotización** ([`src/cotizacion.ts`](backend/src/cotizacion.ts), función pura con `margen` como parámetro):

```
precio = Math.ceil( promedio(3 costos más bajos) / (1 − margen) )
```

1. Mismo origen, destino y equipo (sin importar mayúsculas, acentos ni el estado: "Guadalajara" = "Guadalajara, Jal.").
2. De cada proveedor cuenta **solo su costo más reciente**.
3. Ese costo debe estar vigente: `hoy <= fecha + vigencia_dias`. Si el más reciente de un proveedor venció, ese
   proveedor no cuenta (un costo anterior suyo no lo reemplaza).
4. Con menos de 3 costos no hay precio automático: "un ejecutivo de Sunfast te la cotiza". El mismo mensaje se usa
   para una ruta inexistente, para no revelar cuántos costos hay.

Ejemplos con margen 0.12: Guadalajara → Ensenada seco = **$75,000**; Hermosillo → Tijuana refrigerado = **$50,000**;
Culiacán → Ensenada = sin precio automático.

**Pedir camión** ([`src/solicitudes.ts`](backend/src/solicitudes.ts)):
- Referencias `SF-0001`, `SF-0002`… con un contador **en memoria**: reiniciar el servidor lo regresa a `SF-0001`.
  Los tokens OAuth sí se guardan en disco, así que el conector sigue conectado tras reiniciar.
- La fecha se recibe como `AAAA-MM-DD` y debe ser hoy o posterior. Datos inválidos no gastan número.
- El aviso lleva solo referencia, empresa (del token), ruta, fecha, equipo y producto.
- Si el webhook falla, se registra en el log y la referencia se devuelve igual.
- La misma solicitud de la misma empresa en menos de 10 minutos devuelve la referencia ya creada, sin otro aviso.
  Para un segundo camión igual, el asistente confirma con el usuario y llama con `nueva: true`.

**Rol `equipo`** (`ops@equipo.example`, sin empresa): ve todas las cargas, solo con campos públicos (nunca costos ni
proveedores), y no puede pedir camión porque el aviso debe llevar la empresa del token.

## Seguridad

- **La empresa sale solo del token.** Ninguna herramienta recibe `empresa`; el filtro está en el servidor
  ([`src/data.ts`](backend/src/data.ts)).
- **Respuestas por lista permitida**, campo por campo: nunca se devuelven `interno`, costos, proveedores ni documentos
  internos. Las descripciones e instrucciones declaran esos datos como no disponibles.
- **Folio ajeno = folio inexistente:** mismo mensaje y mismo camino de código.
- **OAuth:** PKCE S256 obligatorio, `redirect_uri` validada contra el cliente registrado, códigos de un solo uso (5 min),
  tokens de 1 h, refresh rotativo, 5 intentos de login por solicitud. Los tokens se guardan solo como hash SHA-256.
- **Logs sin datos sensibles:** ni correos, ni códigos, ni tokens, ni la URL del webhook.
- **Secretos en `.env`**, ignorado por git; `.env.example` va sin valores.

## Estructura

```
backend/
  data/sunfast-demo.json   datos del reto (única fuente)
  src/server.ts            Express: OAuth (router del SDK), /login y /mcp (Streamable HTTP, sin estado)
  src/auth/                proveedor OAuth y página de inicio de sesión
  src/tools.ts             las 4 herramientas MCP
  src/data.ts              acceso a datos y vista pública de cargas
  src/cotizacion.ts        regla de cotización
  src/solicitudes.ts       pedir camión: referencias, duplicados y aviso
  src/config.ts            variables de entorno
  test/                    pruebas (node:test)
  scripts/e2e.ts           prueba de punta a punta
```
