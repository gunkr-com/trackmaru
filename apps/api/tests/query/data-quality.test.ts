// M2-04 GET …/data-quality (I-Q2-02, I-Q2-09, I-Q2-10) on a stage 'M2' app: FX-06, FX-08, FX-07 counters, late
// orphan segment. Counters are summed by day ∈ [from, to] (backend Q9: new rows only, occurred_at local day).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { Client, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { deliver, loadFixture, type FxBatch, type FxSite, type SeededSite } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const valid = (body: unknown) => {
  const v = validator('query-api', 'DataQualityResponse');
  if (!v(body)) throw new Error(`DataQualityResponse invalid: ${JSON.stringify(v.errors)}`);
};
async function siteFor(owner: Client, s: FxSite): Promise<SeededSite> {
  const r = await createSite(owner, { name: s.alias, timezone: s.tz, origins: s.origins ?? [] });
  return { siteId: r.site.site_id, key: r.key.public_key, keyId: r.key.key_id, tz: s.tz, origins: s.origins ?? [] };
}
const ZERO_REJECTED = { unknown_field: 0, missing_field: 0, invalid_value: 0, malformed_batch: 0, too_large: 0, origin_denied: 0, rate_limited: 0, quota_exceeded: 0 };
const AGENT = loadFixture('FX-01').batches![0]!.delivery.agent;
const ORIGIN = 'https://site-one.example';
const batch = (t: number, events: unknown[]): FxBatch => ({ delivery: { sent_at: t, received_at: t, agent: AGENT, key: 'S1', origin: ORIGIN }, events });

describe('data-quality (stage M2)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  const dq = async (siteId: string, qs: string) => {
    const r = await owner.get(`/api/v1/sites/${siteId}/data-quality?${qs}`);
    expect(r.status).toBe(200);
    valid(r.json());
    return r.json();
  };

  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { stage: 'M2' });
    owner = await setupOwner(srv, db);
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  it('FX-06: coverage 1/2, seq_gap 1/5, orphan 1 (/ghost), nothing else', async () => {
    const fx = loadFixture('FX-06');
    const s = await siteFor(owner, fx.sites![0]!);
    for (const b of fx.batches!) expect((await deliver(srv, b, { S1: s })).status).toBe(202);
    srv.setNow(fx.now!);
    const b = await dq(s.siteId, 'from=2026-11-20&to=2026-11-20');
    expect(b.data).toMatchObject(fx.expected.data_quality);
    expect(b.data).toMatchObject({
      rejected: ZERO_REJECTED, bot_events: 0, internal_events: 0, suspicious_events: 0, masked_path_events: 0, prop_unregistered: 0, prop_invalid: 0,
      memory_id: { num: 0, den: 1, den_type: 'visitor' }, clock_adjusted: { num: 0, den: 5, den_type: 'event' },
    });
    expect(b.meta).toMatchObject({ stage: 'M2', filters: { path_group: null, source: null, device: null } });
  });

  it('FX-08: bot 3 (ua, ua, ua_missing), internal 1 — equal to meta.exclusions; default pageviews 1', async () => {
    const fx = loadFixture('FX-08');
    const s = await siteFor(owner, fx.sites![0]!);
    expect((await owner.put(`/api/v1/sites/${s.siteId}/internal-ranges`, { cidrs: fx.sites![0]!.internal_ranges })).status).toBe(200);
    for (const b of fx.batches!) expect((await deliver(srv, b, { S1: s })).status).toBe(202);
    srv.setNow(fx.now!);
    const b = await dq(s.siteId, 'from=2026-11-20&to=2026-11-20');
    expect(b.data).toMatchObject(fx.expected.data_quality);
    expect(b.meta.exclusions).toEqual({ bot_events: b.data.bot_events, internal_events: b.data.internal_events });
    const o = (await owner.get(`/api/v1/sites/${s.siteId}/overview?from=2026-11-20&to=2026-11-20`)).json();
    expect(o.data.event_basis).toEqual(fx.expected['overview default'].event_basis);
  });

  it('FX-07 (e)(i2)(j)(n): unknown_field 1, masked 1, clock_adjusted 1/3 (batch 15 is a bot: non-SDK UA), prop_unregistered 3, prop_invalid 0', async () => {
    const fx = loadFixture('FX-07');
    const s = await siteFor(owner, fx.sites![0]!);
    expect((await owner.post(`/api/v1/sites/${s.siteId}/custom-prop-keys`, { key: 'plan', type: 'slug' })).status).toBe(201);
    for (const i of [4, 11, 14, 15]) expect((await deliver(srv, fx.batches![i]!, { S1: s })).status).toBe(202);
    srv.setNow(fx.now!);
    const b = await dq(s.siteId, 'from=2026-11-20&to=2026-11-20');
    expect(b.data.rejected).toEqual({ ...ZERO_REJECTED, unknown_field: 1 });
    expect(b.data).toMatchObject({
      masked_path_events: fx.expected['i2 raw PII path from a non-SDK caller'].data_quality.masked_path_events,
      ...fx.expected['n custom attrs sanitization'].data_quality,
      // E without bot/internal: 0405, 0491 (clock_adjusted), 0494. 0499 (batch 15) is stored but is_bot.
      clock_adjusted: { num: 1, den: 3, den_type: 'event', low_sample: true, rate: 1 / 3 },
      bot_events: 1,
    });
    const other = await dq(s.siteId, 'from=2026-11-19&to=2026-11-19');
    expect(other.data).toMatchObject({ rejected: ZERO_REJECTED, masked_path_events: 0, prop_unregistered: 0, clock_adjusted: { num: 0, den: 0, rate: null } });
  });

  it('late engagement 46 min after the pageview opens an orphan segment: orphan 1 on the next local day only', async () => {
    const s = await siteFor(owner, { alias: 'Late', tz: 'America/Los_Angeles', origins: [ORIGIN] });
    const [anon, sess, page] = [randomUUID(), randomUUID(), randomUUID()];
    const t0 = Date.parse('2026-11-21T07:59:00Z');
    const t1 = t0 + 46 * 60_000;
    const base = { anon, idp: 'persistent', sess, page, path: '/late' };
    expect((await deliver(srv, batch(t0, [{ ...base, id: randomUUID(), type: 'pageview', ts: t0, seq: 1, props: { q: {}, ref: null, nav: 'initial', vw: 'lg' } }]), { S1: s })).status).toBe(202);
    expect((await deliver(srv, batch(t1, [{ ...base, id: randomUUID(), type: 'engagement', ts: t1, seq: 2, props: { active_ms: 15_000, visible_ms: 20_000, scroll_pct: 40, final: true, sections: [] } }]), { S1: s })).status).toBe(202);
    srv.setNow('2026-11-25T00:00:00Z');
    expect((await dq(s.siteId, 'from=2026-11-20&to=2026-11-20')).data.orphan_events).toBe(0);
    expect((await dq(s.siteId, 'from=2026-11-21&to=2026-11-21')).data.orphan_events).toBe(1);
  });

  it('the default (M1) app has no data-quality route → JSON 404', async () => {
    const m1db = await createTestDb();
    const m1 = await startTestServer(m1db, { stage: 'M1' });
    try {
      const o = await setupOwner(m1, m1db);
      const site = (await createSite(o, { name: 'M1', timezone: 'UTC' })).site.site_id;
      expect((await o.get(`/api/v1/sites/${site}/data-quality?from=2026-11-20&to=2026-11-20`)).status).toBe(404);
    } finally {
      await m1.close();
      await m1db.drop();
    }
  });
});
