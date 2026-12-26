// Página y panel contra una base local en memoria: se puede vender, verificar y sortear sin tocar producción.
//   npm --prefix tests ci && npm --prefix tests run dev
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { PIN, createDb, rpc, sell } from './db.mjs';

const PORT = Number(process.env.PORT ?? 5173);
const ROOT = new URL('../', import.meta.url);
const ORIGIN = `http://localhost:${PORT}`;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.pdf': 'application/pdf' };

// La misma CSP de producción, apuntando a este servidor.
const csp = JSON.parse(await readFile(new URL('vercel.json', ROOT), 'utf8')).headers[0].headers
  .find((h) => h.key === 'Content-Security-Policy').value
  .replace(/https:\/\/\w+\.supabase\.co/, "'self'").replace(/;\s*upgrade-insecure-requests/, '');

const db = await createDb();
await sell(db, 60);
await db.exec(`update tickets set status = 'por_verificar', cuenta_pago = null, vendido_at = null where n between 56 and 60`);
if (process.argv.includes('--dos-sorteos')) { // como quedó producción el 22/12/2026
  await db.exec(`insert into draws (n, nombre, telefono) select n, nombre, telefono from tickets where n in (15, 23) order by n desc;
    update admin_cfg set sales_open = false`);
}

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, ORIGIN);
  const send = (status, body, type) => res.writeHead(status, { 'Content-Type': type, 'Content-Security-Policy': csp, 'Cache-Control': 'no-store' }).end(body);
  try {
    if (req.method === 'POST' && pathname.startsWith('/rest/v1/rpc/')) {
      let body = '';
      for await (const chunk of req) body += chunk;
      const r = await rpc(db, pathname.split('/').pop(), JSON.parse(body || '{}'), { ip: '127.0.0.1' });
      const failed = r?.code !== undefined;
      return send(failed ? 400 : 200, JSON.stringify(failed ? { message: r.error, code: r.code } : r), 'application/json');
    }
    const path = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
    const url = new URL(path, ROOT);
    const type = TYPES[extname(url.pathname)];
    if (!url.href.startsWith(ROOT.href) || !type) return send(404, 'No encontrado', 'text/plain; charset=utf-8');
    let file = await readFile(url);
    if (path === 'js/config.js') file = file.toString().replace(/https:\/\/\w+\.supabase\.co/, ORIGIN);
    return send(200, file, type);
  } catch (e) {
    return send(e.code === 'ENOENT' ? 404 : 500, e.message, 'text/plain; charset=utf-8');
  }
}).listen(PORT, '127.0.0.1', () => console.log(`${ORIGIN}  ·  PIN de prueba: ${PIN}`));
