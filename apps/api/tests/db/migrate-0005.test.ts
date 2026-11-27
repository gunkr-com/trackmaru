// 0005_metrics_v2_definition_annotation on a real PostgreSQL database (contracts/README change rule 3, ADR-018):
// installing the metrics_version 2 definition adds ONE automatic definition_change annotation to every site that
// exists and is not deleted at that moment. Additive only: nothing else is written, a normal re-run adds nothing,
// and a fresh database (no sites) gets no annotation.
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { insertEvent } from '../support/fixtures.ts';
import { MIGRATIONS_DIR } from '../support/pg-templates.ts';

const VERSION = '0005_metrics_v2_definition_annotation';
const TEXT = '서버 MET-16 v2 정의 설치: 등록된 SDK 0.2.0 표본만 집계하며 이전·미상 표본은 제외 수로 표시. 사이트 SDK 전환 시각은 아님.';
const count = async (db: TestDb, where = '') => Number((await db.admin(`select count(*)::int as n from trackmaru.annotations ${where}`)).rows[0]!.n);
const ms = (v: unknown) => new Date(v as string | Date).getTime();
const dump = async (db: TestDb, table: string) => (await db.admin(`select row_to_json(x)::text as j from trackmaru."${table}" x order by 1`)).rows.map((r) => String(r.j));

describe('0005: upgrade of a database that already has sites', () => {
  let db: TestDb;
  let before0005: string; // a directory holding only the migrations older than 0005
  const live = [randomUUID(), randomUUID()];
  const deleted = randomUUID();
  let eventsBefore: string[];
  let manual: string;
  let startedAt: number;

  beforeAll(async () => {
    db = await createTestDb({ migrated: false });
    before0005 = mkdtempSync(join(tmpdir(), 'tm-mig-before-0005-'));
    for (const f of readdirSync(MIGRATIONS_DIR).filter((n) => n.endsWith('.sql') && n < '0005')) copyFileSync(join(MIGRATIONS_DIR, f), join(before0005, f));
    const r = await runMigrations({ connectionString: db.migratorUrl, dir: before0005 });
    expect(r.applied).toHaveLength(4);
    for (const id of live) await db.admin(`insert into trackmaru.sites(site_id, name, timezone) values ($1, $2, 'UTC')`, [id, `live ${id.slice(0, 4)}`]);
    await db.admin(`insert into trackmaru.sites(site_id, name, timezone, deleted_at) values ($1, 'gone', 'UTC', now())`, [deleted]);
    manual = randomUUID();
    await db.admin(
      `insert into trackmaru.annotations(annotation_id, site_id, at, kind, text, created_by, created_at) values ($1, $2, '2026-11-01T00:00:00Z', 'manual', 'launch', null, '2026-11-01T00:00:00Z')`,
      [manual, live[0]],
    );
    await insertEvent(db, live[0]!, { at: '2026-11-10T00:00:00Z' });
    await insertEvent(db, deleted, { at: '2026-11-10T00:00:00Z' });
    eventsBefore = await dump(db, 'events');
    startedAt = Date.now();
  });
  afterAll(() => db.drop());

  it('the file exists and is the only new migration', async () => {
    const r = await runMigrations({ connectionString: db.migratorUrl, dir: MIGRATIONS_DIR });
    expect(r.applied).toEqual([VERSION]);
  });
  it('adds exactly one automatic annotation per live site, none for the deleted site', async () => {
    const rows = (await db.admin(`select site_id::text, kind, text, created_by, at, created_at from trackmaru.annotations where kind = 'definition_change' order by site_id`)).rows;
    expect(rows.map((r) => r.site_id)).toEqual([...live].sort());
    for (const r of rows) {
      expect(r.created_by).toBeNull();
      expect(r.text).toBe(TEXT);
      expect([...String(r.text)].length).toBeLessThanOrEqual(200);
      // dated at the installation of the server definition (this migration), not at any site's SDK change
      expect(ms(r.at)).toBe(ms(r.created_at));
      expect(ms(r.at)).toBeGreaterThanOrEqual(startedAt - 5000);
      expect(ms(r.at)).toBeLessThanOrEqual(Date.now() + 5000);
    }
  });
  it('touches nothing else: the manual annotation and every event row are byte-identical', async () => {
    const m = (await db.admin(`select kind, text, at from trackmaru.annotations where annotation_id = $1`, [manual])).rows[0];
    expect(m).toMatchObject({ kind: 'manual', text: 'launch' });
    expect(await count(db)).toBe(3);
    expect(await dump(db, 'events')).toEqual(eventsBefore);
  });
  it('a normal re-run applies nothing and adds no annotation', async () => {
    const r = await runMigrations({ connectionString: db.migratorUrl, dir: MIGRATIONS_DIR });
    expect(r.applied).toEqual([]);
    expect(await count(db)).toBe(3);
  });
  it('a site created after the installation gets no retrospective annotation', async () => {
    await db.admin(`insert into trackmaru.sites(site_id, name, timezone) values ($1, 'later', 'UTC')`, [randomUUID()]);
    await runMigrations({ connectionString: db.migratorUrl, dir: MIGRATIONS_DIR });
    expect(await count(db, `where kind = 'definition_change'`)).toBe(2);
  });
});

describe('0005: fresh database', () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await createTestDb({ migrated: false });
  });
  afterAll(() => db.drop());

  it('all migrations apply and no annotation is created when there is no site', async () => {
    const r = await runMigrations({ connectionString: db.migratorUrl, dir: MIGRATIONS_DIR });
    expect(r.applied[r.applied.length - 1]).toBe(VERSION);
    expect(await count(db)).toBe(0);
  });
});
