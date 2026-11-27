// M2-04 GET …/pages/{key}/sections and …/transitions (I-Q2-06, I-Q2-07, I-QPATH-01..03, 09, 10) on a stage 'M2' app.
// The encoded key reaches handlers only as c.var.pagePath (backend raw guard, ADR-013 / backend-test-plan §0b).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { Client, addMember, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { deliver, loadFixture, type FxSite, type SeededSite } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const valid = (def: string, body: unknown) => {
  const v = validator('query-api', def);
  if (!v(body)) throw new Error(`${def} invalid: ${JSON.stringify(v.errors)}`);
};
async function siteFor(owner: Client, s: FxSite): Promise<SeededSite> {
  const r = await createSite(owner, { name: s.alias, timezone: s.tz, origins: s.origins ?? [] });
  return { siteId: r.site.site_id, key: r.key.public_key, keyId: r.key.key_id, tz: s.tz, origins: s.origins ?? [] };
}
const Q = 'from=2026-11-20&to=2026-11-20';

describe('page detail: sections / transitions (stage M2)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  let s1: SeededSite;
  const fx = loadFixture('FX-01');
  const call = (c: Client, siteId: string, key: string, kind: 'sections' | 'transitions', qs = Q) => c.get(`/api/v1/sites/${siteId}/pages/${key}/${kind}?${qs}`);
  const ok = async (key: string, kind: 'sections' | 'transitions') => {
    const r = await call(owner, s1.siteId, key, kind);
    expect(r.status, `${key} ${kind}`).toBe(200);
    valid(kind === 'sections' ? 'SectionsResponse' : 'TransitionsResponse', r.json());
    return r.json();
  };

  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { stage: 'M2' });
    owner = await setupOwner(srv, db);
    s1 = await siteFor(owner, fx.sites![0]!);
    for (const b of fx.batches!) expect((await deliver(srv, b, { S1: s1 })).status).toBe(202);
    srv.setNow(fx.now!);
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  it('I-QPATH-02 / I-Q2-06: %2F sections = expected.m2 "sections path=/"', async () => {
    const b = await ok('%2F', 'sections');
    expect(b.data.path).toBe('/');
    expect(b.data.marking_present).toBe(true);
    const by = Object.fromEntries(b.data.sections.map((s: { id: string }) => [s.id, s]));
    for (const [id, exp] of Object.entries(fx.expected.m2['sections path=/'])) expect(by[id], id).toMatchObject(exp as object);
    expect(by.contact).toMatchObject({ clicks: 1, act_ms_median: 4000 });
    // hand-computed (not in the fixture): medians over EXPOSED instances only — projects {1500} not {500, 1500}
    expect(by.projects).toMatchObject({ vis_ms_median: 1500, act_ms_median: 0, clicks: 0 });
    expect(by.hero).toMatchObject({ vis_ms_median: 3000, act_ms_median: 3000, glimpsed_of_seen: { num: 0, den: 3 } });
    expect(b.meta).toMatchObject({ stage: 'M2', exclusions: { bot_events: 1 } });
  });
  it('I-QPATH-02 / I-Q2-07: %2F transitions → next /projects 1, exits 2, entries 3', async () => {
    const b = await ok('%2F', 'transitions');
    expect(b.data).toMatchObject(fx.expected.m2['transitions path=/']);
    expect(b.data).toEqual({ path: '/', entries: 3, exits: 2, previous: [], next: [{ path: '/projects', count: 1 }] });
  });
  it('I-QPATH-01: %2Fprojects sections (list, exposed 40000 run) and transitions (previous / 1)', async () => {
    const s = await ok('%2Fprojects', 'sections');
    expect(s.data.sections).toEqual([{
      id: 'list', inventory: 1,
      seen: { num: 1, den: 1, den_type: 'section_inventory', low_sample: true, rate: 1 },
      exposed: { num: 1, den: 1, den_type: 'section_inventory', low_sample: true, rate: 1 },
      glimpsed_of_seen: { num: 0, den: 1, den_type: 'section_seen', low_sample: true, rate: 0 },
      vis_ms_median: 70_000, act_ms_median: 50_000, clicks: 1, goals: [],
    }]);
    expect((await ok('%2Fprojects', 'transitions')).data).toEqual({ path: '/projects', entries: 0, exits: 1, previous: [{ path: '/', count: 1 }], next: [] });
  });
  it('I-QPATH-03: lowercase %2f is the same path; masked /u/[num] decodes and is empty (200, not 404)', async () => {
    expect((await ok('%2fprojects', 'sections')).data.sections[0].id).toBe('list');
    const m = await ok('%2Fu%2F%5Bnum%5D', 'sections');
    expect(m.data).toEqual({ path: '/u/[num]', marking_present: false, sections: [] });
    expect((await ok('%2Fu%2F%5Bnum%5D', 'transitions')).data).toEqual({ path: '/u/[num]', entries: 0, exits: 0, previous: [], next: [] });
  });
  it('I-QPATH-03 (contract SitePath has no whitespace): %2Fa%20b → 400 from the guard', async () => {
    const r = await call(owner, s1.siteId, '%2Fa%20b', 'sections');
    expect(r.status).toBe(400);
    expect(r.json()).toEqual({ error: 'bad_request' });
  });
  it('I-QPATH-09: other site, unknown UUID and uppercase UUID → the same 404; no data leaks', async () => {
    const o2 = await setupOwnerOnNewSite();
    for (const id of [s1.siteId, randomUUID(), s1.siteId.toUpperCase()]) {
      for (const kind of ['sections', 'transitions'] as const) {
        const r = await call(o2, id, '%2F', kind);
        expect(r.status, `${id} ${kind}`).toBe(404);
        expect(r.json()).toEqual({ error: 'not_found' });
      }
    }
  });
  it('I-QPATH-10: no session → 401 before any lookup', async () => {
    for (const kind of ['sections', 'transitions'] as const) {
      const r = await call(new Client(srv), s1.siteId, '%2F', kind);
      expect(r.status).toBe(401);
      expect(r.json()).toEqual({ error: 'unauthenticated' });
    }
  });
  it('the default (M1) app has neither route → JSON 404', async () => {
    const m1db = await createTestDb();
    const m1 = await startTestServer(m1db, { stage: 'M1' });
    try {
      const o = await setupOwner(m1, m1db);
      const site = (await createSite(o, { name: 'M1', timezone: 'UTC' })).site.site_id;
      for (const kind of ['sections', 'transitions'] as const) expect((await call(o, site, '%2F', kind)).status).toBe(404);
    } finally {
      await m1.close();
      await m1db.drop();
    }
  });

  // A member of another site on the same server who is not a member of S1.
  async function setupOwnerOnNewSite(): Promise<Client> {
    return addMember(owner, (await createSite(owner, { name: 'Other', timezone: 'UTC' })).site.site_id, 'outsider_q', 'owner');
  }
});
