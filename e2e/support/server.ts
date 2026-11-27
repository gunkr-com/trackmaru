// Test site + collector server (node:http, no deps). Stands in for the real API until M1-02 is stable.
// Serves synthetic pages (stub installed inline, as a same-origin file, or as the npm ESM bundle), the built SDK
// files from packages/sdk/dist, and POST /api/v1/collect. Every request is recorded with its headers so tests can
// assert "no request to the analytics origin before consent" and Referer/Origin/Cookie headers.
// Bound to 127.0.0.1; browsers resolve *.localhost to loopback (V-07).
import { readFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';

const req = createRequire(import.meta.url);

export interface Rec {
  server: string;
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
  t: number;
  /** Edge only: upstream status and response body of a forwarded request (diagnostics). */
  status?: number;
  response?: string;
}
export interface PageConfig {
  install: 'inline' | 'file' | 'esm' | 'none';
  attrs?: Record<string, string>;
  referrerPolicy?: string;
  esmInit?: unknown;
  /** Extra HTML appended to <head> (e.g. a script defining test hooks). */
  head?: string;
  /** Replaces the default synthetic body content (section fixtures). */
  body?: string;
}
export interface TestServer {
  readonly name: string;
  readonly origin: string;
  readonly port: number;
  readonly stubCode: string;
  page: PageConfig;
  /** Statuses for the next collect responses (FIFO); 202 when empty. */
  collectStatus: number[];
  records: Rec[];
  collects(): Rec[];
  reset(): void;
  close(): Promise<void>;
}

/** Built SDK file through the package exports ('@trackmaru/sdk', '/stub', '/tm.js'). */
function dist(spec: string): string {
  try {
    return readFileSync(req.resolve(spec), 'utf8');
  } catch (e) {
    throw new Error(`cannot read ${spec} (${String(e)}): run "pnpm --filter @trackmaru/sdk build" first`);
  }
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const attrText = (a: Record<string, string> = {}) =>
  Object.entries(a)
    .map(([k, v]) => ` ${k}="${esc(v)}"`)
    .join('');

function html(page: PageConfig, stub: string): string {
  let install = '';
  if (page.install === 'inline') install = `<script${attrText(page.attrs)}>${stub}</script>`;
  else if (page.install === 'file') install = `<script src="/tm-stub.js"${attrText(page.attrs)}></script>`;
  else if (page.install === 'esm') install = `<script type="module">import { init } from '/esm/index.js'; window.tmEsm = init(${JSON.stringify(page.esmInit ?? {})});</script>`;
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>synthetic</title>${page.head ?? ''}${install}</head>`;
  if (page.body !== undefined) return `${head}\n<body>${page.body}</body></html>`;
  return `${head}
<body><main><h1>Synthetic page</h1>
<form id="f"><label>Email <input id="email" name="email" value="sentinel.input@example.com"></label></form>
<a id="internal" href="/next">next</a> <a id="out" href="https://ext.example/landing">out</a>
<p class="sentinel-class" id="sentinel-id">SENTINEL_TEXT</p>
<div style="height:4000px"></div></main></body></html>`;
}

export async function startServer(name: string, host: string): Promise<TestServer> {
  const stubCode = dist('@trackmaru/sdk/stub');
  const files: Record<string, string> = { '/s/v1/tm.js': dist('@trackmaru/sdk/tm.js'), '/tm-stub.js': stubCode, '/esm/index.js': dist('@trackmaru/sdk') };
  const state = { page: { install: 'none' } as PageConfig, collectStatus: [] as number[], records: [] as Rec[] };
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const path = req.url ?? '/';
      const body = Buffer.concat(chunks).toString('utf8');
      state.records.push({ server: name, method: req.method ?? '', path, headers: req.headers, body, t: Date.now() });
      const pathname = path.split('?')[0]!;
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
      // HTML must stay bfcache-eligible (Chromium skips Cache-Control: no-store pages); everything else no-store.
      res.setHeader('Cache-Control', req.method === 'GET' && files[pathname] === undefined && pathname !== '/favicon.ico' ? 'no-cache' : 'no-store');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'content-type' });
        res.end();
      } else if (req.method === 'POST' && pathname === '/api/v1/collect') {
        const status = state.collectStatus.shift() ?? 202;
        let accepted = 0;
        try {
          accepted = (JSON.parse(body) as { events?: unknown[] }).events?.length ?? 0;
        } catch {
          /* malformed */
        }
        res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': origin, Vary: 'Origin' });
        res.end(status === 202 ? JSON.stringify({ accepted, rejected: [] }) : JSON.stringify({ error: 'test' }));
      } else if (req.method === 'GET' && files[pathname] !== undefined) {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(files[pathname]);
      } else if (req.method === 'GET' && pathname === '/favicon.ico') {
        res.writeHead(404);
        res.end();
      } else if (req.method === 'GET' && pathname === '/link') {
        const to = new URL(path, 'http://x').searchParams.get('to') ?? '/';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><meta charset="utf-8"><title>link</title></head><body><a id="go" href="${esc(to)}">go</a></body></html>`);
      } else if (req.method === 'GET' && pathname.startsWith('/away')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><head><meta charset="utf-8"><title>away</title></head><body><a id="back" href="javascript:history.back()">back</a></body></html>');
      } else if (req.method === 'GET') {
        const headers: Record<string, string> = { 'Content-Type': 'text/html; charset=utf-8' };
        if (state.page.referrerPolicy) headers['Referrer-Policy'] = state.page.referrerPolicy;
        res.writeHead(200, headers);
        res.end(html(state.page, stubCode));
      } else {
        res.writeHead(405);
        res.end();
      }
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  return {
    name,
    origin: `http://${host}:${port}`,
    port,
    stubCode,
    get page() {
      return state.page;
    },
    set page(p: PageConfig) {
      state.page = p;
    },
    get collectStatus() {
      return state.collectStatus;
    },
    set collectStatus(s: number[]) {
      state.collectStatus = s;
    },
    get records() {
      return state.records;
    },
    set records(r: Rec[]) {
      state.records = r;
    },
    collects: () => state.records.filter((r) => r.method === 'POST' && r.path.startsWith('/api/v1/collect')),
    reset() {
      state.records = [];
      state.collectStatus = [];
      state.page = { install: 'none' };
    },
    close: () => new Promise<void>((r) => srv.close(() => r())),
  };
}
