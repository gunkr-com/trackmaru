// M2-05 query side: GET …/goal-metrics (I-GOAL-01..04), SectionRow.goals, data-quality click_without_exposure and
// POST …/goals/preview, on a stage 'M2' app. Goals are created through the backend admin API (retroactive rules).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { Client, addMember, createSite, loginAs, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { deliver, loadFixture, type FxBatch, type FxSite, type SeededSite } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const valid = (file: string, def: string, body: unknown) => {
  const v = validator(file, def);
  if (!v(body)) throw new Error(`${def} invalid: ${JSON.stringify(v.errors)}`);
};
async function siteFor(owner: Client, s: FxSite): Promise<SeededSite> {
  const r = await createSite(owner, { name: s.alias, timezone: s.tz, origins: s.origins ?? [] });
  return { siteId: r.site.site_id, key: r.key.public_key, keyId: r.key.key_id, tz: s.tz, origins: s.origins ?? [] };
}
type FxGoal = { alias: string; name: string; kind: string; rule: unknown };
const r = (num: number, den: number, den_type: string) => ({ num, den, den_type, low_sample: true, rate: den === 0 ? null : num / den });
const AGENT = loadFixture('FX-01').batches![0]!.delivery.agent;
const ORIGIN = 'https://site-one.example';
const batch = (t: number, events: unknown[]): FxBatch => ({ delivery: { sent_at: t, received_at: t, agent: AGENT, key: 'S1', origin: ORIGIN }, events });

