// M2-05 site configuration API (admin-api.md M2 rows) on real HTTP + PostgreSQL, on an app built with stage 'M2'
// (Q10 / ADR-015). Goals, path rules, internal CIDRs, custom prop keys, config history, manual + automatic annotations.
// goals/preview is evaluated by the query module (agreed with t1xs) and is not covered here.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { Client, addMember, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { dumpDb, envelope, loadFixture } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const valid = (file: string, def: string, body: unknown) => {
  const v = validator(file, def);
  if (!v(body)) throw new Error(`${def} invalid: ${JSON.stringify(v.errors)}`);
};
const NOW = '2026-11-25T00:00:00Z';
const goalBody = { name: 'Projects visit', kind: 'content', rule: { type: 'pageview_path', match: 'prefix', value: '/projects' } };

describe('M2 admin routes are absent on an M1 app (contract: M2-only endpoints → 404)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  let sid: string;
  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { now: NOW, stage: 'M1' });
    owner = await setupOwner(srv, db);
    sid = (await createSite(owner)).site.site_id;
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });
  it('every M2-05 admin route → JSON 404 not_found', async () => {
    for (const [m, p, b] of [
      ['GET', `/api/v1/sites/${sid}/goals`, undefined], ['POST', `/api/v1/sites/${sid}/goals`, goalBody],
      ['GET', `/api/v1/sites/${sid}/path-rules`, undefined], ['PUT', `/api/v1/sites/${sid}/path-rules`, { rules: [] }],
      ['GET', `/api/v1/sites/${sid}/internal-ranges`, undefined], ['GET', `/api/v1/sites/${sid}/custom-prop-keys`, undefined],
      ['GET', `/api/v1/sites/${sid}/config-history`, undefined], ['POST', `/api/v1/sites/${sid}/annotations`, { at: NOW, text: 'x' }],
    ] as const) {
      const r = await owner.call(m, p, b);
      expect([r.status, r.json()], `${m} ${p}`).toEqual([404, { error: 'not_found' }]);
    }
  });
});

