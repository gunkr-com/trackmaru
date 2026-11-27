// Same-origin test bridge for the real-API e2e (dashboard-owned; not shipped). One origin serves the built
// dashboard (SPA fallback) and forwards /api/*, /healthz and /readyz to the API process unchanged: method, raw
// path, body, Origin, Cookie, X-CSRF-Token, Host and every Set-Cookie. No CORS headers, no X-Forwarded-*, nothing
// relaxed — the API sees the browser's requests exactly as it would behind a same-origin deployment.
// Run: node e2e-real/bridge.ts   (env BRIDGE_PORT, API_ORIGIN, DIST_DIR)
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']);

const isApi = (url: string) => {
  const path = url.split('?')[0]!;
  // Case variants of /api go to the API too: its guard answers them with JSON 404 (ADR-013).
  return /^\/api(\/|$)/i.test(path) || path === '/healthz' || path === '/readyz';
};

async function serveStatic(root: string, url: string, res: http.ServerResponse) {
  let file = join(root, 'index.html');
  try {
    const decoded = decodeURIComponent(url.split('?')[0]!);
    const candidate = resolve(root, `.${decoded}`);
    if (candidate.startsWith(root + sep) && extname(candidate)) file = candidate;
  } catch {
    // malformed escape → index.html
  }
  let body: Buffer;
  try {
    body = await readFile(file);
  } catch {
    file = join(root, 'index.html');
    body = await readFile(file);
  }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.end(body);
}

function forward(api: URL, req: http.IncomingMessage, res: http.ServerResponse) {
  const headers: http.OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP_BY_HOP.has(k) && v !== undefined) headers[k] = v;
  const upstream = http.request({ host: api.hostname, port: api.port, method: req.method, path: req.url, headers }, (up) => {
    const out: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(up.headers)) if (!HOP_BY_HOP.has(k) && v !== undefined) out[k] = v;
    res.writeHead(up.statusCode ?? 502, out);
    up.pipe(res);
  });
  upstream.on('error', () => {
    if (res.headersSent) return res.destroy();
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'bridge_upstream_unavailable' }));
  });
  req.pipe(upstream);
}

export function createBridge({ distDir, apiOrigin }: { distDir: string; apiOrigin: string }): http.Server {
  const root = resolve(distDir);
  const api = new URL(apiOrigin);
  return http.createServer((req, res) => {
    const url = req.url ?? '/';
    if (isApi(url)) return forward(api, req, res);
    serveStatic(root, url, res).catch(() => {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('bridge static error');
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.BRIDGE_PORT ?? 4320);
  const apiOrigin = process.env.API_ORIGIN;
  if (!apiOrigin) throw new Error('API_ORIGIN is required');
  const distDir = process.env.DIST_DIR ?? fileURLToPath(new URL('../dist', import.meta.url));
  createBridge({ distDir, apiOrigin }).listen(port, '127.0.0.1', () => process.stdout.write(`bridge on http://localhost:${port} → ${apiOrigin}\n`));
}
