// Unit: startServer wiring with an injected Db (no PostgreSQL). The real process is covered by tests/ops.
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { fakeDb } from '../tests/support/fake-deps.ts';
import { loadConfig } from './config.ts';
import { startServer } from './server.ts';
import type { LockClient } from './ledger/singleton.ts';

const DIR = mkdtempSync(join(tmpdir(), 'tm-t1vn-server-'));
afterAll(() => {
  if (DIR.startsWith(join(tmpdir(), 'tm-t1vn-server-'))) rmSync(DIR, { recursive: true });
});
const ENV = { TM_DATABASE_URL: 'postgres://x', TM_PUBLIC_ORIGIN: 'https://analytics.example', PORT: '0', TM_METRICS_PORT: '0', TM_LEDGER_DIR: DIR, TM_LEDGER_SECRET: 'unit-ledger-secret-0123456789abcdef' };
function fakeLock(ok = true) {
  const em = new EventEmitter();
  const calls: string[] = [];
  const c: LockClient & { calls: string[]; em: EventEmitter } = {
    calls, em,
    connect: async () => void calls.push('connect'),
    query: async () => (calls.push('lock'), { rows: [{ ok, pid: 1 }] }),
    end: async () => void calls.push('end'),
    on: (ev: string, fn: (...a: unknown[]) => void) => void em.on(ev, fn),
  };
  return c;
}
const ledgerDb = () => fakeDb((sql) => (/from reconcile_watermark/.test(sql) ? [{ ledger_seq: 0 }] : /from sites/.test(sql) ? [] : /with d as/.test(sql) ? [{ n: 0 }] : []));

const get = (port: number, path: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path }, (r) => {
      let body = '';
      r.on('data', (d) => (body += d));
      r.on('end', () => resolve({ status: r.statusCode!, body }));
    }).on('error', reject);
  });

