// M3-04 upgrade (backend-test-plan §4.5). O-UPG-01: a previous-release DB (M1 schema 0001–0002, data delivered by the M1
// app) is upgraded by the new server's start-time migration (advisory lock, forward only) and then answers exactly
// like a DB that had the current schema from the start and received the same deliveries. O-UPG-03: a failing
// migration stops the start (no service), leaves data and schema_migrations untouched; pending migrations without a
// migrator URL keep /readyz at 503. O-UPG-02 (previous contract major accepted for one release) has no subject yet.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { listMigrations, runMigrations } from '../../src/db/migrate.ts';
import { startServer } from '../../src/server.ts';
import { setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { deliver, dumpDb, loadFixture, seedSites } from '../support/fixtures.ts';
import { MIGRATIONS_DIR } from '../support/pg-templates.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const PREFIX = join(tmpdir(), 'tm-t1vn-upg-');
const fx = loadFixture('FX-01');
const M1_MIGRATIONS = ['0001_init', '0002_rejection_window'];

const env = (db: TestDb, ledgerDir: string, migrator: boolean) => ({
  TM_DATABASE_URL: db.appUrl, ...(migrator ? { TM_MIGRATOR_DATABASE_URL: db.migratorUrl } : {}), TM_PUBLIC_ORIGIN: 'http://localhost:8787',
  TM_COOKIE_SECURE: 'false', PORT: '0', TM_METRICS_PORT: 'off', TM_LEDGER_DIR: ledgerDir, TM_LEDGER_SECRET: 'upgrade-ledger-secret-0123456789abcdef',
});
const eventRows = async (db: TestDb) =>
  (await db.admin(`select row_to_json(e)::jsonb - 'site_id' as j from trackmaru.events e order by event_id`)).rows.map((r) => JSON.stringify(r.j));

async function deliverM1(db: TestDb) {
  const srv = await startTestServer(db, { stage: 'M1', now: fx.now });
  const sites = await seedSites(db, fx.sites);
  for (const b of fx.batches ?? []) await deliver(srv, b, sites);
  await srv.close();
  return sites;
}
async function overview(db: TestDb, siteIds: string[], srv: TestServer) {
  const owner = await setupOwner(srv, db, `owner_${db.name.slice(-6)}`);
  const u = (await db.admin('select user_id from trackmaru.users limit 1')).rows[0]!.user_id;
  const out: unknown[] = [];
  for (const s of siteIds) {
    await db.admin(`insert into trackmaru.site_members(site_id, user_id, role) values ($1, $2, 'owner')`, [s, u]);
    const r = await owner.get(`/api/v1/sites/${s}/overview?from=2026-11-20&to=2026-11-20`);
    expect(r.status).toBe(200);
    const body = r.json();
    delete body.meta.site_id; // differs by construction (random seed ids); everything else must match
    out.push(body);
  }
  return out;
}

describe('upgrade', () => {
  let root = '';
  const dbs: TestDb[] = [];
  beforeAll(() => {
    root = mkdtempSync(PREFIX);
  });
  afterAll(async () => {
    for (const d of dbs) await d.drop().catch(() => {});
    if (root.startsWith(PREFIX)) rmSync(root, { recursive: true });
  });
  const dir = (name: string, files: string[], extra?: [string, string]) => {
    const d = join(root, name);
    mkdirSync(d);
    for (const f of files) copyFileSync(join(MIGRATIONS_DIR, `${f}.sql`), join(d, `${f}.sql`));
    if (extra) writeFileSync(join(d, extra[0]), extra[1]);
    return d;
  };

  it('O-UPG-01 previous release (M1 schema + M1 deliveries) → new server start migrates forward → same rows, same overview as a current-schema DB', async () => {
    const old = await createTestDb({ migrated: false });
    const ref = await createTestDb();
    dbs.push(old, ref);
    const m1dir = dir('m1', M1_MIGRATIONS);
    expect((await runMigrations({ connectionString: old.migratorUrl, dir: m1dir })).applied).toEqual(M1_MIGRATIONS);
    const oldSites = await deliverM1(old);
    const refSites = await deliverM1(ref);
    expect(await eventRows(old)).toEqual(await eventRows(ref)); // same deliveries before the upgrade
    expect((await eventRows(old)).length).toBeGreaterThan(0);

    const logs: string[] = [];
    const s = await startServer(loadConfig(env(old, mkdtempSync(join(root, 'led-')), true)), { log: (l) => logs.push(l) });
    await s.close();
    expect(logs.map((l) => JSON.parse(l)).find((j) => j.event === 'migrations_applied')).toMatchObject({ count: listMigrations(MIGRATIONS_DIR).length - M1_MIGRATIONS.length });
    expect((await old.admin('select array_agg(version order by version) v from trackmaru.schema_migrations')).rows[0]!.v).toEqual(listMigrations(MIGRATIONS_DIR).map((m) => m.version));
    expect(await eventRows(old)).toEqual(await eventRows(ref));

    const a = await startTestServer(old, { now: fx.now });
    const b = await startTestServer(ref, { now: fx.now });
    try {
      const aliases = Object.keys(oldSites);
      const ov = await overview(old, aliases.map((k) => oldSites[k]!.siteId), a);
      const rv = await overview(ref, aliases.map((k) => refSites[k]!.siteId), b);
      expect(ov).toEqual(rv);
      const s1 = (ov[aliases.indexOf('S1')] as { data: { session_basis: { sessions: number } } }).data;
      expect(s1.session_basis.sessions).toBe(fx.expected.m1['overview 2026-11-20..2026-11-20'].session_basis.sessions);
    } finally {
      await a.close();
      await b.close();
    }
  });

  it('O-UPG-03 a failing migration: the start fails before listening, data and schema_migrations unchanged', async () => {
    const db = await createTestDb();
    dbs.push(db);
    await deliverM1(db);
    const before = await dumpDb(db);
    const bad = dir('bad', listMigrations(MIGRATIONS_DIR).map((m) => m.version), ['9999_broken.sql', 'create table trackmaru.upg_probe(x int);\nselect 1/0;\n']);
    const cfg = loadConfig(env(db, mkdtempSync(join(root, 'led-')), true));
    cfg.app.migrationsDir = bad;
    const logs: string[] = [];
    await expect(startServer(cfg, { log: (l) => logs.push(l) })).rejects.toThrow(/migration 9999_broken failed/);
    expect(logs.some((l) => l.includes('server_listening'))).toBe(false);
    expect(await dumpDb(db)).toBe(before);
    expect((await db.admin(`select to_regclass('trackmaru.upg_probe') is null as gone`)).rows[0]!.gone).toBe(true);
  });

  it('O-UPG-03 pending migrations without a migrator URL: the server runs but /readyz is 503 migrations=pending', async () => {
    const db = await createTestDb({ migrated: false });
    dbs.push(db);
    await runMigrations({ connectionString: db.migratorUrl, dir: dir('m1b', M1_MIGRATIONS) });
    const s = await startServer(loadConfig(env(db, mkdtempSync(join(root, 'led-')), false)), { log: () => {} });
    try {
      const r = await fetch(`http://127.0.0.1:${s.port}/readyz`);
      expect([r.status, ((await r.json()) as { checks: { migrations: string } }).checks.migrations]).toEqual([503, 'pending']);
    } finally {
      await s.close();
    }
  });

  it.todo('O-UPG-02 previous contract major accepted for one release (contract v1 only so far)');
});
