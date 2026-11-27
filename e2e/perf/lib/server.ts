// M2-10 perf server (harness §2). Two node:http servers on 127.0.0.1 (different ports = different origins):
// - site: bench / error pages with COOP same-origin + COEP require-corp (measurement-only isolation, never an
//   operational requirement, parent §9-1), no-store;
// - analytics: /s/v1/tm.js (exact bytes, CORP cross-origin, sha256 recorded) and POST /api/v1/collect (CORS for the
//   requesting origin, status queue, receive-time records).
// Independent from e2e/support (SDK-owned); it serves whatever tm.js bytes the runner passes in.
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { benchHtml, errorHtml, featureHtml } from './fixture.ts';
import type { Mode } from './analyze.ts';

export const KEY = 'pk_AbCdEfGhIjKlMnOpQrStUvWx';
export const STORAGE_ID = '00000000-0000-4000-8000-000000000100';

export interface CollectRecord {
  t: number;
  status: number;
  types: string[];
  bytes: number;
  /** Engagement events in this request and the total length of their `sections` arrays. */
  engagements: number;
  engagementSections: number;
  /** `props.stage` of form events (submit / success). */
  formStages: string[];
}
export interface PerfServer {
  site: { origin: string };
  api: { origin: string };
  readonly tmSha256: string;
  tmStatus: number;
  collectStatus: number[];
  collects(): CollectRecord[];
  reset(): void;
  close(): Promise<void>;
}

const listen = (srv: Server) =>
  new Promise<string>((resolve) => srv.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`)));
const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });

export async function createPerfServer(o: { tmJs: string; stub: string; isolate?: boolean }): Promise<PerfServer> {
  const isolate = o.isolate !== false;
  const tmSha256 = createHash('sha256').update(o.tmJs, 'utf8').digest('hex');
  const state = { tmStatus: 200, collectStatus: [] as number[], collects: [] as CollectRecord[] };
  let apiOrigin = '';

  const html = (res: ServerResponse, status: number, body: string) => {
    const h: Record<string, string> = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' };
    if (isolate) Object.assign(h, { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' });
    res.writeHead(status, h);
    res.end(body);
  };

  const site = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const base = { stub: o.stub, api: apiOrigin, key: KEY, storageId: STORAGE_ID };
    if (u.pathname === '/bench') {
      const mode = u.searchParams.get('mode') ?? '';
      const n = Number(u.searchParams.get('n'));
      if (!['A', 'B', 'C', 'D'].includes(mode) || (n !== 50 && n !== 200)) return html(res, 400, 'bad mode or n');
      return html(res, 200, benchHtml({ ...base, mode: mode as Mode, sections: n as 50 | 200 }));
    }
    if (u.pathname === '/errors') return html(res, 200, errorHtml({ ...base, debug: u.searchParams.get('debug') === '1' }));
    if (u.pathname === '/blank') return html(res, 200, '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>blank</title></head><body></body></html>');
    if (u.pathname === '/feature') {
      const mode = u.searchParams.get('mode') ?? '';
      if (!['B', 'D'].includes(mode)) return html(res, 400, 'bad mode');
      return html(res, 200, featureHtml({ ...base, mode: mode as Mode }));
    }
    res.writeHead(404, { 'Cache-Control': 'no-store' });
    res.end();
  });

  const api = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    if (req.method === 'GET' && u.pathname === '/s/v1/tm.js') {
      if (state.tmStatus !== 200) {
        res.writeHead(state.tmStatus, { 'Cross-Origin-Resource-Policy': 'cross-origin', 'Cache-Control': 'no-store' });
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cross-Origin-Resource-Policy': 'cross-origin', 'Cache-Control': 'no-store' });
      return res.end(o.tmJs);
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'content-type', Vary: 'Origin' });
      return res.end();
    }
    if (req.method === 'POST' && u.pathname === '/api/v1/collect') {
      const body = await readBody(req);
      const status = state.collectStatus.shift() ?? 202;
      let events: Array<{ type?: string; props?: { sections?: unknown[]; stage?: string } }> = [];
      try {
        events = (JSON.parse(body) as { events?: typeof events }).events ?? [];
      } catch {
        /* malformed body: recorded with no events */
      }
      const types = events.map((e) => String(e.type));
      const eng = events.filter((e) => e.type === 'engagement');
      state.collects.push({
        t: Date.now(),
        status,
        types,
        bytes: Buffer.byteLength(body),
        engagements: eng.length,
        engagementSections: eng.reduce((n, e) => n + (Array.isArray(e.props?.sections) ? e.props.sections.length : 0), 0),
        formStages: events.filter((e) => e.type === 'form').map((e) => String(e.props?.stage)),
      });
      res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Cross-Origin-Resource-Policy': 'cross-origin' });
      return res.end(status === 202 ? JSON.stringify({ accepted: types.length, rejected: [] }) : JSON.stringify({ error: 'unavailable' }));
    }
    res.writeHead(404);
    res.end();
  });

  const siteOrigin = await listen(site);
  apiOrigin = await listen(api);
  return {
    site: { origin: siteOrigin },
    api: { origin: apiOrigin },
    tmSha256,
    get tmStatus() {
      return state.tmStatus;
    },
    set tmStatus(v: number) {
      state.tmStatus = v;
    },
    collectStatus: state.collectStatus,
    collects: () => state.collects.slice(),
    reset: () => {
      state.collects.length = 0;
      state.collectStatus.length = 0;
      state.tmStatus = 200;
    },
    close: () => Promise.all([site, api].map((srv) => new Promise<void>((r) => srv.close(() => r())))).then(() => undefined),
  };
}
