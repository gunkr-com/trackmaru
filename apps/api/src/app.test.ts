// App composition (ADR-013 route order): raw path guard → /api case guard → ops endpoints → modules → JSON 404.
import { describe, expect, it } from 'vitest';
import { fakeDb, fakeDeps } from '../tests/support/fake-deps.ts';
import { createApp } from './app.ts';
import { listMigrations } from './db/migrate.ts';
import { validator } from './lib/contract.ts';

// Every migration on disk counts as applied, so adding a migration file does not break these fakes.
const applied = () => listMigrations(fakeDeps().config.migrationsDir).map((m) => ({ version: m.version }));

describe('app composition', () => {
  it('GET /healthz returns a contract-valid Healthz body', async () => {
    const res = await createApp(fakeDeps()).request('/healthz');
    expect(res.status).toBe(200);
    expect(validator('admin-api', 'Healthz')(await res.json())).toBe(true);
  });
  it('unknown /api paths are JSON 404 not_found', async () => {
    const res = await createApp(fakeDeps()).request('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });
  it('/API case variants are JSON 404, not another route', async () => {
    const res = await createApp(fakeDeps()).request('/API/v1/collect', { method: 'POST' });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });
  it('non-canonical raw paths are rejected with 400 bad_request', async () => {
    const res = await createApp(fakeDeps()).request('/api/v1/sites%2fx');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'bad_request' });
  });
  it('M2 query endpoints are not routed in M1 (404)', async () => {
    const res = await createApp(fakeDeps()).request('/api/v1/sites/00000000-0000-4000-8000-000000000100/pages?from=2026-11-20&to=2026-11-20');
    expect([401, 404]).toContain(res.status);
  });
  it('/metrics is not served on the API port', async () => {
    expect((await createApp(fakeDeps()).request('/metrics')).status).toBe(404);
  });
  it('/readyz: ready when DB answers, no migration is pending and the ledger is ok', async () => {
    const db = fakeDb((sql) => (/schema_migrations/.test(sql) ? applied() : [{ ok: 1 }]));
    const res = await createApp(fakeDeps({ db })).request('/readyz');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(validator('admin-api', 'Readyz')(body)).toBe(true);
    expect(body).toEqual({ status: 'ready', checks: { db: 'ok', migrations: 'ok', ledger: 'ok' } });
  });
  it('/readyz: 503 not_ready with pending migrations or a fail-closed ledger', async () => {
    const pending = await createApp(fakeDeps({ db: fakeDb((sql) => (/schema_migrations/.test(sql) ? [] : [{ ok: 1 }])) })).request('/readyz');
    expect(pending.status).toBe(503);
    expect(((await pending.json()) as { checks: { migrations: string } }).checks.migrations).toBe('pending');
    const closed = await createApp(fakeDeps({ ledger: { ready: () => false }, db: fakeDb((s) => (/schema_migrations/.test(s) ? applied() : [{ ok: 1 }])) })).request('/readyz');
    expect(closed.status).toBe(503);
    expect(((await closed.json()) as { checks: { ledger: string } }).checks.ledger).toBe('fail_closed');
  });
  it('/readyz: DB failure → db fail, no error detail in the body', async () => {
    const db = fakeDb(() => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:55432');
    });
    const res = await createApp(fakeDeps({ db })).request('/readyz');
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toContain('127.0.0.1');
    expect(JSON.parse(text).checks.db).toBe('fail');
  });
});

// M3 (ADR-012, parent P06): while the ledger is not ok every /api request — auth, admin, query, export, collect — is
// 503 'unavailable' before any module runs; /healthz stays 200, /readyz reports the ledger state with 503.
describe('global ledger gate', () => {
  const closed = (status: 'replaying' | 'fail_closed') => {
    const db = fakeDb((s) => (/schema_migrations/.test(s) ? applied() : [{ ok: 1 }]));
    return { db, app: createApp(fakeDeps({ db, ledger: { ready: () => false, status: () => status } })) };
  };
  it('every /api path is 503 unavailable (no DB query) for replaying and fail_closed', async () => {
    for (const st of ['replaying', 'fail_closed'] as const) {
      const { app, db } = closed(st);
      for (const [m, p] of [['GET', '/api/v1/auth/state'], ['POST', '/api/v1/auth/login'], ['GET', '/api/v1/sites'], ['POST', '/api/v1/collect'],
        ['GET', '/api/v1/sites/00000000-0000-4000-8000-000000000100/export?kind=config'], ['DELETE', '/api/v1/sites/00000000-0000-4000-8000-000000000100'], ['GET', '/api/v1/nope']] as const) {
        const res = await app.request(p, { method: m });
        expect([st, m, p, res.status, await res.json()]).toEqual([st, m, p, 503, { error: 'unavailable' }]);
      }
      expect(db.calls).toEqual([]);
    }
  });
  it('/healthz stays 200; /readyz is 503 with checks.ledger = the ledger status', async () => {
    for (const st of ['replaying', 'fail_closed'] as const) {
      const { app } = closed(st);
      expect((await app.request('/healthz')).status).toBe(200);
      const r = await app.request('/readyz');
      expect(r.status).toBe(503);
      const body = await r.json();
      expect(validator('admin-api', 'Readyz')(body)).toBe(true);
      expect(body).toEqual({ status: 'not_ready', checks: { db: 'ok', migrations: 'ok', ledger: st } });
    }
  });
  it('raw path guard and the /API case guard still answer first (no route reached either way)', async () => {
    const { app } = closed('fail_closed');
    expect((await app.request('/api/v1/sites%2fx')).status).toBe(400);
    expect((await app.request('/API/v1/collect', { method: 'POST' })).status).toBe(404);
  });
});
