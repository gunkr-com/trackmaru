// M2-04 overview M2 fields on an app with stage 'M2' (ADR-015 Q10): engaged, session_active_ms_median, memory_id,
// meta.coverage (MET-06, 09, 10, 11). FX-01 full, FX-06, late snapshot after `to`, and the M1 app staying M1.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { Client, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { deliver, loadFixture, type FxBatch, type FxSite, type SeededSite } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

function contractValid(body: unknown) {
  const v = validator('query-api', 'OverviewResponse');
  if (!v(body)) throw new Error(`OverviewResponse invalid: ${JSON.stringify(v.errors)}`);
}

async function siteFor(owner: Client, s: FxSite): Promise<SeededSite> {
  const r = await createSite(owner, { name: s.alias, timezone: s.tz, origins: s.origins ?? [] });
  return { siteId: r.site.site_id, key: r.key.public_key, keyId: r.key.key_id, tz: s.tz, origins: s.origins ?? [] };
}

const AGENT = loadFixture('FX-01').batches![0]!.delivery.agent;
const ORIGIN = 'https://site-one.example';
const batch = (t: number, events: unknown[]): FxBatch => ({ delivery: { sent_at: t, received_at: t, agent: AGENT, key: 'S1', origin: ORIGIN }, events });

describe('overview M2 fields (stage M2 app)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  const get = async (siteId: string, qs: string) => {
    const r = await owner.get(`/api/v1/sites/${siteId}/overview?${qs}`);
    expect(r.status).toBe(200);
    contractValid(r.json());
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

  describe('FX-01 full (I-Q2-04)', () => {
    const fx = loadFixture('FX-01');
    let s1: SeededSite;
    beforeAll(async () => {
      s1 = await siteFor(owner, fx.sites![0]!);
      for (const b of fx.batches!) expect((await deliver(srv, b, { S1: s1 })).status).toBe(202);
      srv.setNow(fx.now!);
    });

    it('session_basis = expected.m2 (engaged 2/3, active median 12000, span 30000) and memory_id 0/2', async () => {
      const b = await get(s1.siteId, 'from=2026-11-20&to=2026-11-20');
      const exp = fx.expected.m2['overview 2026-11-20..2026-11-20'];
      expect(b.data.session_basis).toMatchObject(exp.session_basis);
      expect(b.data.session_basis.memory_id).toEqual({ num: 0, den: 2, den_type: 'visitor', low_sample: true, rate: 0 });
      expect(b.data.event_basis).toEqual(exp.event_basis);
      expect(b.meta.exclusions.bot_events).toBe(fx.expected.m2['meta.exclusions.bot_events']);
    });
    it('meta: stage M2, coverage engagement 4/4 and seq_gap 0/10 over P', async () => {
      const b = await get(s1.siteId, 'from=2026-11-20&to=2026-11-20');
      expect(b.meta.stage).toBe('M2');
      expect(b.meta.coverage).toEqual({
        engagement_coverage: { num: 4, den: 4, den_type: 'page_instance', low_sample: true, rate: 1 },
        seq_gap: { num: 0, den: 10, den_type: 'seq_slot', low_sample: true, rate: 0 },
      });
      expect(b.meta.unavailable).not.toContain('meta.coverage');
      expect(b.meta.unavailable).not.toContain('session_basis.engaged');
    });
  });

  describe('FX-06 (I-Q2-01, I-Q2-03): highest seq only, duplicate once, ghost excluded', () => {
    const fx = loadFixture('FX-06');
    let s: SeededSite;
    beforeAll(async () => {
      s = await siteFor(owner, fx.sites![0]!);
      for (const b of fx.batches!) expect((await deliver(srv, b, { S1: s })).status).toBe(202);
      srv.setNow(fx.now!);
    });
    it('sessions 1, engaged 1/1, active median 9000 (not 5000/14000/15000), span 60000, coverage 1/2, seq_gap 1/5', async () => {
      const b = await get(s.siteId, 'from=2026-11-20&to=2026-11-20');
      expect(b.data.session_basis).toMatchObject({
        sessions: 1, session_active_ms_median: 9_000, session_span_ms_median: 60_000,
        engaged: { num: 1, den: 1 },
      });
      expect(b.meta.coverage).toEqual({
        engagement_coverage: fx.expected.data_quality.engagement_coverage,
        seq_gap: fx.expected.data_quality.seq_gap,
      });
    });
  });

  describe('late snapshot: pageview 23:59 local, engagement 46 min later on the next local day', () => {
    let s: SeededSite;
    beforeAll(async () => {
      s = await siteFor(owner, { alias: 'Late', tz: 'America/Los_Angeles', origins: [ORIGIN] });
      const [anon, sess, page] = [randomUUID(), randomUUID(), randomUUID()];
      const t0 = Date.parse('2026-11-21T07:59:00Z'); // 2026-11-20 23:59 PST
      const t1 = t0 + 46 * 60_000; // 2026-11-21 00:45 PST, gap > SESSION_SPLIT → its own (orphan) segment
      const base = { anon, idp: 'persistent', sess, page, path: '/late' };
      expect((await deliver(srv, batch(t0, [{ ...base, id: randomUUID(), type: 'pageview', ts: t0, seq: 1, props: { q: {}, ref: null, nav: 'initial', vw: 'lg' } }]), { S1: s })).status).toBe(202);
      expect((await deliver(srv, batch(t1, [{ ...base, id: randomUUID(), type: 'engagement', ts: t1, seq: 2, props: { active_ms: 15_000, visible_ms: 20_000, scroll_pct: 40, final: true, sections: [] } }]), { S1: s })).status).toBe(202);
      srv.setNow('2026-11-25T00:00:00Z');
    });
    it('11-20 owns the instance: active 15000 engages the single-pageview session, coverage 1/1, seq_gap 0/2', async () => {
      const b = await get(s.siteId, 'from=2026-11-20&to=2026-11-20');
      expect(b.data.session_basis).toMatchObject({ sessions: 1, engaged: { num: 1, den: 1 }, session_active_ms_median: 15_000, bounce: { num: 1, den: 1 } });
      expect(b.meta.coverage.engagement_coverage).toMatchObject({ num: 1, den: 1 });
      expect(b.meta.coverage.seq_gap).toMatchObject({ num: 0, den: 2 });
    });
    it('11-21 has no page instance (P is by pageview time): coverage 0/0 → null, no session', async () => {
      const b = await get(s.siteId, 'from=2026-11-21&to=2026-11-21');
      expect(b.data.session_basis).toMatchObject({ sessions: 0, session_active_ms_median: null });
      expect(b.meta.coverage.engagement_coverage).toMatchObject({ num: 0, den: 0, rate: null });
      expect(b.meta.coverage.seq_gap).toMatchObject({ num: 0, den: 0, rate: null });
    });
  });

  describe('compare=previous (I-CFG-05): same length directly before, same cohort rules, dates from the DB', () => {
    const fx = loadFixture('FX-02');
    const sites: Record<string, SeededSite> = {};
    beforeAll(async () => {
      for (const s of fx.sites!) sites[s.alias] = await siteFor(owner, { ...s, alias: `${s.alias}c` });
      for (const b of fx.batches!) expect((await deliver(srv, b, sites)).status).toBe(202);
      srv.setNow(fx.now!);
    });
    it('S2 11-21 vs previous 11-20: the compare period has s4 (lookback applies there too) and pageviews 1', async () => {
      const b = await get(sites.S2!.siteId, 'from=2026-11-21&to=2026-11-21&compare=previous');
      expect(b.meta.compare).toEqual({ from: '2026-11-20', to: '2026-11-20' });
      expect(b.meta.unavailable).toEqual([]);
      expect(b.data.session_basis.sessions).toBe(0);
      expect(b.data.compare).toMatchObject({ from: '2026-11-20', to: '2026-11-20', session_basis: { sessions: 1, visitors: 1 }, event_basis: { pageviews: 1 } });
    });
    it('a 2-day range compares with the 2 days before; DST day 11-01 compares with 10-31 (day count, not hours)', async () => {
      expect((await get(sites.S2!.siteId, 'from=2026-11-21&to=2026-11-22&compare=previous')).meta.compare).toEqual({ from: '2026-11-19', to: '2026-11-20' });
      const d = await get(sites.S2!.siteId, 'from=2026-11-01&to=2026-11-01&compare=previous');
      expect(d.data.compare).toMatchObject({ from: '2026-10-31', to: '2026-10-31', event_basis: { pageviews: 0 }, session_basis: { sessions: 0, bounce: { den: 0, rate: null }, memory_id: { den: 0, rate: null } } });
    });
    it('without compare: meta and data compare are null', async () => {
      const b = await get(sites.S2!.siteId, 'from=2026-11-21&to=2026-11-21');
      expect(b.meta.compare).toBeNull();
      expect(b.data.compare).toBeNull();
    });
  });

  describe('the default (M1) app is unchanged', () => {
    it('stage M1, M2 fields null and listed in unavailable', async () => {
      const m1db = await createTestDb();
      const m1 = await startTestServer(m1db, { stage: 'M1' });
      try {
        const o = await setupOwner(m1, m1db);
        const site = (await createSite(o, { name: 'M1', timezone: 'UTC' })).site.site_id;
        const b = (await o.get(`/api/v1/sites/${site}/overview?from=2026-11-20&to=2026-11-20`)).json();
        contractValid(b);
        expect(b.meta.stage).toBe('M1');
        expect(b.meta.coverage).toEqual({ engagement_coverage: null, seq_gap: null });
        expect(b.data.session_basis).toMatchObject({ engaged: null, session_active_ms_median: null, memory_id: null });
      } finally {
        await m1.close();
        await m1db.drop();
      }
    });
  });
});