describe('goals (stage M2)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  const addGoals = async (siteId: string, goals: FxGoal[]) => {
    const ids: Record<string, string> = {};
    let t = Date.parse('2026-11-24T00:00:00Z');
    for (const g of goals) {
      srv.setNow((t += 1000)); // distinct created_at: goals are listed in creation order (created_at, goal_id)
      const res = await owner.post(`/api/v1/sites/${siteId}/goals`, { name: g.name, kind: g.kind, rule: g.rule });
      expect(res.status, g.alias).toBe(201);
      ids[g.alias] = res.json().goal_id;
    }
    return ids;
  };
  const metrics = async (siteId: string, qs: string) => {
    const res = await owner.get(`/api/v1/sites/${siteId}/goal-metrics?${qs}`);
    expect(res.status).toBe(200);
    valid('query-api', 'GoalMetricsResponse', res.json());
    return res.json() as { meta: Record<string, unknown>; data: { goals: { goal_id: string; [k: string]: unknown }[] } };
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

  describe('FX-01 (I-GOAL-01): goals created AFTER the events are applied retroactively', () => {
    const fx = loadFixture('FX-01');
    let s1: SeededSite;
    let ids: Record<string, string>;
    beforeAll(async () => {
      s1 = await siteFor(owner, fx.sites![0]!);
      for (const b of fx.batches!) expect((await deliver(srv, b, { S1: s1 })).status).toBe(202);
      ids = await addGoals(s1.siteId, (fx.sites![0] as unknown as { goals: FxGoal[] }).goals);
      srv.setNow(fx.now!);
    });
    const goalOf = (b: Awaited<ReturnType<typeof metrics>>, alias: string) => b.data.goals.find((g) => g.goal_id === ids[alias]);

    it('expected.m2.goals for G_res / G_soc / G_proj; goals in creation order; meta M2, nothing unavailable', async () => {
      const b = await metrics(s1.siteId, 'from=2026-11-20&to=2026-11-20');
      expect(b.data.goals.map((g) => g.goal_id)).toEqual([ids.G_res, ids.G_soc, ids.G_proj]);
      const exp = fx.expected.m2.goals;
      expect(goalOf(b, 'G_res')).toMatchObject({ kind: 'intent', ...exp.G_res });
      expect(goalOf(b, 'G_soc')).toMatchObject({ events: exp.G_soc.events, sessions: exp.G_soc.sessions, visitors: exp.G_soc.visitors });
      expect(goalOf(b, 'G_soc')!.by_section).toEqual([{ path: '/', section: 'contact', conversion: exp.G_soc['by_section path=/ section=contact'] }]);
      expect(goalOf(b, 'G_proj')).toMatchObject(exp.G_proj);
      expect(b.meta).toMatchObject({ stage: 'M2', unavailable: [] });
    });
    it('hand-computed rows (ADR-015 Q4/Q5): G_res by_section /projects·list 1/1, visited "/" 1/3 + "/projects" 1/1; G_proj visited "/projects" 0/1', async () => {
      const b = await metrics(s1.siteId, 'from=2026-11-20&to=2026-11-20');
      expect(goalOf(b, 'G_res')).toMatchObject({
        by_section: [{ path: '/projects', section: 'list', conversion: r(1, 1, 'section_exposed') }],
        by_entry_page: [{ path: '/', conversion: r(1, 3, 'session') }],
        by_visited_page: [{ path: '/', conversion: r(1, 3, 'session') }, { path: '/projects', conversion: r(1, 1, 'session') }],
      });
      expect(goalOf(b, 'G_proj')).toMatchObject({
        events: 1, visitors: r(1, 2, 'visitor'), by_section: [],
        by_visited_page: [{ path: '/', conversion: r(1, 3, 'session') }, { path: '/projects', conversion: r(0, 1, 'session') }],
      });
    });
    it('sections carry the section goals: "/" contact → G_soc 1/1 cwe 0; "/projects" list → G_res 1/1', async () => {
      const root = (await owner.get(`/api/v1/sites/${s1.siteId}/pages/%2F/sections?from=2026-11-20&to=2026-11-20`)).json();
      valid('query-api', 'SectionsResponse', root);
      const by = Object.fromEntries(root.data.sections.map((s: { id: string }) => [s.id, s]));
      expect(by.contact.goals).toEqual([{ goal_id: ids.G_soc, name: 'Social channel move', conversion: r(1, 1, 'section_exposed'), click_without_exposure: 0 }]);
      expect(by.hero.goals).toEqual([]);
      const proj = (await owner.get(`/api/v1/sites/${s1.siteId}/pages/%2Fprojects/sections?from=2026-11-20&to=2026-11-20`)).json();
      expect(proj.data.sections[0].goals).toEqual([{ goal_id: ids.G_res, name: 'Resume download click', conversion: r(1, 1, 'section_exposed'), click_without_exposure: 0 }]);
    });
    it('data-quality: click_without_exposure 0 and no field left unavailable', async () => {
      const b = (await owner.get(`/api/v1/sites/${s1.siteId}/data-quality?from=2026-11-20&to=2026-11-20`)).json();
      expect(b.data.click_without_exposure).toBe(0);
      expect(b.meta.unavailable).toEqual([]);
    });
    it('goals/preview: last 7 site-local days by DB date (now 2026-11-25T00Z = 11-24 in LA → 11-18..11-24), matches 1', async () => {
      const res = await owner.post(`/api/v1/sites/${s1.siteId}/goals/preview`, { rule: { type: 'click', kind: 'outbound', host: 'social.example' } });
      expect(res.status).toBe(200);
      valid('admin-api', 'GoalPreview', res.json());
      expect(res.json()).toEqual({ matches_7d: 1, from: '2026-11-18', to: '2026-11-24' });
      srv.setNow('2026-11-28T08:00:00Z'); // 11-28 00:00 LA → 11-22..11-28: the 11-20 click is out
      try {
        const later = await loginAs(srv, 'owner_one'); // the owner's session would be idle-expired at this clock
        expect((await later.post(`/api/v1/sites/${s1.siteId}/goals/preview`, { rule: { type: 'click', kind: 'outbound', host: 'social.example' } })).json()).toEqual({ matches_7d: 0, from: '2026-11-22', to: '2026-11-28' });
      } finally {
        srv.setNow(fx.now!);
      }
    });
    it('goals/preview: owner only (viewer 403), body validated (400 validation_failed), CSRF enforced by the app (403)', async () => {
      const viewer = await addMember(owner, s1.siteId, 'viewer_goal', 'viewer');
      expect((await viewer.post(`/api/v1/sites/${s1.siteId}/goals/preview`, { rule: { type: 'custom', name: 'x' } })).status).toBe(403);
      const bad = await owner.post(`/api/v1/sites/${s1.siteId}/goals/preview`, { rule: { type: 'click' } });
      expect(bad.status).toBe(400);
      expect(bad.json().error).toBe('validation_failed');
      const noCsrf = await srv.req('POST', `/api/v1/sites/${s1.siteId}/goals/preview`, {
        headers: { origin: 'http://localhost:8787', cookie: `tm_session=${owner.cookie}`, 'content-type': 'application/json' },
        body: JSON.stringify({ rule: { type: 'custom', name: 'x' } }),
      });
      expect(noCsrf.status).toBe(403);
    });
  });

  describe('FX-02 cross-midnight conversion (I-GOAL-02)', () => {
    const fx = loadFixture('FX-02');
    const sites: Record<string, SeededSite> = {};
    let ids: Record<string, string>;
    beforeAll(async () => {
      for (const s of fx.sites!) sites[s.alias] = await siteFor(owner, s);
      for (const b of fx.batches!) expect((await deliver(srv, b, sites)).status).toBe(202);
      ids = await addGoals(sites.S2!.siteId, (fx.sites![0] as unknown as { goals: FxGoal[] }).goals);
      srv.setNow(fx.now!);
    });
    it('11-20: events 0, sessions 1/1; 11-21: events 1, sessions 0/0 → null', async () => {
      const d20 = (await metrics(sites.S2!.siteId, 'from=2026-11-20&to=2026-11-20')).data.goals.find((g) => g.goal_id === ids.G_soc);
      expect(d20).toMatchObject(fx.expected['S2 goals 2026-11-20..2026-11-20 (M2)'].G_soc);
      const d21 = (await metrics(sites.S2!.siteId, 'from=2026-11-21&to=2026-11-21')).data.goals.find((g) => g.goal_id === ids.G_soc);
      expect(d21).toMatchObject({ events: 1, sessions: fx.expected['S2 goals 2026-11-21..2026-11-21 (M2)'].G_soc.sessions });
    });
  });

  describe('FX-09 API part (I-GOAL-03) and I-GOAL-04 through collect', () => {
    let s: SeededSite;
    let cta: string;
    let host: string;
    let label: string;
    beforeAll(async () => {
      s = await siteFor(owner, { alias: 'F9', tz: 'UTC', origins: [ORIGIN] });
      const t0 = Date.parse('2026-11-18T10:00:00Z');
      const sections = [
        { id: 'tall', seen: true, vis_ms: 1500, act_ms: 1500, max_run_ms: 1500, first_ms: 0 },
        { id: 'fast', seen: true, vis_ms: 400, act_ms: 400, max_run_ms: 400, first_ms: 100 },
      ];
      for (const [k, withClick] of [[0, true], [1, false]] as const) {
        const [anon, sess, page] = [randomUUID(), randomUUID(), randomUUID()];
        const t = t0 + k * 3_600_000;
        const base = { anon, idp: 'persistent', sess, page, path: '/' };
        const events: unknown[] = [{ ...base, id: randomUUID(), type: 'pageview', ts: t, seq: 1, props: { q: {}, ref: null, nav: 'initial', vw: 'lg' } }];
        if (withClick) {
          events.push({ ...base, id: randomUUID(), type: 'click', ts: t + 2000, seq: 2, props: { kind: 'tagged', label: 'cta', section: 'tall' } });
          events.push({ ...base, id: randomUUID(), type: 'click', ts: t + 2500, seq: 3, props: { kind: 'tagged', label: 'cta', section: 'fast' } });
          events.push({ ...base, id: randomUUID(), type: 'click', ts: t + 3000, seq: 4, props: { kind: 'outbound', host: 'social.example', label: 'insta' } });
        }
        events.push({ ...base, id: randomUUID(), type: 'engagement', ts: t + 4000, seq: withClick ? 5 : 2, props: { active_ms: 3000, visible_ms: 4000, scroll_pct: 50, final: true, sections } });
        expect((await deliver(srv, batch(t + 4000, events), { S1: s })).status).toBe(202);
      }
      const ids = await addGoals(s.siteId, [
        { alias: 'cta', name: 'CTA', kind: 'channel_move', rule: { type: 'click', label: 'cta' } },
        { alias: 'host', name: 'Social host', kind: 'channel_move', rule: { type: 'click', kind: 'outbound', host: 'social.example' } },
        { alias: 'label', name: 'Insta label', kind: 'channel_move', rule: { type: 'click', label: 'insta' } },
      ]);
      ({ cta, host, label } = ids as { cta: string; host: string; label: string });
      srv.setNow('2026-11-25T00:00:00Z');
    });
    it('section exposure conversion tall 1/2 (low_sample), session conversion 1/2; fast click without exposure', async () => {
      const b = await metrics(s.siteId, 'from=2026-11-18&to=2026-11-18');
      const g = b.data.goals.find((x) => x.goal_id === cta)!;
      expect(g.sessions).toEqual(r(1, 2, 'session'));
      expect(g.by_section).toEqual([
        { path: '/', section: 'tall', conversion: r(1, 2, 'section_exposed') },
        { path: '/', section: 'fast', conversion: r(0, 0, 'section_exposed') },
      ]);
      const sec = (await owner.get(`/api/v1/sites/${s.siteId}/pages/%2F/sections?from=2026-11-18&to=2026-11-18`)).json();
      const fast = sec.data.sections.find((x: { id: string }) => x.id === 'fast');
      expect(fast).toMatchObject({ exposed: { num: 0, den: 2 }, glimpsed_of_seen: { num: 2, den: 2 } });
      expect(fast.goals).toEqual([{ goal_id: cta, name: 'CTA', conversion: r(0, 0, 'section_exposed'), click_without_exposure: 1 }]);
      expect((await owner.get(`/api/v1/sites/${s.siteId}/data-quality?from=2026-11-18&to=2026-11-18`)).json().data.click_without_exposure).toBe(1);
    });
    it('I-GOAL-04: an outbound click with a label counts for both the host goal and the label goal', async () => {
      const b = await metrics(s.siteId, 'from=2026-11-18&to=2026-11-18');
      for (const id of [host, label]) expect(b.data.goals.find((x) => x.goal_id === id)).toMatchObject({ events: 1, sessions: r(1, 2, 'session') });
    });
  });

  describe('QSEC-DUP01 through collect: a snapshot repeating a section id (accepted, schema has no uniqueItems)', () => {
    let s: SeededSite;
    let gid: string;
    beforeAll(async () => {
      s = await siteFor(owner, { alias: 'Dup', tz: 'UTC', origins: [ORIGIN] });
      const hero = (run: number) => ({ id: 'hero', seen: true, vis_ms: run, act_ms: run, max_run_ms: run, first_ms: 0 });
      const t0 = Date.parse('2026-11-18T10:00:00Z');
      for (const [k, path, list] of [[0, '/d1', [hero(2000), hero(0)]], [1, '/d2', [hero(0), hero(2000)]]] as const) {
        const [anon, sess, page] = [randomUUID(), randomUUID(), randomUUID()];
        const t = t0 + k * 3_600_000;
        const base = { anon, idp: 'persistent', sess, page, path };
        const events = [
          { ...base, id: randomUUID(), type: 'pageview', ts: t, seq: 1, props: { q: {}, ref: null, nav: 'initial', vw: 'lg' } },
          { ...base, id: randomUUID(), type: 'click', ts: t + 1000, seq: 2, props: { kind: 'tagged', label: 'dup', section: 'hero' } },
          { ...base, id: randomUUID(), type: 'engagement', ts: t + 3000, seq: 3, props: { active_ms: 3000, visible_ms: 3000, scroll_pct: 10, final: true, sections: [...list] } },
        ];
        const res = await deliver(srv, batch(t + 3000, events), { S1: s });
        expect(res.status).toBe(202);
        expect(res.json()).toMatchObject({ accepted: 3, rejected: [] });
      }
      gid = (await addGoals(s.siteId, [{ alias: 'dup', name: 'Dup CTA', kind: 'intent', rule: { type: 'click', label: 'dup' } }])).dup!;
      srv.setNow('2026-11-25T00:00:00Z');
    });
    const Q18 = 'from=2026-11-18&to=2026-11-18';
    it('sections: each instance counts once and its FIRST hero entry decides; goal rows agree', async () => {
      const d1 = (await owner.get(`/api/v1/sites/${s.siteId}/pages/%2Fd1/sections?${Q18}`)).json();
      valid('query-api', 'SectionsResponse', d1);
      expect(d1.data.sections).toEqual([expect.objectContaining({
        id: 'hero', inventory: 1, seen: r(1, 1, 'section_inventory'), exposed: r(1, 1, 'section_inventory'), glimpsed_of_seen: r(0, 1, 'section_seen'),
        vis_ms_median: 2000, act_ms_median: 2000, clicks: 1,
        goals: [{ goal_id: gid, name: 'Dup CTA', conversion: r(1, 1, 'section_exposed'), click_without_exposure: 0 }],
      })]);
      const d2 = (await owner.get(`/api/v1/sites/${s.siteId}/pages/%2Fd2/sections?${Q18}`)).json();
      expect(d2.data.sections).toEqual([expect.objectContaining({
        id: 'hero', inventory: 1, exposed: r(0, 1, 'section_inventory'), glimpsed_of_seen: r(1, 1, 'section_seen'), vis_ms_median: null,
        goals: [{ goal_id: gid, name: 'Dup CTA', conversion: r(0, 0, 'section_exposed'), click_without_exposure: 1 }],
      })]);
    });
    it('goal-metrics by_section and data-quality click_without_exposure use the same entries', async () => {
      const g = (await metrics(s.siteId, Q18)).data.goals.find((x) => x.goal_id === gid)!;
      expect(g.by_section).toEqual([
        { path: '/d1', section: 'hero', conversion: r(1, 1, 'section_exposed') },
        { path: '/d2', section: 'hero', conversion: r(0, 0, 'section_exposed') },
      ]);
      expect((await owner.get(`/api/v1/sites/${s.siteId}/data-quality?${Q18}`)).json().data.click_without_exposure).toBe(1);
    });
  });

  it('the default (M1) app has neither goal-metrics nor goals/preview', async () => {
    const m1db = await createTestDb();
    const m1 = await startTestServer(m1db, { stage: 'M1' });
    try {
      const o = await setupOwner(m1, m1db);
      const site = (await createSite(o, { name: 'M1', timezone: 'UTC' })).site.site_id;
      expect((await o.get(`/api/v1/sites/${site}/goal-metrics?from=2026-11-20&to=2026-11-20`)).status).toBe(404);
      expect((await o.post(`/api/v1/sites/${site}/goals/preview`, { rule: { type: 'custom', name: 'x' } })).status).toBe(404);
    } finally {
      await m1.close();
      await m1db.drop();
    }
  });
});
