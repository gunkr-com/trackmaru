// Real HTTP server over the real app + an isolated test DB. Raw requests keep paths and headers byte-exact.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { createApp } from '../../src/app.ts';
import { createDb } from '../../src/db/pool.ts';
import { createLogger } from '../../src/lib/log.ts';
import { createLedger, type LedgerHooks, type LedgerService } from '../../src/ledger/service.ts';
import { DEFAULT_STAGE, type AppDeps, type Limits, type Stage } from '../../src/types.ts';
import type { TestDb } from './db.ts';
import { testConfig } from './fake-deps.ts';

export interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json(): any; // eslint-disable-line @typescript-eslint/no-explicit-any -- test helper over arbitrary JSON bodies
}

export interface TestServer {
  port: number;
  deps: AppDeps;
  logs: string[];
  ledger?: LedgerService; // only with opts.ledger (real ledger files in a temp dir)
  setNow(ms: number | string): void;
  req(method: string, path: string, opts?: { headers?: Record<string, string>; body?: string | Buffer }): Promise<RawResponse>;
  close(): Promise<void>;
}

// Real deletion ledger for M3 tests: files in `dir` (a per-test temp dir), started before the server returns unless
// start: false. Restart = close() then startTestServer again with the same db and dir.
export interface TestLedger {
  dir: string;
  secret?: string;
  hooks?: LedgerHooks;
  beforeReady?: () => Promise<void>;
  start?: boolean;
}
export const TEST_LEDGER_SECRET = 'test-ledger-secret-0123456789abcdef';

export async function startTestServer(
  db: TestDb,
  opts: { limits?: Partial<Limits>; now?: string; ledgerReady?: () => boolean; stage?: Stage; ledger?: TestLedger } = {},
): Promise<TestServer> {
  let now = Date.parse(opts.now ?? '2026-11-25T00:00:00Z');
  const clock = { now: () => new Date(now) };
  const logs: string[] = [];
  const base = testConfig();
  const database = createDb({ connectionString: db.appUrl });
  const deps: AppDeps = {
    db: database,
    clock,
    config: { ...base, limits: { ...base.limits, ...opts.limits } },
    logger: createLogger((l) => logs.push(l), clock.now),
    ledger: { ready: opts.ledgerReady ?? (() => true) },
    tzdata: await database.tzdataVersion(),
    stage: opts.stage ?? DEFAULT_STAGE, // always explicit (ADR-015 Q10); M1-intent tests pin { stage: 'M1' }
  };
  let ledger: LedgerService | undefined;
  if (opts.ledger) {
    const L = opts.ledger;
    ledger = createLedger({ db: database, dir: L.dir, secret: L.secret ?? TEST_LEDGER_SECRET, clock, logger: deps.logger, hooks: L.hooks, beforeReady: L.beforeReady });
    deps.ledger = ledger;
    deps.deletions = ledger;
  }
  const app = createApp(deps);
  const server = await new Promise<http.Server>((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s as http.Server)) as http.Server;
  });
  const port = (server.address() as AddressInfo).port;
  if (ledger && opts.ledger!.start !== false) await ledger.start();
  return {
    port,
    deps,
    logs,
    ledger,
    setNow: (ms) => (now = typeof ms === 'string' ? Date.parse(ms) : ms),
    req: (method, path, o = {}) =>
      new Promise((resolve, reject) => {
        // Node does not chunk DELETE/GET/HEAD/OPTIONS bodies by default: frame such a body with Content-Length.
        const headers = o.body !== undefined && /^(DELETE|GET|HEAD|OPTIONS)$/.test(method) && !Object.keys(o.headers ?? {}).some((k) => /^(content-length|transfer-encoding)$/i.test(k))
          ? { ...o.headers, 'content-length': String(Buffer.byteLength(o.body)) }
          : o.headers;
        const r = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (d) => (text += d));
          res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text, json: () => JSON.parse(text) }));
        });
        r.on('error', reject);
        if (o.body !== undefined) r.write(o.body);
        r.end();
      }),
    close: async () => {
      await new Promise<void>((r) => server.close(() => r()));
      await database.close();
    },
  };
}
