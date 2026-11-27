// Static server for the synthetic sites (examples/synthetic/<site>). HTML gets the built stub installed at
// <!-- TM_SNIPPET --> with the given data-* attributes (the seeded site's key, storage id and api origin): inline by
// default, or as a same-origin /tm-stub.js file (install path 2, SYN-C strict CSP). Options (M2-08): `spa` History
// fallback, extra HTML `headers` (CSP), `%%NAME%%` `vars`, delayed `posts` endpoints (request bodies never recorded),
// in-memory JS `assets` (bundled fixtures).
// Bound to 127.0.0.1; reached as <site>.localhost (V-07). TM_SYNTHETIC_ROOT overrides the root (container runs).
import { readFileSync, statSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Rec } from './server.ts';

const ROOT = process.env.TM_SYNTHETIC_ROOT ?? fileURLToPath(new URL('../../examples/synthetic/', import.meta.url));
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.pdf': 'application/pdf',
  '.svg': 'image/svg+xml',
};
const req = createRequire(import.meta.url);

export interface SyntheticOptions {
  /** History SPA: an extension-less path with no file serves the site's root index.html. */
  spa?: boolean;
  /** inline (default) or a same-origin `<script src="/tm-stub.js" data-…>` file. */
  install?: 'inline' | 'file';
  /** Extra headers on HTML responses (e.g. Content-Security-Policy). */
  headers?: Record<string, string>;
  /** `%%NAME%%` in HTML is replaced by vars[NAME]. */
  vars?: Record<string, string>;
  /** POST path → delay in ms before `200 {"ok":true}` (async form backend). */
  posts?: Record<string, number>;
  /** Generated JS files served from memory (path → code), e.g. the bundled SYN-B React app. */
  assets?: Record<string, string>;
}

export interface SyntheticSite {
  readonly origin: string;
  readonly port: number;
  readonly stubCode: string;
  /** data-* attributes of the injected snippet; change between runs to re-seed. */
  attrs: Record<string, string>;
  headers: Record<string, string>;
  vars: Record<string, string>;
  records: Rec[];
  close(): Promise<void>;
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const notFound = (res: ServerResponse) => {
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('not found');
};

export async function startSyntheticSite(site: string, host: string, attrs: Record<string, string>, opts: SyntheticOptions = {}): Promise<SyntheticSite> {
  const root = resolve(ROOT, site);
  const stubCode = readFileSync(req.resolve('@trackmaru/sdk/stub'), 'utf8');
  const state = { attrs, headers: opts.headers ?? {}, vars: opts.vars ?? {}, records: [] as Rec[] };
  const srv = createServer((rq, res) => {
    const path = rq.url ?? '/';
    const method = rq.method ?? '';
    state.records.push({ server: site, method, path, headers: rq.headers, body: '', t: Date.now() });
    const pathname = path.split('?')[0]!;
    if (method === 'POST') {
      rq.resume(); // drain; the form body is never read or recorded
      const delay = opts.posts?.[pathname];
      if (delay === undefined) return notFound(res);
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end('{"ok":true}');
      }, delay);
      return;
    }
    const asset = opts.install === 'file' && pathname === '/tm-stub.js' ? stubCode : opts.assets?.[pathname];
    if (asset !== undefined) {
      res.writeHead(200, { 'Content-Type': TYPES['.js']!, 'Cache-Control': 'no-cache' });
      res.end(asset);
      return;
    }
    let file: string;
    try {
      file = resolve(root, `.${decodeURIComponent(pathname)}`);
      if (file !== root && !file.startsWith(root + sep)) throw new Error('outside');
      try {
        if (statSync(file).isDirectory()) file = join(file, 'index.html');
        statSync(file);
      } catch (e) {
        if (!opts.spa || extname(pathname) !== '') throw e;
        file = join(root, 'index.html');
      }
    } catch {
      return notFound(res);
    }
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    let body: Buffer | string = readFileSync(file);
    const head: Record<string, string> = { 'Content-Type': type, 'Cache-Control': 'no-cache' };
    if (extname(file) === '.html') {
      const a = Object.entries(state.attrs)
        .map(([k, v]) => ` ${k}="${esc(v)}"`)
        .join('');
      const snippet = opts.install === 'file' ? `<script src="/tm-stub.js"${a}></script>` : `<script${a}>${stubCode}</script>`;
      body = body
        .toString('utf8')
        .replace(/%%([A-Z_]+)%%/g, (m, k: string) => state.vars[k] ?? m)
        .replace('<!-- TM_SNIPPET -->', () => snippet);
      Object.assign(head, state.headers);
    }
    res.writeHead(200, head);
    res.end(body);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  return {
    origin: `http://${host}:${port}`,
    port,
    stubCode,
    get attrs() {
      return state.attrs;
    },
    set attrs(a) {
      state.attrs = a;
    },
    get headers() {
      return state.headers;
    },
    set headers(h) {
      state.headers = h;
    },
    get vars() {
      return state.vars;
    },
    set vars(v) {
      state.vars = v;
    },
    get records() {
      return state.records;
    },
    set records(r) {
      state.records = r;
    },
    close: () => new Promise<void>((r) => srv.close(() => r())),
  };
}
