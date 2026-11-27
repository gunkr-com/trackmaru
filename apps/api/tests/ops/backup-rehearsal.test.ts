// O-BAK-01..03 rehearsal (M3-03, FX-13 in full) with the real backup / restore CLI functions and PostgreSQL 18.7's
// pg_dump / pg_restore (dev DB container through the test argv adapter; only this run's isolated DBs are touched).
// Seed → backup (t0) → site S3 deletion (seq 1) + visitor A5 deletion (seq 2) → restore t0 into a new empty DB with
// the ledger volume kept → start → replay → ready → row-for-row equal to the live DB. Then: ledger rolled back too →
// fail-closed; restore failures exit non-zero and leave nothing behind.
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDb, type Db } from '../../src/db/pool.ts';
import { runBackup, runRestore } from '../../src/ops/backup.ts';
import { acquireSingleton, pgLockClient } from '../../src/ledger/singleton.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { devContainerExec } from '../support/docker-pg.ts';
import { insertEvent, seedSite } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const PREFIX = join(tmpdir(), 'tm-t1vn-bak-');
const tables = async (db: TestDb) => Number((await db.admin("select count(*)::int n from information_schema.tables where table_schema = 'trackmaru'")).rows[0]!.n);
const ids = async (db: TestDb) => (await db.admin('select event_id::text id from trackmaru.events order by 1')).rows.map((r) => r.id as string);
const n = async (db: TestDb, sql: string, p: unknown[] = []) => Number((await db.admin(sql, p)).rows[0]!.n);