describe('M2-05 site configuration (stage M2)', () => {
  const fx1 = loadFixture('FX-01');
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  let viewer: Client;
  let site: Awaited<ReturnType<typeof createSite>>;
  let sid: string;
  const base = () => `/api/v1/sites/${sid}`;
  const annotations = async () =>
    (await db.admin('select kind, text, created_by from trackmaru.annotations where site_id = $1 order by at, created_at, annotation_id', [sid])).rows;
  const history = async (entity: string) =>
    (await db.admin('select action, summary from trackmaru.site_config_history where site_id = $1 and entity = $2 order by at, change_id', [sid, entity])).rows;

  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { now: NOW, stage: 'M2' });
    owner = await setupOwner(srv, db);
    site = await createSite(owner);
    sid = site.site.site_id;
    viewer = await addMember(owner, sid, 'viewer_one', 'viewer');
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  describe('goals', () => {
    let goalId: string;
    it('POST → 201 Goal; GET lists in creation order; viewer may read; responses are no-store', async () => {
      const r = await owner.post(`${base()}/goals`, goalBody);
      expect(r.status).toBe(201);
      valid('admin-api', 'Goal', r.json());
      expect(r.json()).toMatchObject({ ...goalBody, created_at: '2026-11-25T00:00:00.000Z' });
      goalId = r.json().goal_id;
      srv.setNow('2026-11-25T00:00:01Z');
      const second = await owner.post(`${base()}/goals`, { name: 'Contact click', kind: 'channel_move', rule: { type: 'click', kind: 'contact' } });
      expect(second.status).toBe(201);
      const list = await viewer.get(`${base()}/goals`);
      expect(list.status).toBe(200);
      expect(list.headers['cache-control']).toBe('no-store');
      valid('admin-api', 'GoalList', list.json());
      expect(list.json().goals.map((g: { name: string }) => g.name)).toEqual(['Projects visit', 'Contact click']);
    });
    it('invalid rule → 400 validation_failed; viewer POST → 403', async () => {
      const bad = await owner.post(`${base()}/goals`, { ...goalBody, rule: { type: 'click' } });
      expect([bad.status, bad.json().error]).toEqual([400, 'validation_failed']);
      expect((await viewer.post(`${base()}/goals`, goalBody)).status).toBe(403);
    });
    it('PATCH updates only the given fields; unknown or malformed goal id → 404', async () => {
      const r = await owner.patch(`${base()}/goals/${goalId}`, { name: 'Projects section visit' });
      expect(r.status).toBe(200);
      valid('admin-api', 'Goal', r.json());
      expect(r.json()).toMatchObject({ goal_id: goalId, name: 'Projects section visit', kind: 'content', rule: goalBody.rule });
      const empty = await owner.patch(`${base()}/goals/${goalId}`, {});
      expect(empty.status).toBe(400);
      expect((await owner.patch(`${base()}/goals/${randomUUID()}`, { name: 'x' })).status).toBe(404);
      expect((await owner.patch(`${base()}/goals/NOT-A-UUID`, { name: 'x' })).status).toBe(404);
    });
    it('DELETE → 204 (hard delete); the goal is gone; a second DELETE → 404', async () => {
      const id = (await owner.post(`${base()}/goals`, { name: 'Tmp', kind: 'intent', rule: { type: 'form', stage: 'submit' } })).json().goal_id;
      expect((await owner.del(`${base()}/goals/${id}`)).status).toBe(204);
      expect((await db.admin('select count(*)::int as n from trackmaru.goals where goal_id = $1', [id])).rows[0]?.n).toBe(0);
      expect((await owner.del(`${base()}/goals/${id}`)).status).toBe(404);
    });
    it('at most 100 goals (GoalList maxItems) → the 101st is 409 conflict', async () => {
      const n = (await db.admin('select count(*)::int as n from trackmaru.goals where site_id = $1', [sid])).rows[0]?.n as number;
      for (let i = n; i < 100; i++) {
        await db.admin(
          `insert into trackmaru.goals(goal_id, site_id, name, kind, rule, created_at) values ($1, $2, $3, 'intent', '{"type":"form","stage":"submit"}', now())`,
          [randomUUID(), sid, `bulk ${i}`],
        );
      }
      const r = await owner.post(`${base()}/goals`, goalBody);
      expect([r.status, r.json()]).toEqual([409, { error: 'conflict' }]);
      valid('admin-api', 'GoalList', (await owner.get(`${base()}/goals`)).json());
      await db.admin(`delete from trackmaru.goals where site_id = $1 and name like 'bulk %'`, [sid]);
    });
    it('goal changes are in config history and create config_change annotations (created_by null)', async () => {
      // several changes share one server timestamp, so compare as a multiset (ties have no defined order)
      expect((await history('goal')).map((h) => h.action).sort()).toEqual(['create', 'create', 'create', 'delete', 'update']);
      const auto = (await annotations()).filter((a) => a.kind === 'config_change');
      expect(auto.length).toBeGreaterThanOrEqual(5);
      expect(auto.every((a) => a.created_by === null)).toBe(true);
      expect(auto.map((a) => a.text)).toEqual(expect.arrayContaining(['Goal created: Projects visit', 'Goal updated: Projects section visit', 'Goal deleted: Tmp']));
    });
  });

  describe('path rules', () => {
    const rules = [
      { kind: 'normalize', pattern: '/order/:id' },
      { kind: 'group', name: 'projects', pattern: '/projects*' },
      { kind: 'normalize', pattern: '/u/:user_ref' },
    ];
    it('GET is empty at first (owner and viewer)', async () => {
      for (const c of [owner, viewer]) {
        const r = await c.get(`${base()}/path-rules`);
        expect(r.status).toBe(200);
        expect(r.json()).toEqual({ rules: [] });
      }
    });
    it('PUT replaces the whole list and keeps its order; viewer PUT → 403', async () => {
      const r = await owner.put(`${base()}/path-rules`, { rules });
      expect(r.status).toBe(200);
      valid('admin-api', 'PathRules', r.json());
      expect(r.json()).toEqual({ rules });
      const reordered = [rules[2], rules[0]];
      expect((await owner.put(`${base()}/path-rules`, { rules: reordered })).json()).toEqual({ rules: reordered });
      expect((await viewer.get(`${base()}/path-rules`)).json()).toEqual({ rules: reordered });
      expect((await viewer.put(`${base()}/path-rules`, { rules })).status).toBe(403);
      const bad = await owner.put(`${base()}/path-rules`, { rules: [{ kind: 'normalize', pattern: 'no-slash' }] });
      expect(bad.status).toBe(400);
    });
    it('changes are recorded and annotated', async () => {
      expect((await history('path_rules')).map((h) => h.action)).toEqual(['update', 'update']);
      expect((await annotations()).filter((a) => a.text === 'Path rules updated (2)')).toHaveLength(1);
    });
  });

  describe('internal ranges', () => {
    const collect = (peer: string, id = randomUUID()) =>
      srv.req('POST', '/api/v1/collect', {
        headers: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://site-one.example', 'user-agent': fx1.batches![0]!.delivery.agent, 'x-forwarded-for': peer },
        body: envelope(site.key.public_key, Date.parse(NOW), [{ ...fx1.batches![0]!.events[0], id, ts: Date.parse(NOW) }]),
      });
    const internalOf = async (id: string) =>
      (await db.admin('select is_internal from trackmaru.events where site_id = $1 and event_id = $2', [sid, id])).rows[0]?.is_internal;

    it('owner only (viewer 403); GET empty; PUT dedupes and returns the list', async () => {
      expect((await viewer.get(`${base()}/internal-ranges`)).status).toBe(403);
      expect((await owner.get(`${base()}/internal-ranges`)).json()).toEqual({ cidrs: [] });
      const r = await owner.put(`${base()}/internal-ranges`, { cidrs: ['198.51.100.0/24', '2001:db8::/32', '198.51.100.0/24'] });
      expect(r.status).toBe(200);
      valid('admin-api', 'InternalRanges', r.json());
      expect([...r.json().cidrs].sort()).toEqual(['198.51.100.0/24', '2001:db8::/32']);
    });
    it('a CIDR with host bits set → 400 validation_failed (nothing changed)', async () => {
      const r = await owner.put(`${base()}/internal-ranges`, { cidrs: ['198.51.100.7/24'] });
      expect([r.status, r.json().error]).toEqual([400, 'validation_failed']);
      expect((await owner.get(`${base()}/internal-ranges`)).json().cidrs).toHaveLength(2);
    });
    it('the next collect request uses the new ranges at once; the peer address is stored nowhere', async () => {
      const inside = randomUUID();
      const outside = randomUUID();
      expect((await collect('198.51.100.7', inside)).status).toBe(202);
      expect((await collect('203.0.113.9', outside)).status).toBe(202);
      expect([await internalOf(inside), await internalOf(outside)]).toEqual([true, false]);
      await owner.put(`${base()}/internal-ranges`, { cidrs: [] });
      const after = randomUUID();
      await collect('198.51.100.7', after);
      expect(await internalOf(after)).toBe(false);
      const dump = await dumpDb(db);
      expect(dump).not.toContain('198.51.100.7');
      expect(dump).not.toContain('203.0.113.9');
    });
    it('changes are in config history (entity internal_ranges)', async () => {
      expect((await history('internal_ranges')).map((h) => h.action)).toEqual(['update', 'update']);
    });
  });

  // BE-M2-CIDR01: a valid IPv4-mapped network (Cidr schema) used to be stored, read back by PostgreSQL in mixed
  // notation (::ffff:10.0.0.0/104, outside the Cidr pattern) and then made every collect request of the site 500.
  // Internal ranges keep the raw IPv6 family and are returned in canonical hex; legal ranges are not rejected.
  describe('internal ranges: IPv4-mapped networks and boundaries (CIDR01)', () => {
    let s2: Awaited<ReturnType<typeof createSite>>;
    const b2 = () => `/api/v1/sites/${s2.site.site_id}`;
    const collect2 = (site: Awaited<ReturnType<typeof createSite>>, peer: string, id = randomUUID()) =>
      srv.req('POST', '/api/v1/collect', {
        headers: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://site-one.example', 'user-agent': fx1.batches![0]!.delivery.agent, 'x-forwarded-for': peer },
        body: envelope(site.key.public_key, Date.parse(NOW), [{ ...fx1.batches![0]!.events[0], id, ts: Date.parse(NOW) }]),
      });
    const internal2 = async (site: Awaited<ReturnType<typeof createSite>>, id: string) =>
      (await db.admin('select is_internal from trackmaru.events where site_id = $1 and event_id = $2', [site.site.site_id, id])).rows[0]?.is_internal;
    beforeAll(async () => {
      s2 = await createSite(owner, { name: 'Site Mapped' });
    });

    it('PUT ::ffff:a00:0/104 → 200 with canonical hex text (contract Cidr); GET returns the same', async () => {
      const r = await owner.put(`${b2()}/internal-ranges`, { cidrs: ['::ffff:a00:0/104'] });
      expect(r.status).toBe(200);
      valid('admin-api', 'InternalRanges', r.json());
      expect(r.json()).toEqual({ cidrs: ['::ffff:a00:0/104'] });
      const g = await owner.get(`${b2()}/internal-ranges`);
      valid('admin-api', 'InternalRanges', g.json());
      expect(g.json()).toEqual({ cidrs: ['::ffff:a00:0/104'] });
    });
    it('collect keeps working with the mapped range: 10.x is internal, other peers are not', async () => {
      const ids = [randomUUID(), randomUUID(), randomUUID()];
      expect((await collect2(s2, '10.1.2.3', ids[0])).status).toBe(202);
      expect((await collect2(s2, '203.0.113.9', ids[1])).status).toBe(202);
      expect((await collect2(s2, '11.0.0.1', ids[2])).status).toBe(202);
      expect([await internal2(s2, ids[0]!), await internal2(s2, ids[1]!), await internal2(s2, ids[2]!)]).toEqual([true, false, false]);
    });
    it('legal v4/v6/mapped/compatible boundaries are accepted and returned canonical', async () => {
      const r = await owner.put(`${b2()}/internal-ranges`, {
        cidrs: ['0.0.0.0/0', '255.255.255.255/32', '::/0', '::1/128', '::ffff:0:0/96', '::a00:0/104', '2001:db8::/32', 'fe80::/10', '::ffff:c000:200/120', '2001:0db8:0:0:0:0:0:0/128'],
      });
      expect(r.status).toBe(200);
      valid('admin-api', 'InternalRanges', r.json());
      expect([...r.json().cidrs].sort()).toEqual(
        ['0.0.0.0/0', '255.255.255.255/32', '::/0', '::1/128', '::ffff:0:0/96', '::a00:0/104', '2001:db8::/32', 'fe80::/10', '::ffff:c000:200/120', '2001:db8::/128'].sort(),
      );
      valid('admin-api', 'InternalRanges', (await owner.get(`${b2()}/internal-ranges`)).json());
    });
    it('host bits set (v4, v6, mapped) → 400 validation_failed and the stored list is unchanged', async () => {
      await owner.put(`${b2()}/internal-ranges`, { cidrs: ['::ffff:a00:0/104'] });
      for (const cidrs of [['198.51.100.7/24'], ['2001:db8::1/32'], ['::ffff:a00:1/104'], ['::ffff:a00:0/104', '192.0.2.1/24']]) {
        const r = await owner.put(`${b2()}/internal-ranges`, { cidrs });
        expect([r.status, r.json().error], cidrs.join()).toEqual([400, 'validation_failed']);
      }
      expect((await owner.get(`${b2()}/internal-ranges`)).json()).toEqual({ cidrs: ['::ffff:a00:0/104'] });
    });
    it('a mapped range stored before the fix is used as is: GET canonical, collect 202 and correct internal flag (no DB rewrite)', async () => {
      const s3 = await createSite(owner, { name: 'Site Legacy' });
      await db.admin(`insert into trackmaru.internal_ranges(site_id, cidr) values ($1, '::ffff:10.0.0.0/104'::cidr)`, [s3.site.site_id]);
      const g = await owner.get(`/api/v1/sites/${s3.site.site_id}/internal-ranges`);
      valid('admin-api', 'InternalRanges', g.json());
      expect(g.json()).toEqual({ cidrs: ['::ffff:a00:0/104'] });
      const [a, b] = [randomUUID(), randomUUID()];
      expect((await collect2(s3, '10.9.9.9', a)).status).toBe(202);
      expect((await collect2(s3, '198.51.100.9', b)).status).toBe(202);
      expect([await internal2(s3, a), await internal2(s3, b)]).toEqual([true, false]);
      const raw = await db.admin('select cidr::text as c from trackmaru.internal_ranges where site_id = $1', [s3.site.site_id]);
      expect(raw.rows).toEqual([{ c: '::ffff:10.0.0.0/104' }]);
      expect(srv.logs.join('\n')).not.toContain('internal_range_invalid');
    });
  });

  describe('custom prop keys', () => {
    const custom = async (attrs: Record<string, unknown>) => {
      const id = randomUUID();
      const r = await srv.req('POST', '/api/v1/collect', {
        headers: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://site-one.example', 'user-agent': fx1.batches![0]!.delivery.agent },
        body: envelope(site.key.public_key, Date.parse(NOW), [{
          id, type: 'custom', ts: Date.parse(NOW), anon: randomUUID(), idp: 'persistent', sess: randomUUID(), page: randomUUID(), seq: 1, path: '/',
          props: { name: 'signup', attrs },
        }]),
      });
      expect(r.status).toBe(202);
      const [row] = (await db.admin('select props from trackmaru.events where site_id = $1 and event_id = $2', [sid, id])).rows as { props: { attrs: Record<string, unknown> } }[];
      return row?.props.attrs;
    };
    it('POST → 201 CustomPropKey; GET lists (viewer too); duplicate → 409; forbidden key → 400 forbidden_prop_key', async () => {
      const r = await owner.post(`${base()}/custom-prop-keys`, { key: 'plan', type: 'slug' });
      expect(r.status).toBe(201);
      valid('admin-api', 'CustomPropKey', r.json());
      expect(r.json()).toMatchObject({ key: 'plan', type: 'slug' });
      const list = await viewer.get(`${base()}/custom-prop-keys`);
      valid('admin-api', 'CustomPropKeyList', list.json());
      expect(list.json().keys.map((k: { key: string }) => k.key)).toEqual(['plan']);
      expect((await owner.post(`${base()}/custom-prop-keys`, { key: 'plan', type: 'number' })).status).toBe(409);
      for (const key of ['email', 'user_email', 'plan_name']) {
        const f = await owner.post(`${base()}/custom-prop-keys`, { key, type: 'slug' });
        expect([f.status, f.json().error], key).toEqual([400, 'forbidden_prop_key']);
      }
      expect((await viewer.post(`${base()}/custom-prop-keys`, { key: 'tier', type: 'slug' })).status).toBe(403);
    });
    it('collect stores only registered keys, and stops right after DELETE (204; unknown key → 404)', async () => {
      expect(await custom({ plan: 'basic', tier: 'gold' })).toEqual({ plan: 'basic' });
      expect((await owner.del(`${base()}/custom-prop-keys/plan`)).status).toBe(204);
      expect(await custom({ plan: 'basic' })).toEqual({});
      expect((await owner.del(`${base()}/custom-prop-keys/plan`)).status).toBe(404);
      expect((await owner.del(`${base()}/custom-prop-keys/NOT_A_KEY`)).status).toBe(404);
    });
    it('changes are in config history (entity custom_prop_keys)', async () => {
      expect((await history('custom_prop_keys')).map((h) => h.action).sort()).toEqual(['create', 'delete']); // same timestamp: no tie order
    });
  });

  describe('annotations and automatic config_change', () => {
    it('POST → 201 manual Annotation with created_by = the owner; viewer → 403', async () => {
      const me = (await owner.get('/api/v1/auth/me')).json().user.user_id;
      const r = await owner.post(`${base()}/annotations`, { at: '2026-11-24T12:00:00Z', text: 'Launched pricing page' });
      expect(r.status).toBe(201);
      valid('query-api', 'Annotation', r.json());
      expect(r.json()).toMatchObject({ kind: 'manual', at: '2026-11-24T12:00:00.000Z', text: 'Launched pricing page', created_by: me });
      expect((await viewer.post(`${base()}/annotations`, { at: NOW, text: 'x' })).status).toBe(403);
      expect((await owner.post(`${base()}/annotations`, { at: NOW, text: '' })).status).toBe(400);
    });
    it('DELETE: manual → 204; automatic → 409 conflict; unknown → 404', async () => {
      const id = (await owner.post(`${base()}/annotations`, { at: NOW, text: 'temp' })).json().annotation_id;
      expect((await owner.del(`${base()}/annotations/${id}`)).status).toBe(204);
      expect((await owner.del(`${base()}/annotations/${id}`)).status).toBe(404);
      const [auto] = (await db.admin(`select annotation_id from trackmaru.annotations where site_id = $1 and kind = 'config_change' limit 1`, [sid])).rows;
      expect((await owner.del(`${base()}/annotations/${auto?.annotation_id}`)).status).toBe(409);
    });
    it('time zone change and key rotation create config_change annotations; renaming does not', async () => {
      const ids = async () => (await db.admin('select annotation_id from trackmaru.annotations where site_id = $1', [sid])).rows.map((r) => r.annotation_id as string);
      const before = new Set(await ids());
      await owner.patch(base(), { name: 'Renamed only' });
      expect((await ids()).length).toBe(before.size);
      await owner.patch(base(), { timezone: 'Asia/Seoul' });
      const r = await owner.post(`${base()}/keys`, { revoke_key_id: null });
      expect(r.status).toBe(201);
      const added = (await db.admin('select kind, text, created_by from trackmaru.annotations where site_id = $1 and not (annotation_id = any($2::uuid[]))', [sid, [...before]])).rows;
      const texts = added.map((a) => [a.kind, a.text, a.created_by]).sort();
      expect(texts).toEqual([['config_change', 'Site key added', null], ['config_change', 'Time zone changed to Asia/Seoul', null]]);
      expect(JSON.stringify(texts)).not.toMatch(/pk_[0-9A-Za-z]{24}/);
    });
  });

  describe('config history', () => {
    it('GET → ConfigHistory newest first, owner only, no secrets', async () => {
      expect((await viewer.get(`${base()}/config-history`)).status).toBe(403);
      const r = await owner.get(`${base()}/config-history`);
      expect(r.status).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      valid('admin-api', 'ConfigHistory', r.json());
      const ats = r.json().changes.map((c: { at: string }) => c.at);
      expect([...ats].sort().reverse()).toEqual(ats);
      expect(r.json().changes.map((c: { entity: string }) => c.entity)).toEqual(expect.arrayContaining(['site', 'goal', 'path_rules', 'internal_ranges', 'custom_prop_keys', 'keys']));
      expect(r.text).not.toMatch(/pk_[0-9A-Za-z]{24}/);
    });
  });

  it('I-AUTH-06 tenant isolation: a non-member gets the same 404 on every M2-05 route; so does a missing site', async () => {
    const stranger = await addMember(owner, (await createSite(owner, { name: 'Other' })).site.site_id, 'stranger_one', 'owner');
    const g = randomUUID();
    const routes = (id: string) => [
      ['GET', `/api/v1/sites/${id}/goals`, undefined], ['POST', `/api/v1/sites/${id}/goals`, goalBody],
      ['PATCH', `/api/v1/sites/${id}/goals/${g}`, { name: 'x' }], ['DELETE', `/api/v1/sites/${id}/goals/${g}`, undefined],
      ['GET', `/api/v1/sites/${id}/path-rules`, undefined], ['PUT', `/api/v1/sites/${id}/path-rules`, { rules: [] }],
      ['GET', `/api/v1/sites/${id}/internal-ranges`, undefined], ['PUT', `/api/v1/sites/${id}/internal-ranges`, { cidrs: [] }],
      ['GET', `/api/v1/sites/${id}/custom-prop-keys`, undefined], ['POST', `/api/v1/sites/${id}/custom-prop-keys`, { key: 'k', type: 'slug' }],
      ['DELETE', `/api/v1/sites/${id}/custom-prop-keys/k`, undefined], ['GET', `/api/v1/sites/${id}/config-history`, undefined],
      ['POST', `/api/v1/sites/${id}/annotations`, { at: NOW, text: 'x' }], ['DELETE', `/api/v1/sites/${id}/annotations/${g}`, undefined],
    ] as const;
    const seen = new Set<string>();
    for (const id of [sid, '00000000-0000-4000-8000-00000000dead', 'NOT-A-UUID']) {
      for (const [m, p, b] of routes(id)) {
        const r = await stranger.call(m, p, b);
        expect(r.status, `${m} ${p}`).toBe(404);
        seen.add(`${r.status} ${r.text} ${r.headers['content-type']}`);
      }
    }
    expect([...seen]).toHaveLength(1);
  });
});
