// I-RET-01..03 on real PostgreSQL (M3-01): exact UTC cutoff, batched and resumable, per-site isolation; the deletion
// ledger mirror is never touched by retention.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/db/pool.ts';
import { runRetention } from '../../src/retention/job.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { insertEvent, seedSite } from '../support/fixtures.ts';

const NOW = new Date('2026-11-20T18:00:00.000Z');
const DAY = 86_400_000;

describe('retention (I-RET)', () => {
  let db: TestDb;
  let app: Db;
  beforeAll(async () => {
    db = await createTestDb();
    app = createDb({ connectionString: db.appUrl, max: 2 });
  });
  afterAll(async () => {
    await app.close();
    await db.drop();
  });
  const count = async (site: string) => Number((await db.admin('select count(*)::int n from trackmaru.events where site_id = $1', [site])).rows[0]!.n);

  it('I-RET-01 boundary: 1 ms before the cutoff is deleted, the cutoff instant and later are kept', async () => {
    const s = await seedSite(db, { tz: 'Asia/Seoul' });
    await db.admin('update trackmaru.sites set retention_days = 30 where site_id = $1', [s.siteId]);
    const cut = NOW.getTime() - 30 * DAY;
    const old = await insertEvent(db, s.siteId, { at: new Date(cut - 1) });
    const edge = await insertEvent(db, s.siteId, { at: new Date(cut) });
    const fresh = await insertEvent(db, s.siteId, { at: new Date(cut + 1) });
    await runRetention(app, NOW);
    const left = (await db.admin('select event_id::text id from trackmaru.events where site_id = $1', [s.siteId])).rows.map((r) => r.id);
    expect(left.sort()).toEqual([edge, fresh].sort());
    expect(left).not.toContain(old);
  });

  it('I-RET-02 batches: a large site is emptied batch by batch; an interrupted run resumes idempotently', async () => {
    const s = await seedSite(db, { tz: 'UTC' });
    await db.admin('update trackmaru.sites set retention_days = 1 where site_id = $1', [s.siteId]);
    await db.admin(
      `insert into trackmaru.events(site_id, event_id, type, occurred_at, received_at, anon_id, id_persistence, session_id, page_id, seq, path, is_bot, is_internal, sdk_version, contract_version)
       select $1, gen_random_uuid(), 'pageview', $2::timestamptz - make_interval(secs => g), $2, gen_random_uuid(), 'persistent', gen_random_uuid(), gen_random_uuid(), 1, '/', false, false, '0.1.0', 1
       from generate_series(1, 2500) g`,
      [s.siteId, new Date(NOW.getTime() - 3 * DAY)],
    );
    await insertEvent(db, s.siteId, { at: NOW });
    const first = await runRetention(app, NOW, { batch: 1000, maxBatches: 2, siteId: s.siteId }); // "interrupted" after two batches
    expect(first.events).toBe(2000);
    expect(await count(s.siteId)).toBe(501);
    const rest = await runRetention(app, NOW, { batch: 1000 });
    expect(rest.events).toBe(500);
    expect(await count(s.siteId)).toBe(1);
    expect((await runRetention(app, NOW, { batch: 1000 })).events).toBe(0);
  });

  it('I-RET-03 per-site retention: another site keeps its rows; site-local day counters before the cutoff day go too', async () => {
    const short = await seedSite(db, { tz: 'America/Edmonton' });
    const long = await seedSite(db, { tz: 'UTC' });
    await db.admin('update trackmaru.sites set retention_days = 10 where site_id = $1', [short.siteId]);
    await db.admin('update trackmaru.sites set retention_days = 400 where site_id = $1', [long.siteId]);
    const at = new Date(NOW.getTime() - 20 * DAY);
    await insertEvent(db, short.siteId, { at });
    await insertEvent(db, long.siteId, { at });
    for (const s of [short, long]) {
      await db.admin(`insert into trackmaru.data_quality_counters(site_id, day, counter, n) values ($1, '2026-10-31', 'prop_invalid', 3), ($1, '2026-11-15', 'prop_invalid', 1)`, [s.siteId]);
      await db.admin(`insert into trackmaru.ingest_rejections(site_id, day, reason, n) values ($1, '2026-10-31', 'invalid_value', 2)`, [s.siteId]);
      await db.admin(`insert into trackmaru.site_daily_usage(site_id, day, n) values ($1, '2026-10-31', 9)`, [s.siteId]);
    }
    await db.admin('insert into trackmaru.deletion_ledger(ledger_seq, kind, site_id, anon_hmac, requested_at) values (9001, $1, $2, null, $3)', ['site', short.siteId, at]);
    await runRetention(app, NOW);
    expect(await count(short.siteId)).toBe(0);
    expect(await count(long.siteId)).toBe(1);
    const days = async (t: string, s: string) => (await db.admin(`select to_char(day, 'YYYY-MM-DD') d from trackmaru.${t} where site_id = $1 order by day`, [s])).rows.map((r) => r.d);
    expect(await days('data_quality_counters', short.siteId)).toEqual(['2026-11-15']);
    expect(await days('ingest_rejections', short.siteId)).toEqual([]);
    expect(await days('site_daily_usage', short.siteId)).toEqual([]);
    expect(await days('data_quality_counters', long.siteId)).toEqual(['2026-10-31', '2026-11-15']);
    expect((await db.admin('select count(*)::int n from trackmaru.deletion_ledger where ledger_seq = 9001')).rows[0]!.n).toBe(1);
  });
});
