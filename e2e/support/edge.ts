// e2e-only edge in front of the real API (not deployed). Production serves /s/v1/tm.js and /api/* from one origin
// (ARCHITECTURE "정적" boundary); the API process itself does not serve the SDK file. The edge serves the built
// tm.js and forwards /api/*, /healthz, /readyz unchanged: method, raw path bytes, body, all request headers except
// hop-by-hop ones (Origin, Cookie, X-CSRF-Token, Content-Type, Content-Length, User-Agent), status and every
// response header including each Set-Cookie and the API's own CORS headers. Adds no CORS and no X-Forwarded-*.
// Each forwarded record also keeps the upstream status and response body (diagnostics only).
import { readFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import type { Rec } from './server.ts';

const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']);
const req = createRequire(import.meta.url);

export interface Edge {
  readonly origin: string;
  readonly port: number;
  records: Rec[];
  close(): Promise<void>;
}

export async function startEdge(apiOrigin: string): Promise<Edge> {
  const tmJs = readFileSync(req.resolve('@trackmaru/sdk/tm.js'), 'utf8');
  const api = new URL(apiOrigin);
  const state = { records: [] as Rec[] };
  const srv = createServer((rq, res) => {
    const chunks: Buffer[] = [];
    rq.on('data', (c: Buffer) => chunks.push(c));
    rq.on('end', () => {
      const path = rq.url ?? '/';
      const body = Buffer.concat(chunks);
      const rec: Rec = { server: 'edge', method: rq.method ?? '', path, headers: rq.headers, body: body.toString('utf8'), t: Date.now() };
      state.records.push(rec);
      const pathname = path.split('?')[0]!;
      if (rq.method === 'GET' && pathname === '/s/v1/tm.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(tmJs);
        return;
      }
      if (!(pathname === '/healthz' || pathname === '/readyz' || pathname.startsWith('/api/'))) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
        return;
      }
      const headers: IncomingHttpHeaders = {};
      for (const [k, v] of Object.entries(rq.headers)) if (!HOP.has(k)) headers[k] = v;
      const up = request({ host: api.hostname, port: api.port, method: rq.method, path, headers }, (ur) => {
        const out: Record<string, string | string[]> = {};
        for (const [k, v] of Object.entries(ur.headers)) if (v !== undefined && !HOP.has(k)) out[k] = v;
        res.writeHead(ur.statusCode ?? 502, out);
        rec.status = ur.statusCode ?? 502;
        const back: Buffer[] = [];
        ur.on('data', (c: Buffer) => back.push(c));
        ur.on('end', () => (rec.response = Buffer.concat(back).toString('utf8')));
        ur.pipe(res);
      });
      up.on('error', () => {
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end('upstream error');
      });
      up.end(body);
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  return {
    origin: `http://localhost:${port}`,
    port,
    get records() {
      return state.records;
    },
    set records(r) {
      state.records = r;
    },
    close: () => new Promise<void>((r) => srv.close(() => r())),
  };
}
