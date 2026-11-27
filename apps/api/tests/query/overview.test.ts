// M1-05 overview: I-Q1-01..10 on real HTTP + PostgreSQL. FX-01 (M1 part), FX-02 (midnight, lookback, den=0,
// provisional, DST hourly, UTC/Seoul), FB-2 24 h anchor invariance, M1 null/unavailable rules, auth, M2 404.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { Client, addMember, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { deliver, loadFixture, type FxSite, type SeededSite } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const M1_UNAVAILABLE = ['session_basis.engaged', 'session_basis.session_active_ms_median', 'session_basis.memory_id', 'compare', 'meta.coverage'];

function contractValid(body: unknown) {
  const v = validator('query-api', 'OverviewResponse');
  if (!v(body)) throw new Error(`OverviewResponse invalid: ${JSON.stringify(v.errors)}`);
}

async function siteFor(owner: Client, s: FxSite): Promise<SeededSite> {
  const r = await createSite(owner, { name: s.alias, timezone: s.tz, origins: s.origins ?? [] });
  return { siteId: r.site.site_id, key: r.key.public_key, keyId: r.key.key_id, tz: s.tz, origins: s.origins ?? [] };
}

describe('overview (M1)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  const ov = async (c: Client, siteId: string, qs: string) => {
    const r = await c.get(`/api/v1/sites/${siteId}/overview?${qs}`);
    return r;
  };

  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { stage: 'M1' });
    owner = await setupOwner(srv, db);
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  describe('FX-01 M1 part (I-Q1-01, I-Q1-07)', () => {
    const fx = loadFixture('FX-01');
    let s1: SeededSite;
    let withEng: SeededSite;
    beforeAll(async () => {
      s1 = await siteFor(owner, fx.sites![0]!);
      withEng = await siteFor(owner, { ...fx.sites![0]!, alias: 'S1e' });
      for (const [i, b] of fx.batches!.entries()) {
        if (![1, 4, 6, 9].includes(i)) expect((await deliver(srv, b, { S1: s1 })).status).toBe(202);
        expect((await deliver(srv, b, { S1: withEng })).status).toBe(202);
      }
      srv.setNow(fx.now!);
    });

    it('matches expected.m1 and is a contract-valid M1 response', async () => {
      const r = await ov(owner, s1.siteId, 'from=2026-11-20&to=2026-11-20');
      expect(r.status).toBe(200);
      const body = r.json();
      contractValid(body);
      const exp = fx.expected.m1['overview 2026-11-20..2026-11-20'];
      expect(body.data.session_basis).toMatchObject(exp.session_basis);
      expect(body.data.event_basis).toEqual(exp.event_basis);
      expect(body.meta.exclusions.bot_events).toBe(exp['meta.exclusions.bot_events']);
    });
    it('M1 meta: stage, unavailable, nulls, tzdata from the DB, not provisional', async () => {
      const b = (await ov(owner, s1.siteId, 'from=2026-11-20&to=2026-11-20')).json();
      expect(b.meta).toMatchObject({
        site_id: s1.siteId, from: '2026-11-20', to: '2026-11-20', tz: 'America/Los_Angeles', tzdata: '2026f', contract: 2, metrics_version: 2,
        stage: 'M1', provisional: false, unavailable: M1_UNAVAILABLE, exclusions: { bot_events: 1, internal_events: 0 },
        coverage: { engagement_coverage: null, seq_gap: null }, compare: null, filters: { path_group: null, source: null, device: null },
        generated_at: '2026-11-25T00:00:00.000Z',
      });
      expect(b.data.session_basis).toMatchObject({ engaged: null, session_active_ms_median: null, memory_id: null });
      expect(b.data.compare).toBeNull();
      expect(b.data.series_hourly).toBeNull();
      expect(b.data.series).toEqual([{ date: '2026-11-20', sessions: 3, visitors: 2, pageviews: 4 }]);
    });
    it('engagement events do not change M1 numbers (span stays 30000, not 130000)', async () => {
      const a = (await ov(owner, s1.siteId, 'from=2026-11-20&to=2026-11-20')).json();
      const b = (await ov(owner, withEng.siteId, 'from=2026-11-20&to=2026-11-20')).json();
      expect(b.data.session_basis).toEqual({ ...a.data.session_basis });
      expect(b.data.session_basis.session_span_ms_median).toBe(30_000);
    });
    it('s1 alone WITH its engagement (batches 0-4): span median 90000 — 130000 means engagement leaked', async () => {
      // The 3-session median (0, 30000, 90000|130000) cannot see the leak; a single-session site can.
      const only = await siteFor(owner, { ...fx.sites![0]!, alias: 'S1only' });
      for (const b of fx.batches!.slice(0, 5)) expect((await deliver(srv, b, { S1: only })).status).toBe(202);
      srv.setNow(fx.now!);
      const r = await ov(owner, only.siteId, 'from=2026-11-20&to=2026-11-20');
      contractValid(r.json());
      expect(r.json().data.session_basis).toMatchObject({ sessions: 1, session_span_ms_median: 90_000 });
    });
  });

  describe('FX-02 time zones, midnight, lookback, den=0, provisional, DST (I-Q1-02..06)', () => {
    const fx = loadFixture('FX-02');
    const sites: Record<string, SeededSite> = {};
    beforeAll(async () => {
      for (const s of fx.sites!) sites[s.alias] = await siteFor(owner, s);
      for (const b of fx.batches!) expect((await deliver(srv, b, sites)).status).toBe(202);
      srv.setNow(fx.now!);
    });
    const get = async (alias: string, qs: string) => {
      const r = await ov(owner, sites[alias]!.siteId, qs);
      expect(r.status).toBe(200);
      contractValid(r.json());
      return r.json();
    };

    it('S2 11-20: the session started before midnight counts here', async () => {
      const b = await get('S2', 'from=2026-11-20&to=2026-11-20');
      expect(b.data.session_basis).toMatchObject({ sessions: 1, visitors: 1 });
      expect(b.data.event_basis.pageviews).toBe(1);
      expect(b.meta.provisional).toBe(false);
    });
    it('S2 11-21 alone: lookback keeps s4 out (sessions 0), pageviews 1, den 0 → rate null', async () => {
      const b = await get('S2', 'from=2026-11-21&to=2026-11-21');
      expect(b.data.session_basis).toMatchObject({ sessions: 0, visitors: 0, bounce: { num: 0, den: 0, den_type: 'session', low_sample: true, rate: null } });
      expect(b.data.session_basis.session_span_ms_median).toBeNull();
      expect(b.data.event_basis.pageviews).toBe(1);
    });
    it('S2 11-20..11-21: sessions 1, pageviews 2; daily series by session start date vs event date', async () => {
      const b = await get('S2', 'from=2026-11-20&to=2026-11-21');
      expect(b.data.session_basis).toMatchObject({ sessions: 1, visitors: 1 });
      expect(b.data.event_basis.pageviews).toBe(2);
      expect(b.data.series).toEqual([
        { date: '2026-11-20', sessions: 1, visitors: 1, pageviews: 1 },
        { date: '2026-11-21', sessions: 0, visitors: 0, pageviews: 1 },
      ]);
    });
    it('UTC and Asia/Seoul sites put the same instants on 11-21', async () => {
      expect((await get('S3', 'from=2026-11-21&to=2026-11-21')).data).toMatchObject({ session_basis: { sessions: 1 }, event_basis: { pageviews: 2 } });
      expect((await get('S4', 'from=2026-11-21&to=2026-11-21')).data).toMatchObject({ session_basis: { sessions: 1 }, event_basis: { pageviews: 2 } });
    });
    it('DST day 2026-11-01 (LA) hourly: 25 buckets, pageviews in "01:00 -07:00" and "01:00 -08:00"', async () => {
      const b = await get('S2', 'from=2026-11-01&to=2026-11-01&interval=hour');
      const h = b.data.series_hourly as { label: string; pageviews: number; start: string }[];
      expect(h).toHaveLength(25);
      expect(h.filter((x) => x.pageviews > 0).map((x) => x.label)).toEqual(['01:00 -07:00', '01:00 -08:00']);
      expect(h[0]).toMatchObject({ label: '00:00 -07:00', start: '2026-11-01T07:00:00.000Z' });
      expect(b.data.event_basis.pageviews).toBe(2);
    });
    it('provisional while now < end of the last day + 24 h', async () => {
      srv.setNow('2026-11-23T07:59:59Z');
      try {
        expect((await get('S2', 'from=2026-11-21&to=2026-11-21')).meta.provisional).toBe(true);
      } finally {
        srv.setNow(fx.now!);
      }
      srv.setNow('2026-11-23T08:00:00Z');
      try {
        expect((await get('S2', 'from=2026-11-21&to=2026-11-21')).meta.provisional).toBe(false);
      } finally {
        srv.setNow(fx.now!);
      }
    });
  });

  describe('FB-2 / I-Q1-09: MAX_SESSION anchored at the real segment start, independent of the query window', () => {
    let site: SeededSite;
    const T0 = Date.parse('2026-11-16T00:00:00Z');
    beforeAll(async () => {
      site = await siteFor(owner, { alias: 'Long', tz: 'UTC', origins: ['https://site-one.example'] });
      const sess = randomUUID();
      const anon = randomUUID();
      // one pageview every 10 min for 78 h (469 events); true segment starts: 11-16 00:00, 11-17 00:10, 11-18 00:20, 11-19 00:30
      const values: string[] = [];
      const params: unknown[] = [site.siteId, sess, anon];
      for (let i = 0; i < 469; i++) {
        params.push(new Date(T0 + i * 600_000).toISOString());
        const p = params.length;
        values.push(`($1, gen_random_uuid(), 'pageview', $${p}, $${p}, $3, 'persistent', $2, gen_random_uuid(), 1, '/', '{}'::jsonb, false, false, '{}', '0.1.0', 1, '{}')`);
      }
      await db.admin(
        `insert into trackmaru.events(site_id, event_id, type, occurred_at, received_at, anon_id, id_persistence, session_id, page_id, seq, path,
           query, is_bot, is_internal, flags, sdk_version, contract_version, props) values ${values.join(',')}`,
        params,
      );
    });
    const sessions = async (qs: string) => (await ov(owner, site.siteId, qs)).json().data.session_basis.sessions;

    it('each day counts exactly the segment that really starts on it', async () => {
      expect(await sessions('from=2026-11-16&to=2026-11-16')).toBe(1);
      expect(await sessions('from=2026-11-17&to=2026-11-17')).toBe(1);
      expect(await sessions('from=2026-11-18&to=2026-11-18')).toBe(1);
      expect(await sessions('from=2026-11-19&to=2026-11-19')).toBe(1); // window-first-row anchoring would give 0
      expect(await sessions('from=2026-11-16&to=2026-11-19')).toBe(4);
      expect(await sessions('from=2026-11-20&to=2026-11-20')).toBe(0);
    });
  });

  describe('QCORE-02: one sess with two anon ids, accepted by collect (MET-02 distinct anon over S)', () => {
    it('visitors 2 in session_basis, daily series and hourly series', async () => {
      const site = await siteFor(owner, { alias: 'Mixed', tz: 'UTC', origins: ['https://site-one.example'] });
      const sess = randomUUID();
      const t0 = Date.parse('2026-11-18T10:00:00Z');
      const pv = (anon: string, idp: string, t: number) => ({
        id: randomUUID(), type: 'pageview', ts: t, anon, idp, sess, page: randomUUID(), seq: 1, path: '/',
        props: { q: {}, ref: null, nav: 'initial', vw: 'lg' },
      });
      const agent = loadFixture('FX-01').batches![0]!.delivery.agent;
      const batch = (e: unknown, t: number) => ({ delivery: { sent_at: t, received_at: t, agent, key: 'S1', origin: 'https://site-one.example' }, events: [e] });
      expect((await deliver(srv, batch(pv(randomUUID(), 'persistent', t0), t0), { S1: site })).status).toBe(202);
      expect((await deliver(srv, batch(pv(randomUUID(), 'memory', t0 + 60_000), t0 + 60_000), { S1: site })).status).toBe(202);
      srv.setNow('2026-11-25T00:00:00Z');
      const b = (await ov(owner, site.siteId, 'from=2026-11-18&to=2026-11-18&interval=hour')).json();
      contractValid(b);
      expect(b.data.session_basis).toMatchObject({ sessions: 1, visitors: 2 });
      expect(b.data.series).toEqual([{ date: '2026-11-18', sessions: 1, visitors: 2, pageviews: 2 }]);
      expect(b.data.series_hourly[10]).toMatchObject({ sessions: 1, visitors: 2, pageviews: 2 });
    });
  });

  describe('validation, auth, tenant isolation, M2 routes (I-Q1-08, I-Q1-10)', () => {
    it('bad parameters → 400 validation_failed', async () => {
      const s = (await createSite(owner, { name: 'V', timezone: 'UTC' })).site.site_id;
      for (const qs of ['from=2026-11-20', 'from=2026-11-21&to=2026-11-20', 'from=2025-01-01&to=2026-11-20', 'from=2026-11-01&to=2026-11-09&interval=hour', 'from=2026-11-20&to=2026-11-20&nope=1', 'from=2026-11-20&to=2026-11-20&path_group=x']) {
        const r = await ov(owner, s, qs);
        expect(r.status, qs).toBe(400);
        expect(r.json().error).toBe('validation_failed');
      }
    });
    it('no session → 401; viewer → 200; non-member → 404', async () => {
      const s = (await createSite(owner, { name: 'A', timezone: 'UTC' })).site.site_id;
      expect((await new Client(srv).get(`/api/v1/sites/${s}/overview?from=2026-11-20&to=2026-11-20`)).status).toBe(401);
      const viewer = await addMember(owner, s, 'viewer_q', 'viewer');
      expect((await ov(viewer, s, 'from=2026-11-20&to=2026-11-20')).status).toBe(200);
      const other = (await createSite(owner, { name: 'B', timezone: 'UTC' })).site.site_id;
      const r = await ov(viewer, other, 'from=2026-11-20&to=2026-11-20');
      expect(r.status).toBe(404);
      expect(r.json()).toEqual({ error: 'not_found' });
    });
    it('FX-07(g): the same UUIDs on two sites — each overview counts only its own site', async () => {
      const fx = loadFixture('FX-07');
      const a = await siteFor(owner, { alias: 'S1', tz: 'America/Los_Angeles', origins: ['https://site-one.example'] });
      const b = await siteFor(owner, { alias: 'S2', tz: 'America/Los_Angeles', origins: ['https://site-two.example'] });
      await deliver(srv, fx.batches![7]!, { S1: a, S2: b });
      await deliver(srv, fx.batches![8]!, { S1: a, S2: b });
      srv.setNow(fx.now!);
      for (const s of [a, b]) {
        const r = (await ov(owner, s.siteId, 'from=2026-11-20&to=2026-11-20')).json();
        expect(r.data.event_basis.pageviews).toBe(1);
      }
    });
    it('M2 endpoints are not routed in M1 → JSON 404 even for a member', async () => {
      const s = (await createSite(owner, { name: 'M2', timezone: 'UTC' })).site.site_id;
      for (const ep of ['pages', 'sources', 'devices', 'goal-metrics', 'data-quality', 'annotations', 'pages/%2Fprojects/sections']) {
        const r = await owner.get(`/api/v1/sites/${s}/${ep}?from=2026-11-20&to=2026-11-20`);
        expect([400, 404], ep).toContain(r.status);
        expect(r.json().error).toMatch(/not_found|bad_request/);
      }
    });
  });
});
