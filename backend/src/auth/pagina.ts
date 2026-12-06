// Página HTML del login (correo + código). Mobile-first: el juez la abre en un celular.

function escapar(t: string): string {
  return t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function paginaLogin(opts: { solicitud: string; cliente?: string; error?: string; email?: string }): string {
  const cliente = opts.cliente ? escapar(opts.cliente) : "Una aplicación";
  const error = opts.error ? `<p class="error" role="alert">${escapar(opts.error)}</p>` : "";
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sunfast · Iniciar sesión</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #f4f5f7; color: #1b1f24;
         min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; }
  main { width: 100%; max-width: 380px; background: #fff; border-radius: 14px; padding: 28px 22px;
         box-shadow: 0 2px 14px rgba(0,0,0,.08); }
  h1 { font-size: 1.35rem; margin: 0 0 4px; }
  p.sub { margin: 0 0 22px; color: #5b636e; font-size: .95rem; }
  label { display: block; font-weight: 600; font-size: .9rem; margin: 14px 0 6px; }
  input { width: 100%; font-size: 16px; padding: 12px; border: 1px solid #c9ced6; border-radius: 9px; background: #fff; color: inherit; }
  button { width: 100%; margin-top: 22px; padding: 14px; font-size: 1rem; font-weight: 600; border: 0; border-radius: 9px;
           background: #e8590c; color: #fff; }
  .error { background: #fdecea; color: #a12622; padding: 10px 12px; border-radius: 8px; font-size: .9rem; }
  @media (prefers-color-scheme: dark) {
    body { background: #15181c; color: #e8eaed; }
    main { background: #1f2329; box-shadow: none; }
    p.sub { color: #a0a8b3; }
    input { background: #15181c; border-color: #3a414b; }
    .error { background: #3b1715; color: #f6b3ae; }
  }
</style>
</head>
<body>
<main>
  <h1>Sunfast</h1>
  <p class="sub">${cliente} quiere acceder a tus cargas. Inicia sesión para continuar.</p>
  ${error}
  <form method="post" action="/login">
    <input type="hidden" name="solicitud" value="${escapar(opts.solicitud)}">
    <label for="email">Correo</label>
    <input id="email" name="email" type="email" autocomplete="username" inputmode="email" required value="${escapar(opts.email ?? "")}">
    <label for="codigo">Código de acceso</label>
    <input id="codigo" name="codigo" type="password" autocomplete="current-password" autocapitalize="characters" required>
    <button type="submit">Entrar</button>
  </form>
</main>
</body>
</html>`;
}

export function paginaVencida(): string {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sunfast</title></head><body style="font-family:system-ui,sans-serif;padding:24px">
<h1>La solicitud de acceso venció</h1><p>Vuelve a conectar Sunfast desde tu aplicación para intentarlo de nuevo.</p></body></html>`;
}
