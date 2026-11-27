// Test DB templates on the fixed Docker PostgreSQL (ADR-005). Never PGlite, never skip.
// Every vitest invocation gets its own prefix `tm_tpl_<project>_<pid>_<rand>` (I-TEST-01), so parallel runs
// (QA, other workers) never recreate or drop each other's databases. <prefix>_base = init.sql only,
// <prefix>_mig = base + all migrations, <prefix>_c<rand> = per-test-file clones. Teardown drops only <prefix>*.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { runMigrations } from '../../src/db/migrate.ts';

export const ADMIN_URL =
  process.env.TM_TEST_PG_ADMIN_URL ?? 'postgres://postgres:trackmaru_dev_only@127.0.0.1:55432/trackmaru';
export const MIGRATOR_CRED = 'trackmaru_migrator:trackmaru_migrator_dev';
export const APP_CRED = 'trackmaru_app:trackmaru_app_dev';

const INIT_SQL = fileURLToPath(new URL('../../../../infra/db/init.sql', import.meta.url));
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));
const INIT_LOCK = 'trackmaru:test-init-sql';

export function urlFor(db: string, cred?: string): string {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${db}`;
  if (cred) {
    const [user, pass] = cred.split(':');
    u.username = user!;
    u.password = pass!;
  }
  return u.toString();
}

async function admin<T>(fn: (c: pg.Client) => Promise<T>, db = new URL(ADMIN_URL).pathname.slice(1)): Promise<T> {
  const c = new pg.Client({ connectionString: urlFor(db) });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

const ident = (s: string) => {
  if (!/^[a-z0-9_]+$/.test(s)) throw new Error(`bad identifier ${s}`);
  return `"${s}"`;
};

export async function dropDatabase(name: string): Promise<void> {
  await admin((c) => c.query(`DROP DATABASE IF EXISTS ${ident(name)} WITH (FORCE)`));
}

export function newRunPrefix(project: string): string {
  return `tm_tpl_${project}_${process.pid}_${randomBytes(4).toString('hex')}`;
}

// Drops every database of exactly this run (templates and leftover clones), nothing else.
export async function cleanupPrefix(prefix: string): Promise<void> {
  if (!/^tm_tpl_[a-z]+_\d+_[0-9a-f]{8}$/.test(prefix)) throw new Error(`refusing to clean unexpected prefix ${prefix}`);
  const names = (await admin((c) => c.query<{ datname: string }>('select datname from pg_database where datname like $1', [`${prefix}%`]))).rows;
  for (const { datname } of names) {
    await admin((c) => c.query(`UPDATE pg_database SET datistemplate = false WHERE datname = $1`, [datname]));
    await dropDatabase(datname);
  }
}

export async function prepareTemplates(prefix: string): Promise<void> {
  try {
    await admin((c) => c.query('select 1'));
  } catch (e) {
    throw new Error(
      `Test PostgreSQL unreachable at ${new URL(ADMIN_URL).host}. Run \`pnpm db:up\` first (tests never skip DB). Cause: ${(e as Error).message}`,
    );
  }
  const base = `${prefix}_base`;
  const mig = `${prefix}_mig`;
  for (const n of [mig, base]) {
    await admin((c) => c.query(`UPDATE pg_database SET datistemplate = false WHERE datname = $1`, [n]));
    await dropDatabase(n);
  }
  await admin((c) => c.query(`CREATE DATABASE ${ident(base)} TEMPLATE template0`));
  // I-TEST-02: init.sql touches cluster-shared catalog rows (GRANT CONNECT ON DATABASE trackmaru → one pg_database
  // row, roles), so concurrent runs fail with "tuple concurrently updated". Advisory locks are per database, so the
  // lock is held on the shared admin DB (same ADMIN_URL for api, dashboard and SDK runs) while init.sql runs on `base`.
  await admin(async (lock) => {
    await lock.query('select pg_advisory_lock(hashtext($1))', [INIT_LOCK]);
    try {
      await admin((c) => c.query(readFileSync(INIT_SQL, 'utf8')), base);
    } finally {
      await lock.query('select pg_advisory_unlock(hashtext($1))', [INIT_LOCK]);
    }
  });
  await admin((c) => c.query(`CREATE DATABASE ${ident(mig)} TEMPLATE ${ident(base)}`));
  await runMigrations({ connectionString: urlFor(mig, MIGRATOR_CRED), dir: MIGRATIONS_DIR });
}

export async function cloneDatabase(template: string, name: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await admin((c) => c.query(`CREATE DATABASE ${ident(name)} TEMPLATE ${ident(template)}`));
      return;
    } catch (e) {
      if (attempt >= 20 || !/being accessed by other users/.test((e as Error).message)) throw e;
      await new Promise((r) => setTimeout(r, 100 + attempt * 50));
    }
  }
}

export async function adminQuery(db: string, sql: string, params: unknown[] = []): Promise<pg.QueryResult> {
  return admin((c) => c.query(sql, params), db);
}
