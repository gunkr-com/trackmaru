// Shared PostgreSQL access for every module (backend-test-plan §0a). One pg Pool, parameter binding only.
import pg from 'pg';

export interface Queryable {
  query<R extends object = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<R[]>;
}

export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  // ADR-006: the DB function's real result; missing/failed → 'unknown'. Environment values are never used.
  tzdataVersion(): Promise<string>;
  close(): Promise<void>;
}

const INT8 = 20;
const NUMERIC = 1700;

function int8(v: string): number {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`int8 value out of safe range: ${v}`);
  return n;
}

export function poolConfig({ connectionString, max = 10 }: { connectionString: string; max?: number }): pg.PoolConfig {
  return {
    connectionString,
    max,
    options: '-c search_path=trackmaru',
    types: {
      getTypeParser: ((oid: number, format?: string) => {
        if (oid === INT8) return int8;
        if (oid === NUMERIC) return (v: string) => Number(v);
        return pg.types.getTypeParser(oid, format as 'text');
      }) as pg.CustomTypesConfig['getTypeParser'],
    },
  };
}

export function createDb(opts: { connectionString: string; max?: number }): Db {
  const pool = new pg.Pool(poolConfig(opts));
  pool.on('error', () => {
    /* idle client errors surface on the next query; never log connection details */
  });
  const run = async <R extends object>(c: pg.Pool | pg.PoolClient, sql: string, params?: unknown[]) =>
    (await c.query<R>(sql, params as unknown[])).rows;
  return {
    query: (sql, params) => run(pool, sql, params),
    async tx(fn) {
      const c = await pool.connect();
      // A checked-out client has no pool 'error' listener: a lost connection (terminated backend, network drop) would
      // be an uncaught exception. Swallow it here — the pending query rejects anyway — and destroy that client.
      let broken: Error | null = null;
      const onError = (e: Error) => void (broken = e);
      c.on('error', onError);
      try {
        await c.query('begin');
        const out = await fn({ query: (sql, params) => run(c, sql, params) });
        await c.query('commit');
        return out;
      } catch (e) {
        await c.query('rollback').catch((re: Error) => void (broken ??= re));
        throw e;
      } finally {
        c.off('error', onError);
        c.release(broken ?? undefined);
      }
    },
    async tzdataVersion() {
      try {
        const r = await pool.query<{ v: string | null }>('select public.trackmaru_tzdata_version() as v');
        const v = r.rows[0]?.v;
        return v && /^[0-9]{4}[a-z]$/.test(v) ? v : 'unknown';
      } catch {
        return 'unknown';
      }
    },
    close: () => pool.end(),
  };
}
