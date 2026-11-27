// M1-01 T-MIG-01..08 on the real Docker PostgreSQL (backend-test-plan §2).
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listMigrations, runMigrations } from '../../src/db/migrate.ts';
import { createDb } from '../../src/db/pool.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { MIGRATIONS_DIR } from '../support/pg-templates.ts';

async function asRole(url: string, sql: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: url, options: '-c search_path=trackmaru' });
  await c.connect();
  try {
    return await c.query(sql, params);
  } finally {
    await c.end();
  }
}

describe('migrations on an empty DB (T-MIG-01..03)', () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await createTestDb({ migrated: false });
  });
  afterAll(() => db.drop());

  it('T-MIG-01 applies every file and records it', async () => {
    const files = listMigrations(MIGRATIONS_DIR);
    expect(files.length).toBeGreaterThan(0);
    const r = await runMigrations({ connectionString: db.migratorUrl, dir: MIGRATIONS_DIR });
    expect(r.applied).toEqual(files.map((f) => f.version));
    const rows = await db.admin('select version from trackmaru.schema_migrations order by version');
    expect(rows.rows.map((x) => x.version)).toEqual(files.map((f) => f.version));
  });

  it('T-MIG-02 re-running is a no-op', async () => {
    const r = await runMigrations({ connectionString: db.migratorUrl, dir: MIGRATIONS_DIR });
    expect(r.applied).toEqual([]);
  });

  it('T-MIG-02b a changed applied file is detected (checksum)', async () => {
    await db.admin(`update trackmaru.schema_migrations set checksum = 'x' where version = (select min(version) from trackmaru.schema_migrations)`);
    await expect(runMigrations({ connectionString: db.migratorUrl, dir: MIGRATIONS_DIR })).rejects.toThrow(/checksum/);
  });
});

describe('concurrent runners (T-MIG-03)', () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await createTestDb({ migrated: false });
  });
  afterAll(() => db.drop());

  it('two processes applying at once apply each file exactly once', async () => {
    const [a, b] = await Promise.all([
      runMigrations({ connectionString: db.migratorUrl, dir: MIGRATIONS_DIR }),
      runMigrations({ connectionString: db.migratorUrl, dir: MIGRATIONS_DIR }),
    ]);
    const total = [...a.applied, ...b.applied].sort();
    expect(total).toEqual(listMigrations(MIGRATIONS_DIR).map((f) => f.version));
  });
});

describe('schema invariants (T-MIG-04..08)', () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await createTestDb();
    for (const id of ['00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a2']) {
      await db.admin(`insert into trackmaru.sites(site_id, name, timezone) values ($1, 'x', 'UTC')`, [id]);
    }
  });
  afterAll(() => db.drop());

  const insertEvent = (site: string) =>
    asRole(
      db.appUrl,
      `insert into events(site_id, event_id, type, occurred_at, received_at, anon_id, id_persistence, session_id, page_id, seq, path,
         is_bot, is_internal, flags, sdk_version, contract_version, props)
       values ($1, '00000000-0000-4000-8000-000000000999', 'pageview', now(), now(), gen_random_uuid(), 'persistent',
         gen_random_uuid(), gen_random_uuid(), 1, '/', false, false, '{}', '0.1.0', 1, '{}')
       on conflict (site_id, event_id) do nothing`,
      [site],
    );

  it('T-MIG-04 UNIQUE(site_id, event_id): duplicate is a no-op, other site is a separate row', async () => {
    expect((await insertEvent('00000000-0000-4000-8000-0000000000a1')).rowCount).toBe(1);
    expect((await insertEvent('00000000-0000-4000-8000-0000000000a1')).rowCount).toBe(0);
    expect((await insertEvent('00000000-0000-4000-8000-0000000000a2')).rowCount).toBe(1);
  });

  it('T-MIG-05 no raw IP / UA / URL columns anywhere in the schema', async () => {
    const r = await db.admin(`select table_name, column_name from information_schema.columns where table_schema = 'trackmaru'`);
    const bad = r.rows.filter((x) =>
      /(^|_)(ip|ips|ua|addr|address|peer|url|uri|user_agent|useragent|referer|referrer_url)(_|$)|^raw_/.test(String(x.column_name)),
    );
    expect(bad).toEqual([]);
  });

  it('T-MIG-06 event indexes exist', async () => {
    const r = await db.admin(`select indexdef from pg_indexes where schemaname = 'trackmaru' and tablename = 'events'`);
    const defs = r.rows.map((x) => String(x.indexdef)).join('\n');
    for (const cols of ['site_id, event_id', 'site_id, occurred_at', 'site_id, session_id', 'site_id, page_id', 'site_id, anon_id']) {
      expect(defs).toContain(`(${cols})`);
    }
  });

  it('T-MIG-07 tzdata comes only from the DB function; missing function → "unknown" (env ignored)', async () => {
    const app = createDb({ connectionString: db.appUrl });
    try {
      expect(await app.tzdataVersion()).toBe('2026f');
    } finally {
      await app.close();
    }
    const fnDef = await db.admin(`select prosecdef, proconfig from pg_proc where proname = 'trackmaru_tzdata_version'`);
    expect(fnDef.rows[0]).toMatchObject({ prosecdef: true, proconfig: ['search_path=pg_catalog'] });
    const other = await createTestDb();
    try {
      await other.admin('revoke execute on function public.trackmaru_tzdata_version() from trackmaru_app');
      process.env.TM_DB_TZDATA = '2099z';
      const app2 = createDb({ connectionString: other.appUrl });
      try {
        expect(await app2.tzdataVersion()).toBe('unknown');
      } finally {
        await app2.close();
        delete process.env.TM_DB_TZDATA;
      }
    } finally {
      await other.drop();
    }
  });

  it('T-MIG-08 runtime role: DML only, no CREATE, no file reads', async () => {
    await expect(asRole(db.appUrl, 'create table trackmaru.x(a int)')).rejects.toThrow(/permission denied/);
    await expect(asRole(db.appUrl, 'create table public.x(a int)')).rejects.toThrow(/permission denied/);
    await expect(asRole(db.appUrl, 'create schema y')).rejects.toThrow(/permission denied/);
    await expect(asRole(db.appUrl, `select pg_read_file('/etc/hostname')`)).rejects.toThrow(/permission denied/);
    await expect(asRole(db.appUrl, 'truncate events')).rejects.toThrow(/permission denied/);
    await expect(asRole(db.appUrl, 'select count(*) from events')).resolves.toBeTruthy();
  });
});
