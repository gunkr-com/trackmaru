// Unit-test AppDeps: a scripted Db that records queries and never touches PostgreSQL.
import { fileURLToPath } from 'node:url';
import type { Db } from '../../src/db/pool.ts';
import type { AppConfig, AppDeps } from '../../src/types.ts';

export function testConfig(over: Partial<AppConfig> = {}): AppConfig {
  return {
    publicOrigin: 'http://localhost:8787',
    cookieSecure: false,
    trustProxy: ['127.0.0.1/32', '::1/128'],
    limits: {
      collectPerKeyPerMin: 1000, collectPerPeerPerMin: 1000, authPerPeerPerMin: 1000, authPerLoginPerMin: 1000,
      quotaSiteDaily: 1_000_000, suspiciousPeerEventsPerMin: 300,
    },
    migrationsDir: fileURLToPath(new URL('../../migrations', import.meta.url)),
    ...over,
  };
}

export function fakeDb(answer: (sql: string, params: unknown[]) => unknown[] = () => []): Db & { calls: string[] } {
  const calls: string[] = [];
  const db = {
    calls,
    async query(sql: string, params: unknown[] = []) {
      calls.push(sql);
      return answer(sql, params) as never;
    },
    async tx<T>(fn: (q: Db) => Promise<T>) {
      return fn(db as unknown as Db);
    },
    tzdataVersion: async () => '2026f',
    close: async () => {},
  };
  return db as unknown as Db & { calls: string[] };
}

export function fakeDeps(over: Partial<AppDeps> = {}): AppDeps & { logs: string[] } {
  const logs: string[] = [];
  return {
    db: fakeDb(),
    clock: { now: () => new Date('2026-11-20T18:00:00Z') },
    config: testConfig(),
    logger: {
      info: (e) => logs.push(`info ${e}`),
      warn: (e) => logs.push(`warn ${e}`),
      error: (e) => logs.push(`error ${e}`),
    },
    ledger: { ready: () => true },
    tzdata: '2026f',
    logs,
    ...over,
  };
}