describe('startServer', () => {
  it('serves the app on PORT and metrics on a separate loopback port; reads tzdata once; closes cleanly', async () => {
    const lines: string[] = [];
    let tz = 0;
    const db = ledgerDb();
    const lock = fakeLock();
    const s = await startServer(loadConfig(ENV), {
      makeDb: () => ({ ...db, tzdataVersion: async () => (tz++, '2026f') }),
      log: (l) => lines.push(l),
      lockClient: () => lock,
    });
    try {
      expect((await get(s.port, '/healthz')).status).toBe(200);
      expect((await get(s.port, '/metrics')).status).toBe(404);
      const m = await get(s.metricsPort!, '/metrics');
      expect(m.body).toContain('route="/healthz",status="200"');
      expect(tz).toBe(1);
      expect(lines.map((l) => JSON.parse(l).event)).toEqual(expect.arrayContaining(['server_listening', 'metrics_listening']));
    } finally {
      await s.close();
    }
  });

  it('M3: singleton lock → ledger start check (header) → one retention pass → ready; close releases the lock', async () => {
    const lines: string[] = [];
    const db = ledgerDb();
    const lock = fakeLock();
    const s = await startServer(loadConfig(ENV), { makeDb: () => db, log: (l) => lines.push(l), lockClient: () => lock });
    try {
      expect(lock.calls).toEqual(['connect', 'lock']);
      expect(existsSync(join(DIR, 'deletions.jsonl'))).toBe(true);
      const r = await get(s.port, '/readyz');
      expect(JSON.parse(r.body).checks.ledger).toBe('ok');
      const order = db.calls.map((q) => (/from reconcile_watermark/.test(q) ? 'ledger' : /from sites/.test(q) ? 'retention' : null)).filter(Boolean);
      expect(order.slice(0, 2)).toEqual(['ledger', 'retention']);
      expect(lines.map((l) => JSON.parse(l).event)).toEqual(expect.arrayContaining(['retention_run']));
    } finally {
      await s.close();
    }
    expect(lock.calls.at(-1)).toBe('end');
  });
  it('M3: a held singleton lock fails the start (no listener, clear log); a lost lock turns the running process fail-closed', async () => {
    const lines: string[] = [];
    await expect(startServer(loadConfig(ENV), { makeDb: () => ledgerDb(), log: (l) => lines.push(l), lockClient: () => fakeLock(false) })).rejects.toThrow(/another trackmaru instance/);
    expect(lines.some((l) => JSON.parse(l).event === 'ledger_singleton_held')).toBe(true);
    expect(lines.some((l) => JSON.parse(l).event === 'server_listening')).toBe(false);
    const lock = fakeLock();
    const s = await startServer(loadConfig(ENV), { makeDb: () => ledgerDb(), log: () => {}, lockClient: () => lock });
    try {
      lock.em.emit('error', new Error('terminated'));
      const r = await get(s.port, '/readyz');
      expect([r.status, JSON.parse(r.body).checks.ledger]).toEqual([503, 'fail_closed']);
      expect((await get(s.port, '/api/v1/auth/state')).status).toBe(503);
    } finally {
      await s.close();
    }
  });
  it('parent review: the singleton is taken before migrations / DB setup; a lock lost before the ledger exists fails the start and releases', async () => {
    const lines: string[] = [];
    const lock = fakeLock();
    const order: string[] = [];
    const db = ledgerDb();
    await expect(startServer(loadConfig(ENV), {
      makeDb: () => (order.push(`db after ${lock.calls.join('+')}`), lock.em.emit('error', new Error('terminated')), db),
      log: (l) => lines.push(l),
      lockClient: () => lock,
    })).rejects.toThrow(/singleton lost/);
    expect(order).toEqual(['db after connect+lock']);
    expect(lock.calls.at(-1)).toBe('end');
    expect(lines.some((l) => JSON.parse(l).event === 'server_listening')).toBe(false);
  });
  it('parent review: a lock lost after the DB step but before the ledger exists (during the tzdata read) is not forgotten → fail-closed', async () => {
    const lock = fakeLock();
    const db = ledgerDb();
    const s = await startServer(loadConfig(ENV), {
      makeDb: () => ({ ...db, tzdataVersion: async () => (lock.em.emit('error', new Error('terminated')), '2026f') }),
      log: () => {},
      lockClient: () => lock,
    });
    try {
      const r = await get(s.port, '/readyz');
      expect([r.status, JSON.parse(r.body).checks.ledger]).toEqual([503, 'fail_closed']);
    } finally {
      await s.close();
    }
  });

  // Parent review: every start failure after the lock — not only migrations / DB creation — releases the lock, closes
  // the DB and leaves no listening server behind.
  const busyPort = () => new Promise<{ port: number; close: () => Promise<void> }>((resolve) => {
    const b = net.createServer().listen(0, '127.0.0.1', () => resolve({ port: (b.address() as net.AddressInfo).port, close: () => new Promise((r) => b.close(() => r())) }));
  });
  const tracked = () => {
    const db = ledgerDb();
    let closed = 0;
    return { db: { ...db, close: async () => void closed++ }, closed: () => closed };
  };
  const refused = (port: number) => new Promise<boolean>((resolve) => {
    const c = net.connect(port, '127.0.0.1');
    c.once('connect', () => (c.destroy(), resolve(false)));
    c.once('error', () => resolve(true));
  });
  it('API port already in use → the start rejects (no hang); lock released, DB closed', async () => {
    const busy = await busyPort();
    const lock = fakeLock();
    const t = tracked();
    try {
      await expect(startServer(loadConfig({ ...ENV, PORT: String(busy.port), TM_METRICS_PORT: 'off' }), { makeDb: () => t.db, log: () => {}, lockClient: () => lock })).rejects.toThrow(/EADDRINUSE/);
    } finally {
      await busy.close();
    }
    expect(lock.calls.at(-1)).toBe('end');
    expect(t.closed()).toBe(1);
  });
  it('metrics port already in use → the start rejects; the API server is closed again, lock released, DB closed', async () => {
    const busy = await busyPort();
    const lock = fakeLock();
    const t = tracked();
    const lines: string[] = [];
    try {
      await expect(startServer(loadConfig({ ...ENV, TM_METRICS_PORT: String(busy.port) }), { makeDb: () => t.db, log: (l) => lines.push(l), lockClient: () => lock })).rejects.toThrow(/EADDRINUSE/);
    } finally {
      await busy.close();
    }
    const api = lines.map((l) => JSON.parse(l)).find((j) => j.event === 'server_listening')?.port as number;
    expect(api).toBeGreaterThan(0);
    expect(await refused(api)).toBe(true);
    expect(lock.calls.at(-1)).toBe('end');
    expect(t.closed()).toBe(1);
  });
  it('a throwing tzdata read → the start rejects; lock released, DB closed', async () => {
    const lock = fakeLock();
    const t = tracked();
    await expect(startServer(loadConfig(ENV), { makeDb: () => ({ ...t.db, tzdataVersion: async () => { throw new Error('boom'); } }), log: () => {}, lockClient: () => lock })).rejects.toThrow('boom');
    expect(lock.calls.at(-1)).toBe('end');
    expect(t.closed()).toBe(1);
  });
});
