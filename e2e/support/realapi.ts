// Real-API environment for SYN-A (M1-07) and SYN-B/C (M2-08), no mocks and nothing relaxed:
// per-run PostgreSQL clone from the backend's migrated template (stable exports of
// apps/api/tests/support/pg-templates.ts, same interface the dashboard uses), the real API process
// (`node apps/api/src/server.ts`), the e2e edge (tm.js + /api forwarding, see edge.ts) as the one public origin,
// the operator CLI setup token, then setup → owner session (cookie + CSRF) → site → overview, all over HTTP.
// Requires `pnpm db:up`. TM_COOKIE_SECURE=false only because the origin is http://localhost.
// M3: the API refuses to start without a deletion ledger, so each run gets its own (prepareLedger, removed by close()).
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startEdge, type Edge } from './edge.ts';

const API_DIR = fileURLToPath(new URL('../../apps/api/', import.meta.url));
const PG_TEMPLATES = fileURLToPath(new URL('../../apps/api/tests/support/pg-templates.ts', import.meta.url));

interface PgTemplates {
  APP_CRED: string;
  MIGRATOR_CRED: string;
  urlFor(db: string, cred?: string): string;
  newRunPrefix(project: string): string;
  prepareTemplates(prefix: string): Promise<void>;
  cloneDatabase(template: string, name: string): Promise<void>;
  cleanupPrefix(prefix: string): Promise<void>;
}

