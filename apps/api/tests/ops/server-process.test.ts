// Ops (serial): the real `node src/server.ts` process on a fresh DB — migrations at start, /readyz, loopback-only
// /metrics (O-METRICS-01), and O1/FX-07(m): IP and UA sentinels never reach process stdout/stderr on any outcome.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_STAGE } from '../../src/types.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { envelope, seedSite, type SeededSite } from '../support/fixtures.ts';

const SERVER = fileURLToPath(new URL('../../src/server.ts', import.meta.url));
const UA = 'Mozilla/5.0 UA-SENTINEL-ops-51c2';
const PEERS = ['203.0.113.7', '2001:db8::51c2'];

function req(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode!, text }));
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}

describe('server process', () => {
  let db: TestDb;
  let child: ChildProcess;
  let out = '';
  let port = 0;
  let metricsPort = 0;
  let site: SeededSite;
  const statuses: number[] = [];

  const ledgerDir = mkdtempSync(join(tmpdir(), 'tm-t1vn-ops-srv-'));
  beforeAll(async () => {
    db = await createTestDb({ migrated: false });
    child = spawn(process.execPath, [SERVER], {
      env: {
        PATH: process.env.PATH ?? '',
        TM_DATABASE_URL: db.appUrl,
        TM_MIGRATOR_DATABASE_URL: db.migratorUrl,
        TM_PUBLIC_ORIGIN: 'http://localhost:8787',
        TM_COOKIE_SECURE: 'false',
        TM_TRUST_PROXY: '127.0.0.1/32,::1/128',
        TM_LIMIT_COLLECT_KEY: '4',
        PORT: '0',
        TM_METRICS_PORT: '0',
        TM_LEDGER_DIR: ledgerDir, // M3: the ledger is mandatory
        TM_LEDGER_SECRET: 'ops-ledger-secret-0123456789abcdef0123',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout!.on('data', (d) => (out += d));
    child.stderr!.on('data', (d) => (out += d));
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`server did not start:\n${out}`)), 30_000);
      const check = () => {
        for (const line of out.split('\n')) {
          try {
            const j = JSON.parse(line);
            if (j.event === 'server_listening') port = j.port;
            if (j.event === 'metrics_listening') metricsPort = j.port;
          } catch {
            /* not JSON */
          }
        }
        if (port && metricsPort) {
          clearTimeout(t);
          resolve();
        } else setTimeout(check, 50);
      };
      child.on('exit', (c) => reject(new Error(`server exited ${c}:\n${out}`)));
      check();
    });
    site = await seedSite(db, { tz: 'UTC', origins: ['https://site-one.example'] });
    const pv = () => ({
      id: randomUUID(), type: 'pageview', ts: Date.now(), anon: randomUUID(), idp: 'persistent', sess: randomUUID(), page: randomUUID(),
      seq: 1, path: '/', props: { q: {}, ref: null, nav: 'initial', vw: 'lg' },
    });
    for (const peer of PEERS) {
      const h = { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://site-one.example', 'user-agent': UA, 'x-forwarded-for': peer };
      const run = async (headers: Record<string, string>, body: string, path = '/api/v1/collect') => statuses.push((await req(port, 'POST', path, headers, body)).status);
      await run(h, envelope(site.key, Date.now(), [pv()]));
      await run({ ...h, origin: 'https://evil.example' }, envelope(site.key, Date.now(), [pv()]));
      await run(h, '{bad');
      await run(h, 'x'.repeat(40_000));
      await run({ ...h, origin: 'http://localhost:8787', 'content-type': 'application/json' }, JSON.stringify({ login: 'nobody_x', password: 'wrong password!!' }), '/api/v1/auth/login');
      statuses.push((await req(port, 'GET', '/api/v1/%2e%2e/x', { 'user-agent': UA, 'x-forwarded-for': peer })).status);
    }
    for (let i = 0; i < 4; i++) {
      statuses.push((await req(port, 'POST', '/api/v1/collect', { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://site-one.example', 'user-agent': UA, 'x-forwarded-for': PEERS[0]! }, envelope(site.key, Date.now(), [pv()]))).status);
    }
  }, 60_000);

  afterAll(async () => {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
    }
    await db.drop();
    if (ledgerDir.startsWith(join(tmpdir(), 'tm-t1vn-ops-srv-'))) rmSync(ledgerDir, { recursive: true });
  });

  it('migrated the empty DB at start and reports ready', async () => {
    const r = await req(port, 'GET', '/readyz');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toEqual({ status: 'ready', checks: { db: 'ok', migrations: 'ok', ledger: 'ok' } });
    const m = await db.admin('select count(*)::int n from trackmaru.schema_migrations');
    expect(m.rows[0]!.n).toBeGreaterThan(0);
  });
  it('the production process builds the DEFAULT_STAGE app (M1: an M2-only route is a JSON 404; M2: it needs a session)', async () => {
    const r = await req(port, 'GET', `/api/v1/sites/${randomUUID()}/goals`);
    if (DEFAULT_STAGE === 'M1') expect([r.status, JSON.parse(r.text)]).toEqual([404, { error: 'not_found' }]);
    else expect(r.status).toBe(401);
  });
  it('exercised 202, 400, 401, 403, 413 and 429', () => {
    expect([...new Set(statuses)].sort()).toEqual([202, 400, 401, 403, 413, 429]);
  });
  it('/metrics is absent on the API port and served on the loopback metrics port without IPs', async () => {
    expect((await req(port, 'GET', '/metrics')).status).toBe(404);
    const m = await req(metricsPort, 'GET', '/metrics');
    expect(m.status).toBe(200);
    expect(m.text).toContain('trackmaru_http_requests_total');
    for (const s of PEERS) expect(m.text).not.toContain(s);
    expect(m.text).not.toContain('UA-SENTINEL');
  });
  it('stdout/stderr contain no peer IP, no UA, no request body after all outcomes and a clean shutdown', async () => {
    child.kill('SIGTERM');
    const code = await new Promise((r) => child.once('exit', r));
    expect(code).toBe(0);
    for (const s of [...PEERS, 'UA-SENTINEL', 'nobody_x', 'wrong password', site.key]) expect(out, s).not.toContain(s);
    expect(out).toContain('server_listening');
  });
});
