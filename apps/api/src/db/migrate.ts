// Forward-only SQL migration runner (ADR-005). Runs as trackmaru_migrator, serialised by a session advisory lock.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { acquireSingleton, pgLockClient } from '../ledger/singleton.ts';

export interface Migration {
  version: string;
  sql: string;
  checksum: string;
}

const NAME = /^(\d{4}_[a-z0-9_]+)\.sql$/;
const LOCK_KEY = 'trackmaru:migrate';

export function listMigrations(dir: string): Migration[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => {
      const m = NAME.exec(f);
      if (!m) throw new Error(`bad migration file name: ${f} (expected NNNN_name.sql)`);
      const sql = readFileSync(join(dir, f), 'utf8');
      return { version: m[1]!, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    })
    .sort((a, b) => (a.version < b.version ? -1 : 1));
}

export async function runMigrations({ connectionString, dir }: { connectionString: string; dir: string }): Promise<{ applied: string[] }> {
  const files = listMigrations(dir);
  const c = new pg.Client({ connectionString, options: '-c search_path=trackmaru' });
  await c.connect();
  try {
    await c.query('select pg_advisory_lock(hashtext($1))', [LOCK_KEY]);
    try {
      await c.query(`create table if not exists schema_migrations (
        version text primary key, checksum text not null, applied_at timestamptz not null default now())`);
      const done = new Map<string, string>(
        (await c.query<{ version: string; checksum: string }>('select version, checksum from schema_migrations')).rows.map((r) => [r.version, r.checksum]),
      );
      for (const [v, sum] of done) {
        const f = files.find((x) => x.version === v);
        if (f && f.checksum !== sum) throw new Error(`migration ${v} checksum mismatch: an applied file was edited`);
      }
      const applied: string[] = [];
      for (const f of files) {
        if (done.has(f.version)) continue;
        await c.query('begin');
        try {
          await c.query(f.sql);
          await c.query('insert into schema_migrations(version, checksum) values ($1, $2)', [f.version, f.checksum]);
          await c.query('commit');
        } catch (e) {
          await c.query('rollback');
          throw new Error(`migration ${f.version} failed: ${(e as Error).message}`);
        }
        applied.push(f.version);
      }
      return { applied };
    } finally {
      await c.query('select pg_advisory_unlock(hashtext($1))', [LOCK_KEY]);
    }
  } finally {
    await c.end();
  }
}

// For /readyz: versions present on disk but not recorded in the DB (read with the runtime role).
export async function pendingMigrations(query: (sql: string) => Promise<{ version: string }[]>, dir: string): Promise<string[]> {
  const done = new Set((await query('select version from schema_migrations')).map((r) => r.version));
  return listMigrations(dir).map((f) => f.version).filter((v) => !done.has(v));
}

// Standalone `cli.ts migrate` (parent review, restore boundary): take the instance singleton first, so a migrate can run
// neither while the app runs nor while a restore holds the DB (advisory locks are per database). Held → SingletonHeld.
export async function migrateExclusive(connectionString: string, dir: string): Promise<{ applied: string[] }> {
  const lock = await acquireSingleton(pgLockClient(connectionString), () => {});
  try {
    return await runMigrations({ connectionString, dir });
  } finally {
    await lock.release();
  }
}