describe('backup / restore rehearsal', () => {
  const exec = devContainerExec(inject('tplPrefix'));
  let root = '';
  let ledgerDir = '';
  let backupDir = '';
  let src: TestDb;
  const extra: TestDb[] = [];
  const pools: Db[] = [];
  const servers: TestServer[] = [];
  const pool = (db: TestDb) => {
    const p = createDb({ connectionString: db.migratorUrl, max: 1 });
    pools.push(p);
    return p;
  };
  const deps = (db: TestDb) => ({ url: db.migratorUrl, exec, q: pool(db), forbiddenDirs: [ledgerDir], lock: () => acquireSingleton(pgLockClient(db.migratorUrl), () => {}) });
  const fresh = async () => {
    const db = await createTestDb({ migrated: false }); // init.sql roles + empty trackmaru schema
    extra.push(db);
    return db;
  };
  let s1 = '', s3 = '', a5 = '', dump = '', live: string[] = [], t0Ledger = '';

  beforeAll(async () => {
    root = mkdtempSync(PREFIX);
    ledgerDir = join(root, 'ledger');
    backupDir = join(root, 'backup');
    mkdirSync(ledgerDir);
    mkdirSync(backupDir);
    src = await createTestDb();
    const S1 = await seedSite(src, { tz: 'UTC', origins: ['https://s1.example'] });
    const S3 = await seedSite(src, { tz: 'UTC', origins: ['https://s3.example'] });
    [s1, s3, a5] = [S1.siteId, S3.siteId, randomUUID()];
    for (let i = 0; i < 2; i++) await insertEvent(src, s1, { anon: a5, at: '2026-11-24T00:00:00Z' });
    for (let i = 0; i < 3; i++) await insertEvent(src, s1, { at: '2026-11-24T00:00:00Z' });
    await insertEvent(src, s3, { at: '2026-11-24T00:00:00Z' });
    const first = await startTestServer(src, { ledger: { dir: ledgerDir } });
    await first.close();
    t0Ledger = readFileSync(join(ledgerDir, 'deletions.jsonl'), 'utf8');
  });
  afterAll(async () => {
    for (const s of servers) await s.close().catch(() => {});
    for (const p of pools) await p.close().catch(() => {});
    for (const d of [...extra, src]) await d.drop().catch(() => {});
    if (root.startsWith(PREFIX)) rmSync(root, { recursive: true });
  });

  it('backup: 0600 custom-format archive outside the ledger dir; secrets never in argv or output; refused inside the ledger dir', async () => {
    dump = join(backupDir, 't0.dump');
    const r = await runBackup(deps(src), dump);
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(statSync(dump).mode & 0o777).toBe(0o600);
    expect(readFileSync(dump).subarray(0, 5).toString()).toBe('PGDMP');
    expect((await runBackup(deps(src), join(ledgerDir, 'x.dump'))).code).toBe(1);
    const visible = JSON.stringify(exec.argv) + r.lines.join('\n');
    expect(visible).not.toContain('trackmaru_migrator_dev');
    expect(visible).not.toContain('postgresql://');
  });

  it('O-BAK-01 / FX-13: delete after t0, restore t0 into a new DB, start: replay → ready, equal to the live DB row for row', async () => {
    const srv = await startTestServer(src, { ledger: { dir: ledgerDir } });
    expect(await srv.ledger!.deleteSite(s3)).toBe(1);
    expect(await srv.ledger!.deleteVisitor(s1, a5)).toBe(2);
    await srv.close();
    live = await ids(src);

    const target = await fresh();
    const r = await runRestore(deps(target), dump);
    expect(r.code, r.lines.join('\n')).toBe(0);
    expect(await n(target, 'select count(*)::int n from trackmaru.events where anon_id = $1', [a5])).toBe(2); // t0 state
    const app = await startTestServer(target, { ledger: { dir: ledgerDir } });
    servers.push(app);
    expect((await app.req('GET', '/readyz')).status).toBe(200);
    expect(await ids(target)).toEqual(live);
    expect(await n(target, 'select count(*)::int n from trackmaru.sites where site_id = $1', [s3])).toBe(0);
    expect(await n(target, 'select count(*)::int n from trackmaru.site_origins where site_id = $1', [s3])).toBe(0);
    expect(await n(target, 'select ledger_seq::int n from trackmaru.reconcile_watermark')).toBe(2);
    // the runtime role still has exactly its grants after the restore (schema_migrations read-only)
    await expect(target.admin('set role trackmaru_app; insert into trackmaru.schema_migrations(version, checksum) values ($1, $2)', ['9999_x', 'x'])).rejects.toThrow();
  });

  it('O-BAK-02 ledger volume rolled back to the t0 copy as well → fail-closed (FX-15(f))', async () => {
    const target = await fresh();
    expect((await runRestore(deps(target), dump)).code).toBe(0);
    const warm = await startTestServer(target, { ledger: { dir: ledgerDir } }); // replays to watermark 2
    await warm.close();
    const oldDir = join(root, 'ledger-t0');
    mkdirSync(oldDir);
    writeFileSync(join(oldDir, 'deletions.jsonl'), t0Ledger);
    const app = await startTestServer(target, { ledger: { dir: oldDir } });
    servers.push(app);
    const rz = await app.req('GET', '/readyz');
    expect([rz.status, rz.json().checks.ledger]).toEqual([503, 'fail_closed']);
  });

  it('O-BAK-03 restore failures exit non-zero and leave no partial state: non-empty target, damaged archive', async () => {
    const used = await fresh();
    expect((await runRestore(deps(used), dump)).code).toBe(0);
    const again = await runRestore(deps(used), dump);
    expect([again.code, again.lines.join('\n')]).toEqual([1, expect.stringMatching(/not empty/)]);

    const broken = join(backupDir, 'broken.dump');
    copyFileSync(dump, broken);
    truncateSync(broken, Math.floor(statSync(dump).size * 0.6));
    const target = await fresh();
    const r = await runRestore(deps(target), broken);
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/nothing was applied/);
    expect(await tables(target)).toBe(0);
  });

  it('ADR-012: while the target DB singleton is held (a running app), restore is refused and the target stays empty; after release it restores', async () => {
    const target = await fresh();
    const held = await acquireSingleton(pgLockClient(target.appUrl), () => {}); // the app's lock session (runtime role)
    const pg0 = exec.argv.length;
    let r;
    try {
      r = await runRestore(deps(target), dump);
    } finally {
      await held.release();
    }
    expect([r.code, r.lines.join('\n')]).toEqual([1, expect.stringMatching(/stop the app first/)]);
    expect(exec.argv.length).toBe(pg0); // no pg_restore was started
    expect(await tables(target)).toBe(0);
    const ok = await runRestore(deps(target), dump);
    expect(ok.code, ok.lines.join('\n')).toBe(0);
    expect(await tables(target)).toBeGreaterThan(0);
    expect((await ids(target)).length).toBe(6); // the t0 seed: 2 A5 + 3 other S1 + 1 S3 events
  });
});
