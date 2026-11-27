// Parent review (restore ↔ start race): while a restore holds the DB-session singleton, a new server — even with a
// migrator URL — must not touch the empty target (no business table, no schema_migrations) and must fail to start;
// the standalone `cli.ts migrate` must refuse too. A failed start releases the lock. Own isolated DBs only.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { migrateExclusive } from '../../src/db/migrate.ts';
import { SingletonHeld, acquireSingleton, pgLockClient } from '../../src/ledger/singleton.ts';
import { startServer } from '../../src/server.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { MIGRATIONS_DIR } from '../support/pg-templates.ts';

const PREFIX = join(tmpdir(), 'tm-t1vn-race-');
const tables = async (db: TestDb) =>
  (await db.admin("select table_name from information_schema.tables where table_schema = 'trackmaru' order by 1")).rows.map((r) => r.table_name);

describe('restore singleton vs a starting server / standalone migrate', () => {
  let root = '';
  const dbs: TestDb[] = [];
  beforeAll(() => {
    root = mkdtempSync(PREFIX);
  });
  afterAll(async () => {
    for (const d of dbs) await d.drop().catch(() => {});
    if (root.startsWith(PREFIX)) rmSync(root, { recursive: true });
  });
  const env = (db: TestDb) => ({
    TM_DATABASE_URL: db.appUrl, TM_MIGRATOR_DATABASE_URL: db.migratorUrl, TM_PUBLIC_ORIGIN: 'http://localhost:8787', TM_COOKIE_SECURE: 'false',
    PORT: '0', TM_METRICS_PORT: 'off', TM_LEDGER_DIR: mkdtempSync(join(root, 'led-')), TM_LEDGER_SECRET: 'race-ledger-secret-0123456789abcdef',
  });

  it('a held restore lock: startServer (with migrator URL) fails with SingletonHeld and creates no table at all; ledger dir untouched', async () => {
    const target = await createTestDb({ migrated: false });
    dbs.push(target);
    const e = env(target);
    const restore = await acquireSingleton(pgLockClient(target.migratorUrl), () => {}); // what runRestore holds
    try {
      const logs: string[] = [];
      await expect(startServer(loadConfig(e), { log: (l) => logs.push(l) })).rejects.toBeInstanceOf(SingletonHeld);
      expect(await tables(target)).toEqual([]);
      expect(readdirSync(e.TM_LEDGER_DIR)).toEqual([]);
      expect(logs.some((l) => l.includes('"event":"ledger_singleton_held"'))).toBe(true);
      expect(logs.some((l) => l.includes('migrations_applied'))).toBe(false);
    } finally {
      await restore.release();
    }
    const s = await startServer(loadConfig(e), { log: () => {} }); // control: free lock → migrates and starts
    await s.close();
    expect(await tables(target)).toContain('schema_migrations');
  });

  it('a held restore lock: the standalone migrate (cli.ts migrate) refuses and creates nothing', async () => {
    const target = await createTestDb({ migrated: false });
    dbs.push(target);
    const restore = await acquireSingleton(pgLockClient(target.migratorUrl), () => {});
    try {
      await expect(migrateExclusive(target.migratorUrl, MIGRATIONS_DIR)).rejects.toBeInstanceOf(SingletonHeld);
      expect(await tables(target)).toEqual([]);
    } finally {
      await restore.release();
    }
    expect((await migrateExclusive(target.migratorUrl, MIGRATIONS_DIR)).applied.length).toBeGreaterThan(0);
  });

  it('a failed start (broken migration) releases the singleton at once', async () => {
    const target = await createTestDb({ migrated: false });
    dbs.push(target);
    const bad = join(root, 'bad');
    mkdirSync(bad);
    for (const f of readdirSync(MIGRATIONS_DIR)) copyFileSync(join(MIGRATIONS_DIR, f), join(bad, f));
    writeFileSync(join(bad, '9999_broken.sql'), 'select 1/0;\n');
    const cfg = loadConfig(env(target));
    cfg.app.migrationsDir = bad;
    await expect(startServer(cfg, { log: () => {} })).rejects.toThrow(/9999_broken/);
    const again = await acquireSingleton(pgLockClient(target.migratorUrl), () => {});
    await again.release();
  });
});
