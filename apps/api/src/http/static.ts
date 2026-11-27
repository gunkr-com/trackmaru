// M3-05 static serving (ADR-013, V-11asset). Mounted last, after every /api route and the /api JSON 404s; not behind
// the ledger gate. Roots are absolute and already start-checked (verifyPaths: exist, no symlink, no dotfile, disjoint
// from the ledger / secret / backups). Files are served only from a start-time snapshot of exact relative paths, so
// case variants, dot segments and traversal can never reach anything else. The raw path guard (rawPathGuard) has
// already rejected encoded separators / dots before this runs.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context, Hono } from 'hono';
import { apiError } from '../lib/http.ts';
import type { Env } from '../types.ts';

export const SDK_FILES = ['tm.js', 'stub.min.js'] as const; // the /s/v1/ set agreed with architect (image layout)
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  json: 'application/json', map: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8', webmanifest: 'application/manifest+json',
};
const typeOf = (p: string) => TYPES[p.slice(p.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream';

function snapshot(root: string, rel = ''): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) for (const [k, v] of snapshot(root, r)) out.set(k, v);
    else if (e.isFile()) out.set(r, readFileSync(join(root, r)));
  }
  return out;
}

export function mountStatic(app: Hono<Env>, roots: { dashboard: string | null; sdk: string | null }): void {
  const sdk = new Map<string, Buffer>();
  if (roots.sdk) for (const f of SDK_FILES) {
    try {
      sdk.set(f, readFileSync(join(roots.sdk, f)));
    } catch {
      /* a missing SDK file is simply not served */
    }
  }
  const dash = roots.dashboard ? snapshot(roots.dashboard) : new Map<string, Buffer>();
  const index = dash.get('index.html');

  const send = (c: Context<Env>, body: Buffer, type: string, cache: string, csp: boolean) => {
    c.header('content-type', type);
    c.header('cache-control', cache);
    c.header('x-content-type-options', 'nosniff');
    if (csp) c.header('content-security-policy', CSP);
    return c.req.method === 'HEAD' ? c.body(null) : c.body(new Uint8Array(body));
  };

  app.get('*', (c) => {
    const p = c.req.path;
    const segs = p.split('/').slice(1);
    if (p === '/metrics' || segs.some((s) => s.startsWith('.'))) return apiError(c, 404, 'not_found');
    if (p === '/s' || p.startsWith('/s/')) {
      const m = /^\/s\/v1\/([^/]+)$/.exec(p);
      const f = m ? sdk.get(m[1]!) : undefined;
      return f ? send(c, f, 'text/javascript; charset=utf-8', 'public, max-age=3600', false) : apiError(c, 404, 'not_found');
    }
    if (!roots.dashboard) return apiError(c, 404, 'not_found');
    const last = segs[segs.length - 1] ?? '';
    if (last.includes('.')) {
      const f = dash.get(p.slice(1));
      if (!f) return apiError(c, 404, 'not_found');
      const immutable = p.startsWith('/assets/');
      return send(c, f, typeOf(p), immutable ? 'public, max-age=31536000, immutable' : 'no-cache', typeOf(p).startsWith('text/html'));
    }
    if (!index) return apiError(c, 404, 'not_found');
    return send(c, index, 'text/html; charset=utf-8', 'no-cache', true); // SPA fallback: extension-less paths only
  });
}