/** Calendar date (YYYY-MM-DD) of `ms` in time zone `tz`. */
export function siteLocalDate(tz: string, ms: number): string {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ms);
  const get = (t: string) => p.find((x) => x.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** `tm_session=<value>` from Set-Cookie headers. */
export function sessionCookie(setCookies: string[]): string {
  for (const c of setCookies) {
    const first = c.split(';', 1)[0]!.trim();
    if (first.startsWith('tm_session=')) return first;
  }
  throw new Error('no tm_session cookie in the response');
}

export interface LedgerEnv {
  TM_LEDGER_DIR: string;
  TM_LEDGER_SECRET_FILE: string;
}

/**
 * Per-run deletion ledger for the API start check (apps/api config loadConfig + verifyPaths): an empty 0700
 * TM_LEDGER_DIR and a sibling 0600 TM_LEDGER_SECRET_FILE with a random 32-byte secret (never printed or logged).
 * Both live in one temp root that cleanup() removes; cleanup() may run more than once.
 */
export function prepareLedger(): { env: LedgerEnv; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'tm-e2e-ledger-'));
  const dir = join(root, 'ledger');
  const secretDir = join(root, 'secret');
  mkdirSync(dir, { mode: 0o700 });
  mkdirSync(secretDir, { mode: 0o700 });
  const secretFile = join(secretDir, 'ledger-secret');
  writeFileSync(secretFile, randomBytes(32).toString('base64url'), { mode: 0o600 });
  return { env: { TM_LEDGER_DIR: dir, TM_LEDGER_SECRET_FILE: secretFile }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** Environment of the API process: only what it needs, nothing inherited but PATH. */
export function apiEnv(o: { databaseUrl: string; migratorUrl: string; origin: string; port: number; ledger: LedgerEnv }): Record<string, string | undefined> {
  return {
    PATH: process.env.PATH,
    TM_DATABASE_URL: o.databaseUrl,
    TM_MIGRATOR_DATABASE_URL: o.migratorUrl,
    TM_PUBLIC_ORIGIN: o.origin,
    HOST: '127.0.0.1',
    PORT: String(o.port),
    TM_COOKIE_SECURE: 'false',
    TM_METRICS_PORT: 'off',
    ...o.ledger,
  };
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

export interface Owner {
  cookie: string;
  csrf: string;
}
export interface RealEnv {
  edge: Edge;
  /** Public origin = edge origin (data-api of the snippet, TM_PUBLIC_ORIGIN of the API). */
  origin: string;
  apiLog(): string;
  setupOwner(): Promise<Owner>;
  createSite(o: Owner, body: { name: string; timezone: string; origins: string[] }): Promise<{ siteId: string; publicKey: string }>;
  overview(o: Owner, siteId: string, from: string, to: string): Promise<{ status: number; body: unknown }>;
  /** Owner-session GET / POST of any API path (query endpoints, admin goals) through the edge. */
  get(o: Owner, path: string): Promise<{ status: number; body: unknown }>;
  post(o: Owner, path: string, body: unknown): Promise<{ status: number; body: unknown }>;
  close(): Promise<void>;
}

export async function startRealEnv(project = 'syna'): Promise<RealEnv> {
  const pgt = (await import(PG_TEMPLATES)) as PgTemplates;
  const prefix = pgt.newRunPrefix(project);
  const dbName = `${prefix}_c${randomBytes(4).toString('hex')}`;
  await pgt.prepareTemplates(prefix);
  await pgt.cloneDatabase(`${prefix}_mig`, dbName);
  const appUrl = pgt.urlFor(dbName, pgt.APP_CRED);
  const apiPort = await freePort();
  const edge = await startEdge(`http://127.0.0.1:${apiPort}`);
  const ledger = prepareLedger();
  let log = '';
  const api: ChildProcess = spawn(process.execPath, ['src/server.ts'], {
    cwd: API_DIR,
    env: apiEnv({ databaseUrl: appUrl, migratorUrl: pgt.urlFor(dbName, pgt.MIGRATOR_CRED), origin: edge.origin, port: apiPort, ledger: ledger.env }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  api.stdout!.on('data', (c: Buffer) => (log += c.toString()));
  api.stderr!.on('data', (c: Buffer) => (log += c.toString()));
  const close = async () => {
    if (api.exitCode === null) {
      api.kill('SIGTERM');
      await new Promise((r) => api.once('exit', r));
    }
    try {
      await edge.close();
      await pgt.cleanupPrefix(prefix);
    } finally {
      ledger.cleanup();
    }
  };
  try {
    for (let i = 0; ; i++) {
      if (api.exitCode !== null) throw new Error(`API exited early: ${log}`);
      const ok = await fetch(`http://127.0.0.1:${apiPort}/readyz`).then((r) => r.status === 200, () => false);
      if (ok) break;
      if (i > 200) throw new Error(`API not ready: ${log}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  } catch (e) {
    await close();
    throw e;
  }
  const json = { 'Content-Type': 'application/json' };
  const call = (method: string, path: string, init: { owner?: Owner; body?: unknown } = {}) =>
    fetch(edge.origin + path, {
      method,
      headers: {
        Origin: edge.origin,
        ...(init.body !== undefined ? json : {}),
        ...(init.owner ? { Cookie: init.owner.cookie, ...(method !== 'GET' ? { 'X-CSRF-Token': init.owner.csrf } : {}) } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  return {
    edge,
    origin: edge.origin,
    apiLog: () => log,
    async setupOwner() {
      const { stdout } = await promisify(execFile)(process.execPath, ['src/cli.ts', 'setup-token'], { cwd: API_DIR, env: { PATH: process.env.PATH, TM_DATABASE_URL: appUrl } });
      const token = stdout.trim();
      const r = await call('POST', '/api/v1/auth/setup', { body: { setup_token: token, login: 'owner_syna', password: `synthetic-${randomBytes(8).toString('hex')}` } });
      if (r.status !== 201) throw new Error(`setup ${r.status}: ${await r.text()}`);
      const me = (await r.json()) as { csrf_token: string };
      return { cookie: sessionCookie(r.headers.getSetCookie()), csrf: me.csrf_token };
    },
    async createSite(owner, body) {
      const r = await call('POST', '/api/v1/sites', { owner, body });
      if (r.status !== 201) throw new Error(`create site ${r.status}: ${await r.text()}`);
      const s = (await r.json()) as { site: { site_id: string }; key: { public_key: string } };
      return { siteId: s.site.site_id, publicKey: s.key.public_key };
    },
    async overview(owner, siteId, from, to) {
      const r = await call('GET', `/api/v1/sites/${siteId}/overview?from=${from}&to=${to}`, { owner });
      return { status: r.status, body: await r.json() };
    },
    async get(owner, path) {
      const r = await call('GET', path, { owner });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    async post(owner, path, body) {
      const r = await call('POST', path, { owner, body });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    close,
  };
}
