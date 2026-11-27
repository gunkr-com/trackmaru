// M2-05 query side: path rules applied retroactively (I-CFG-02) and the path_group / source / device filters
// (ADR-015 Q1, N1) on a stage 'M2' app. Stored events are never rewritten.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { Client, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { deliver, loadFixture, type FxBatch, type FxSite, type SeededSite } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const valid = (def: string, body: unknown) => {
  const v = validator('query-api', def);
  if (!v(body)) throw new Error(`${def} invalid: ${JSON.stringify(v.errors)}`);
};
async function siteFor(owner: Client, s: FxSite): Promise<SeededSite> {
  const r = await createSite(owner, { name: s.alias, timezone: s.tz, origins: s.origins ?? [] });
  return { siteId: r.site.site_id, key: r.key.public_key, keyId: r.key.key_id, tz: s.tz, origins: s.origins ?? [] };
}
const AGENT = loadFixture('FX-01').batches![0]!.delivery.agent;
const ORIGIN = 'https://site-one.example';
const batch = (t: number, events: unknown[]): FxBatch => ({ delivery: { sent_at: t, received_at: t, agent: AGENT, key: 'S1', origin: ORIGIN }, events });
const Q = 'from=2026-11-20&to=2026-11-20';

describe('path rules and filters (stage M2)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  const get = async (siteId: string, ep: string, qs: string, def: string) => {
    const r = await owner.get(`/api/v1/sites/${siteId}/${ep}?${qs}`);
    expect(r.status, `${ep}?${qs}`).toBe(200);
    valid(def, r.json());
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

  describe('FX-01 with a group rule', () => {
    const fx = loadFixture('FX-01');
    let s1: SeededSite;
    beforeAll(async () => {
      s1 = await siteFor(owner, fx.sites![0]!);
      for (const b of fx.batches!) expect((await deliver(srv, b, { S1: s1 })).status).toBe(202);
      srv.setNow(fx.now!);
    });

    it('I-CFG-02: the group appears on existing rows once the rule is saved (retroactive)', async () => {
      const before = await get(s1.siteId, 'pages', Q, 'PagesResponse');
      expect(before.data.rows.find((r: { path: string }) => r.path === '/projects').group).toBeNull();
      expect((await owner.put(`/api/v1/sites/${s1.siteId}/path-rules`, { rules: [{ kind: 'group', name: 'projects', pattern: '/projects*' }] })).status).toBe(200);
      srv.setNow(fx.now!);
      const after = await get(s1.siteId, 'pages', Q, 'PagesResponse');
      expect(after.data.rows.map((r: { path: string; group: string | null }) => [r.path, r.group])).toEqual([['/', null], ['/projects', 'projects']]);
    });
    it('path_group=projects: S = s1 only (sessions 1, pageviews 1 from E), pages keep S-only rows, meta.filters echoed', async () => {
      const o = await get(s1.siteId, 'overview', `${Q}&path_group=projects`, 'OverviewResponse');
      expect(o.data.session_basis).toMatchObject({ sessions: 1, visitors: 1, engaged: { num: 1, den: 1 } });
      expect(o.data.event_basis).toEqual({ pageviews: 1 });
      expect(o.meta.filters).toEqual({ path_group: 'projects', source: null, device: null });
      expect(o.meta.coverage).toMatchObject({ engagement_coverage: { num: 1, den: 1 }, seq_gap: { num: 0, den: 3 } });
      const p = await get(s1.siteId, 'pages', `${Q}&path_group=projects`, 'PagesResponse');
      expect(p.data.rows).toEqual([
        expect.objectContaining({ path: '/projects', group: 'projects', pageviews: 1, exits: 1, exit_rate: expect.objectContaining({ num: 1, den: 1 }) }),
        expect.objectContaining({ path: '/', group: null, pageviews: 0, entries: 1, exits: 0 }),
      ]);
    });
    it('source=search.example → s2 only; source= (direct) → s1 + s3; device=desktop all; device=mobile none (den 0 → null)', async () => {
      const s = await get(s1.siteId, 'overview', `${Q}&source=search.example`, 'OverviewResponse');
      expect(s.data.session_basis).toMatchObject({ sessions: 1, visitors: 1 });
      expect(s.data.event_basis.pageviews).toBe(1);
      const direct = await get(s1.siteId, 'overview', `${Q}&source=`, 'OverviewResponse');
      expect(direct.data.session_basis).toMatchObject({ sessions: 2, visitors: 1 });
      expect(direct.data.event_basis.pageviews).toBe(3);
      expect(direct.meta.filters.source).toBe('');
      expect((await get(s1.siteId, 'overview', `${Q}&device=desktop`, 'OverviewResponse')).data.session_basis.sessions).toBe(3);
      const mob = await get(s1.siteId, 'overview', `${Q}&device=mobile`, 'OverviewResponse');
      expect(mob.data.session_basis).toMatchObject({ sessions: 0, bounce: { num: 0, den: 0, rate: null } });
      expect(mob.data.event_basis.pageviews).toBe(0);
      expect(mob.meta.exclusions.bot_events).toBe(1); // exclusions ignore filters
      const src = await get(s1.siteId, 'sources', `${Q}&source=search.example`, 'SourcesResponse');
      expect(src.data.referrers).toEqual([{ host: 'search.example', sessions: 1, visitors: 1 }]);
    });
    it('unknown path_group → 200 with empty results (not 400)', async () => {
      const o = await get(s1.siteId, 'overview', `${Q}&path_group=nope`, 'OverviewResponse');
      expect(o.data.session_basis.sessions).toBe(0);
      expect((await get(s1.siteId, 'pages', `${Q}&path_group=nope`, 'PagesResponse')).data).toEqual({ rows: [], total_rows: 0 });
    });
    it('goal-metrics, transitions and sections honour the filter', async () => {
      const g = await owner.post(`/api/v1/sites/${s1.siteId}/goals`, { name: 'Social', kind: 'channel_move', rule: { type: 'click', kind: 'outbound', host: 'social.example' } });
      expect(g.status).toBe(201);
      srv.setNow(fx.now!);
      const all = await get(s1.siteId, 'goal-metrics', Q, 'GoalMetricsResponse');
      expect(all.data.goals[0]).toMatchObject({ events: 1, sessions: { num: 1, den: 3 } });
      const proj = await get(s1.siteId, 'goal-metrics', `${Q}&path_group=projects`, 'GoalMetricsResponse');
      expect(proj.data.goals[0]).toMatchObject({ events: 0, sessions: { num: 0, den: 1 } });
      const t = await get(s1.siteId, 'pages/%2F/transitions', `${Q}&source=search.example`, 'TransitionsResponse');
      expect(t.data).toEqual({ path: '/', entries: 1, exits: 1, previous: [], next: [] });
      const sec = await get(s1.siteId, 'pages/%2F/sections', `${Q}&source=search.example`, 'SectionsResponse');
      expect(sec.data.sections.find((x: { id: string }) => x.id === 'hero')).toMatchObject({ inventory: 1 });
    });
    it('data-quality accepts filters but does not apply them (meta.filters null)', async () => {
      const d = await get(s1.siteId, 'data-quality', `${Q}&device=mobile`, 'DataQualityResponse');
      expect(d.meta.filters).toEqual({ path_group: null, source: null, device: null });
      expect(d.data.bot_events).toBe(1);
      expect(d.data.engagement_coverage).toMatchObject({ num: 4, den: 4 });
    });
  });

  describe('T2: source AND device AND path_group with compare=previous (both periods filtered the same way)', () => {
    // UTC site, group "blog" = /blog*. Current day 11-20, previous day 11-19. One anon per session.
    //   prev p1 /blog/a          search  desktop  → in        p2 / → /blog/b  search desktop → in
    //   prev p3 /blog/c          search  mobile   → out (device)   p4 /blog/d direct desktop → out (source)
    //   curr c1 /blog/x + click  search  desktop  → in        c2 /  search desktop (no blog pv) → out (path_group)
    //   curr c3 /blog/y          other   desktop  → out (source)   c5 /blog/z search mobile → out (device)
    const MOBILE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
    let s: SeededSite;
    beforeAll(async () => {
      s = await siteFor(owner, { alias: 'T2', tz: 'UTC', origins: [ORIGIN] });
      expect((await owner.put(`/api/v1/sites/${s.siteId}/path-rules`, { rules: [{ kind: 'group', name: 'blog', pattern: '/blog*' }] })).status).toBe(200);
      const day = (d: string, h: number) => Date.parse(`2026-11-${d}T${String(h).padStart(2, '0')}:00:00Z`);
      const sessions: [number, string[], string | null, boolean, boolean][] = [
        [day('19', 9), ['/blog/a'], 'search.example', false, false],
        [day('19', 10), ['/', '/blog/b'], 'search.example', false, false],
        [day('19', 11), ['/blog/c'], 'search.example', true, false],
        [day('19', 12), ['/blog/d'], null, false, false],
        [day('20', 9), ['/blog/x'], 'search.example', false, true],
        [day('20', 10), ['/'], 'search.example', false, false],
        [day('20', 11), ['/blog/y'], 'other.example', false, false],
        [day('20', 12), ['/blog/z'], 'search.example', true, false],
      ];
      for (const [t, paths, ref, mobile, click] of sessions) {
        const [anon, sess] = [randomUUID(), randomUUID()];
        const events: unknown[] = paths.map((path, i) => ({
          id: randomUUID(), type: 'pageview', ts: t + i * 60_000, anon, idp: 'persistent', sess, page: randomUUID(), seq: 1, path,
          props: { q: {}, ref: i === 0 ? ref : null, nav: i === 0 ? 'initial' : 'spa', vw: 'lg' },
        }));
        if (click) events.push({ id: randomUUID(), type: 'click', ts: t + 30_000, anon, idp: 'persistent', sess, page: randomUUID(), seq: 2, path: paths[0], props: { kind: 'tagged', label: 'more' } });
        const b = batch(t + 120_000, events);
        if (mobile) b.delivery.agent = MOBILE;
        expect((await deliver(srv, b, { S1: s })).status).toBe(202);
      }
      srv.setNow('2026-11-25T00:00:00Z');
    });
    const F = 'source=search.example&device=desktop&path_group=blog';
    it('current S = {c1}, previous S = {p1, p2}; pageviews are group pageviews of matching segments; num ⊆ den', async () => {
      const b = await get(s.siteId, 'overview', `from=2026-11-20&to=2026-11-20&${F}&compare=previous`, 'OverviewResponse');
      expect(b.meta.filters).toEqual({ path_group: 'blog', source: 'search.example', device: 'desktop' });
      expect(b.meta.compare).toEqual({ from: '2026-11-19', to: '2026-11-19' });
      expect(b.data.session_basis).toMatchObject({
        sessions: 1, visitors: 1, bounce: { num: 0, den: 1 }, single_page: { num: 1, den: 1 }, engaged: { num: 1, den: 1 }, memory_id: { num: 0, den: 1 },
      });
      expect(b.data.event_basis).toEqual({ pageviews: 1 });
      expect(b.data.compare).toMatchObject({
        from: '2026-11-19', to: '2026-11-19',
        session_basis: { sessions: 2, visitors: 2, bounce: { num: 1, den: 2 }, single_page: { num: 1, den: 2 }, engaged: { num: 1, den: 2 }, memory_id: { num: 0, den: 2 } },
        event_basis: { pageviews: 2 }, // /blog/a, /blog/b — p2's "/" is not in the group
      });
      for (const r of [b.data.session_basis, b.data.compare.session_basis]) {
        for (const k of ['bounce', 'single_page', 'engaged', 'memory_id']) expect(r[k].num, k).toBeLessThanOrEqual(r[k].den);
      }
      expect(b.meta.exclusions).toEqual({ bot_events: 0, internal_events: 0 });
    });
    it('dropping path_group: current S = {c1, c2}, previous S = {p1, p2} with all their pageviews', async () => {
      const b = await get(s.siteId, 'overview', 'from=2026-11-20&to=2026-11-20&source=search.example&device=desktop&compare=previous', 'OverviewResponse');
      expect(b.data.session_basis.sessions).toBe(2);
      expect(b.data.event_basis.pageviews).toBe(2);
      expect(b.data.compare).toMatchObject({ session_basis: { sessions: 2 }, event_basis: { pageviews: 3 } });
    });
    it('unfiltered sanity: 4 sessions each day, compare pageviews 5', async () => {
      const b = await get(s.siteId, 'overview', 'from=2026-11-20&to=2026-11-20&compare=previous', 'OverviewResponse');
      expect(b.data.session_basis.sessions).toBe(4);
      expect(b.data.compare).toMatchObject({ session_basis: { sessions: 4 }, event_basis: { pageviews: 5 } });
      expect(b.meta.filters).toEqual({ path_group: null, source: null, device: null });
    });
  });

  describe('normalize rule', () => {
    let s: SeededSite;
    beforeAll(async () => {
      s = await siteFor(owner, { alias: 'Ord', tz: 'UTC', origins: [ORIGIN] });
      const t0 = Date.parse('2026-11-20T10:00:00Z');
      for (const [i, path] of ['/order/1', '/order/2'].entries()) {
        const [anon, sess] = [randomUUID(), randomUUID()];
        const t = t0 + i * 3_600_000;
        const pv = { id: randomUUID(), type: 'pageview', ts: t, anon, idp: 'persistent', sess, page: randomUUID(), seq: 1, path, props: { q: {}, ref: null, nav: 'initial', vw: 'lg' } };
        expect((await deliver(srv, batch(t, [pv]), { S1: s })).status).toBe(202);
      }
      expect((await owner.put(`/api/v1/sites/${s.siteId}/path-rules`, { rules: [{ kind: 'normalize', pattern: '/order/:id' }, { kind: 'group', name: 'orders', pattern: '/order/*' }] })).status).toBe(200);
      srv.setNow('2026-11-25T00:00:00Z');
    });
    it('pages show one normalized row; the encoded normalized key works for sections / transitions; stored paths unchanged', async () => {
      const p = await get(s.siteId, 'pages', Q, 'PagesResponse');
      expect(p.data.rows).toEqual([expect.objectContaining({ path: '/order/:id', group: 'orders', pageviews: 2, entries: 2, exits: 2 })]);
      const t = await get(s.siteId, 'pages/%2Forder%2F%3Aid/transitions', Q, 'TransitionsResponse');
      expect(t.data).toMatchObject({ path: '/order/:id', entries: 2, exits: 2 });
      expect((await get(s.siteId, 'pages/%2Forder%2F%3Aid/sections', Q, 'SectionsResponse')).data.path).toBe('/order/:id');
      const stored = await db.admin(`select distinct path from trackmaru.events where site_id = $1 order by path`, [s.siteId]);
      expect(stored.rows.map((r) => r.path)).toEqual(['/order/1', '/order/2']);
    });
    it('goal pageview_path is matched against the normalized path (goal-metrics and preview)', async () => {
      expect((await owner.post(`/api/v1/sites/${s.siteId}/goals`, { name: 'Order', kind: 'content', rule: { type: 'pageview_path', match: 'exact', value: '/order/:id' } })).status).toBe(201);
      srv.setNow('2026-11-25T00:00:00Z');
      const g = await get(s.siteId, 'goal-metrics', Q, 'GoalMetricsResponse');
      expect(g.data.goals[0]).toMatchObject({ events: 2, sessions: { num: 2, den: 2 } });
      const prev = await owner.post(`/api/v1/sites/${s.siteId}/goals/preview`, { rule: { type: 'pageview_path', match: 'exact', value: '/order/:id' } });
      expect(prev.json()).toEqual({ matches_7d: 2, from: '2026-11-19', to: '2026-11-25' });
      const o = await get(s.siteId, 'overview', `${Q}&path_group=orders`, 'OverviewResponse');
      expect(o.data.session_basis.sessions).toBe(2);
    });
  });
});
