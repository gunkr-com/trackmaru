// M1-04 site management: I-AUTH-05..10 (roles, tenant isolation, key rotation, storage id, origins, members,
// install status, config history) on real HTTP + PostgreSQL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { Client, PASSWORD, addMember, createSite, loginAs, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { dumpDb, envelope, loadFixture } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const valid = (def: string, body: unknown) => {
  const v = validator('admin-api', def);
  const ok = v(body);
  if (!ok) throw new Error(`${def} invalid: ${JSON.stringify(v.errors)}`);
  return ok;
};

describe('sites, keys, origins, members (M1-04)', () => {
  const fx1 = loadFixture('FX-01');
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  let site: Awaited<ReturnType<typeof createSite>>;
  let sid: string;

  const collect = (key: string, origin = 'https://site-one.example', id = '00000000-0000-4000-8000-000000000101') =>
    srv.req('POST', '/api/v1/collect', {
      headers: { 'content-type': 'text/plain;charset=UTF-8', origin, 'user-agent': fx1.batches![0]!.delivery.agent },
      body: envelope(key, Date.parse('2026-11-25T00:00:00Z'), [{ ...fx1.batches![0]!.events[0], id, ts: Date.parse('2026-11-25T00:00:00Z') }]),
    });

  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db);
    owner = await setupOwner(srv, db);
    site = await createSite(owner);
    sid = site.site.site_id;
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  it('POST /sites → 201 SiteCreated with the first key; creator is owner', async () => {
    valid('SiteCreated', site);
    expect(site.site).toMatchObject({ name: 'Site One', timezone: 'America/Los_Angeles', origins: ['https://site-one.example'], role: 'owner', retention_days: 395 });
    expect(site.site.site_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(site.key.public_key).toMatch(/^pk_[0-9A-Za-z]{24}$/);
  });
  it('rejects an unknown time zone and an origin with a path (400 validation_failed)', async () => {
    const tz = await owner.post('/api/v1/sites', { name: 'x', timezone: 'Mars/Olympus_Mons', origins: [] });
    expect(tz.status).toBe(400);
    expect(tz.json().error).toBe('validation_failed');
    const o = await owner.post('/api/v1/sites', { name: 'x', timezone: 'UTC', origins: ['https://a.example/path'] });
    expect(o.status).toBe(400);
  });
  it('GET /sites lists only memberships; GET /sites/{id} is a SiteDetail', async () => {
    const l = await owner.get('/api/v1/sites');
    valid('SiteList', l.json());
    expect(l.json().sites.map((s: { site_id: string }) => s.site_id)).toEqual([sid]);
    const d = await owner.get(`/api/v1/sites/${sid}`);
    valid('SiteDetail', d.json());
  });
  it('PATCH name / timezone / respect_signals / query_allow; forbidden query key → 400 forbidden_prop_key', async () => {
    const r = await owner.patch(`/api/v1/sites/${sid}`, { name: 'Renamed', timezone: 'Asia/Seoul', settings: { respect_signals: false, query_allow: ['utm_id'] } });
    expect(r.status).toBe(200);
    valid('SiteDetail', r.json());
    expect(r.json()).toMatchObject({ name: 'Renamed', timezone: 'Asia/Seoul', settings: { respect_signals: false, query_allow: ['utm_id'] } });
    const bad = await owner.patch(`/api/v1/sites/${sid}`, { settings: { respect_signals: true, query_allow: ['email'] } });
    expect(bad.status).toBe(400);
    expect(bad.json().error).toBe('forbidden_prop_key');
    const seg = await owner.patch(`/api/v1/sites/${sid}`, { settings: { respect_signals: true, query_allow: ['session_id'] } });
    expect(seg.json().error).toBe('forbidden_prop_key');
    await owner.patch(`/api/v1/sites/${sid}`, { name: 'Site One', timezone: 'America/Los_Angeles', settings: { respect_signals: true, query_allow: [] } });
  });
  it('FX-12: authenticated PATCH with valid token + Origin but text/plain body → 400 validation_failed', async () => {
    const r = await owner.patch(`/api/v1/sites/${sid}`, '{"name":"x"}', { 'content-type': 'text/plain' });
    expect(r.status).toBe(400);
    expect(r.json()).toEqual({ error: 'validation_failed' });
  });
  it('FX-12: missing X-CSRF-Token on PATCH → 403 csrf', async () => {
    const r = await srv.req('PATCH', `/api/v1/sites/${sid}`, {
      headers: { origin: 'http://localhost:8787', cookie: `tm_session=${owner.cookie}`, 'content-type': 'application/json' }, body: '{"name":"x"}',
    });
    expect(r.status).toBe(403);
  });
  it('I-AUTH-07/07a key rotation: new key works, revoked key → 403 at once, site_id (storage id) unchanged', async () => {
    expect((await collect(site.key.public_key)).status).toBe(202);
    const r = await owner.post(`/api/v1/sites/${sid}/keys`, { revoke_key_id: site.key.key_id });
    expect(r.status).toBe(201);
    valid('SiteKey', r.json());
    expect((await collect(site.key.public_key, undefined, '00000000-0000-4000-8000-000000000102')).status).toBe(403);
    expect((await collect(r.json().public_key, undefined, '00000000-0000-4000-8000-000000000103')).status).toBe(202);
    const d = (await owner.get(`/api/v1/sites/${sid}`)).json();
    expect(d.site_id).toBe(sid);
    expect(d.keys.find((k: { key_id: string }) => k.key_id === site.key.key_id)).toMatchObject({ active: false });
    const unknown = await owner.post(`/api/v1/sites/${sid}/keys`, { revoke_key_id: '00000000-0000-4000-8000-0000000000ff' });
    expect(unknown.status).toBe(404);
    site.key = r.json();
  });
  it('PUT origins replaces the allow-list used by collect', async () => {
    const r = await owner.put(`/api/v1/sites/${sid}/origins`, { origins: ['https://site-one.example', 'https://www.site-one.example'] });
    expect(r.status).toBe(200);
    valid('SiteDetail', r.json());
    expect((await collect(site.key.public_key, 'https://www.site-one.example', '00000000-0000-4000-8000-000000000104')).status).toBe(202);
    await owner.put(`/api/v1/sites/${sid}/origins`, { origins: ['https://site-one.example'] });
    expect((await collect(site.key.public_key, 'https://www.site-one.example', '00000000-0000-4000-8000-000000000105')).status).toBe(403);
  });
  it('install-status: receiving after accepted events; waiting / rejected on a fresh site', async () => {
    const s = await owner.get(`/api/v1/sites/${sid}/install-status`);
    valid('InstallStatus', s.json());
    expect(s.json().state).toBe('receiving');
    expect(s.json().recent_rejections.origin_denied).toBeGreaterThanOrEqual(1);
    const fresh = await createSite(owner, { name: 'Fresh' });
    expect((await owner.get(`/api/v1/sites/${fresh.site.site_id}/install-status`)).json()).toMatchObject({ state: 'waiting', last_received_at: null });
    await collect(fresh.key.public_key, 'https://evil.example', '00000000-0000-4000-8000-000000000106');
    expect((await owner.get(`/api/v1/sites/${fresh.site.site_id}/install-status`)).json().state).toBe('rejected');
  });

  describe('members and roles (I-AUTH-05, 09)', () => {
    let viewer: Client;
    it('invite → accept-invite (pre-session) → viewer session with membership', async () => {
      viewer = await addMember(owner, sid, 'viewer_one', 'viewer');
      const me = (await viewer.get('/api/v1/auth/me')).json();
      expect(me.memberships).toEqual([{ site_id: sid, role: 'viewer' }]);
      const list = await owner.get(`/api/v1/sites/${sid}/members`);
      valid('MemberList', list.json());
      expect(list.json().members.map((m: { login: string; role: string; pending: boolean }) => [m.login, m.role, m.pending]).sort()).toEqual([
        ['owner_one', 'owner', false], ['viewer_one', 'viewer', false],
      ]);
    });
    it('a pending invite shows pending:true; the token works once and expires after 7 days', async () => {
      const inv = await owner.post(`/api/v1/sites/${sid}/members`, { login: 'pending_one', role: 'viewer' });
      valid('MemberInvited', inv.json());
      const list = (await owner.get(`/api/v1/sites/${sid}/members`)).json();
      expect(list.members.find((m: { login: string }) => m.login === 'pending_one')).toMatchObject({ pending: true });
      srv.setNow(Date.parse('2026-11-25T00:00:00Z') + 8 * 86_400_000);
      try {
        const late = await new Client(srv).post('/api/v1/auth/accept-invite', { invite_token: inv.json().invite_token, password: PASSWORD });
        expect(late.status).toBe(401);
      } finally {
        srv.setNow('2026-11-25T00:00:00Z');
      }
      const inv2 = await owner.post(`/api/v1/sites/${sid}/members`, { login: 'second_one', role: 'viewer' });
      const ok = await new Client(srv).post('/api/v1/auth/accept-invite', { invite_token: inv2.json().invite_token, password: PASSWORD });
      expect(ok.status).toBe(200);
      const reuse = await new Client(srv).post('/api/v1/auth/accept-invite', { invite_token: inv2.json().invite_token, password: PASSWORD });
      expect(reuse.status).toBe(401);
      expect((await owner.post(`/api/v1/sites/${sid}/members`, { login: 'viewer_one', role: 'viewer' })).status).toBe(409);
    });
    it('viewer reads site data but owner-only routes → 403 forbidden', async () => {
      expect((await viewer.get(`/api/v1/sites/${sid}`)).status).toBe(200);
      expect((await viewer.get(`/api/v1/sites/${sid}/install-status`)).status).toBe(200);
      for (const [m, p, b] of [
        ['PATCH', `/api/v1/sites/${sid}`, { name: 'v' }], ['POST', `/api/v1/sites/${sid}/keys`, { revoke_key_id: null }],
        ['PUT', `/api/v1/sites/${sid}/origins`, { origins: [] }], ['GET', `/api/v1/sites/${sid}/members`, undefined],
        ['POST', `/api/v1/sites/${sid}/members`, { login: 'x_y_z', role: 'viewer' }],
      ] as const) {
        const r = await viewer.call(m, p, b);
        expect(r.status, `${m} ${p}`).toBe(403);
        expect(r.json()).toEqual({ error: 'forbidden' });
      }
    });
    it('the last owner cannot be demoted or removed (409 conflict); after promoting another owner it can', async () => {
      const ownerId = (await owner.get('/api/v1/auth/me')).json().user.user_id;
      const viewerId = (await viewer.get('/api/v1/auth/me')).json().user.user_id;
      expect((await owner.patch(`/api/v1/sites/${sid}/members/${ownerId}`, { role: 'viewer' })).status).toBe(409);
      expect((await owner.del(`/api/v1/sites/${sid}/members/${ownerId}`)).status).toBe(409);
      const p = await owner.patch(`/api/v1/sites/${sid}/members/${viewerId}`, { role: 'owner' });
      expect(p.status).toBe(200);
      valid('MemberList', p.json());
      expect((await owner.patch(`/api/v1/sites/${sid}/members/${viewerId}`, { role: 'viewer' })).status).toBe(200);
      const d = await owner.del(`/api/v1/sites/${sid}/members/${viewerId}`);
      expect(d.status).toBe(204);
      expect((await viewer.get(`/api/v1/sites/${sid}`)).status).toBe(404);
    });
  });

  it('I-AUTH-06 tenant isolation: a non-member gets the same 404 on every M1 site route; so does a missing site', async () => {
    const stranger = await addMember(owner, (await createSite(owner, { name: 'Other' })).site.site_id, 'stranger_one', 'owner');
    const missing = '00000000-0000-4000-8000-00000000dead';
    const routes = (id: string) =>
      [
        ['GET', `/api/v1/sites/${id}`, undefined], ['PATCH', `/api/v1/sites/${id}`, { name: 'x' }],
        ['POST', `/api/v1/sites/${id}/keys`, { revoke_key_id: null }], ['PUT', `/api/v1/sites/${id}/origins`, { origins: [] }],
        ['GET', `/api/v1/sites/${id}/install-status`, undefined], ['GET', `/api/v1/sites/${id}/members`, undefined],
        ['POST', `/api/v1/sites/${id}/members`, { login: 'a_b_c', role: 'viewer' }],
        ['PATCH', `/api/v1/sites/${id}/members/00000000-0000-4000-8000-000000000001`, { role: 'viewer' }],
        ['DELETE', `/api/v1/sites/${id}/members/00000000-0000-4000-8000-000000000001`, undefined],
        ['GET', `/api/v1/sites/${id}/overview?from=2026-11-20&to=2026-11-20`, undefined],
      ] as const;
    const seen = new Set<string>();
    for (const id of [sid, missing, 'NOT-A-UUID']) {
      for (const [m, p, b] of routes(id)) {
        const r = await stranger.call(m, p, b);
        expect(r.status, `${m} ${p}`).toBe(404);
        seen.add(`${r.status} ${r.text} ${r.headers['content-type']}`);
      }
    }
    expect([...seen]).toHaveLength(1);
  });

  it('API-m02: auth / site-admin GET responses (success and error) carry Cache-Control: no-store', async () => {
    const paths = ['/api/v1/auth/state', '/api/v1/auth/me', '/api/v1/sites', `/api/v1/sites/${sid}`, `/api/v1/sites/${sid}/install-status`, `/api/v1/sites/${sid}/members`];
    for (const p of paths) {
      const r = await owner.get(p);
      expect(r.status, p).toBe(200);
      expect(r.headers['cache-control'], p).toBe('no-store');
    }
    const missing = await owner.get('/api/v1/sites/00000000-0000-4000-8000-00000000dead/install-status');
    expect([missing.status, missing.headers['cache-control']]).toEqual([404, 'no-store']);
    const anon = await new Client(srv).get('/api/v1/sites');
    expect([anon.status, anon.headers['cache-control']]).toEqual([401, 'no-store']);
  });

  it('API-m03: concurrent invites of the same new login → consistent 201s, one account, no 500', async () => {
    const other = await createSite(owner, { name: 'Race B' });
    const rs = await Promise.all([
      ...Array.from({ length: 4 }, () => owner.post(`/api/v1/sites/${sid}/members`, { login: 'race_new', role: 'viewer' })),
      ...Array.from({ length: 4 }, () => owner.post(`/api/v1/sites/${other.site.site_id}/members`, { login: 'race_new', role: 'viewer' })),
    ]);
    expect(rs.map((r) => r.status)).toEqual(Array(8).fill(201));
    const ids = new Set(rs.map((r) => r.json().user_id));
    expect(ids.size).toBe(1);
    const users = await db.admin(`select user_id::text, password_hash from trackmaru.users where login = 'race_new'`);
    expect(users.rows).toEqual([{ user_id: [...ids][0], password_hash: null }]);
    const pending = await db.admin(
      `select site_id::text, count(*)::int as n from trackmaru.site_invites where user_id = $1 and accepted_at is null group by site_id order by site_id`,
      [[...ids][0]],
    );
    expect(pending.rows.map((r) => r.n)).toEqual([1, 1]);
  });

  it('API-m03: concurrent invites never overwrite an existing account (password kept)', async () => {
    const before = await db.admin(`select password_hash from trackmaru.users where login = 'owner_one'`);
    const other = await createSite(owner, { name: 'Race C' });
    const holder = await createSite(owner, { name: 'Race D' });
    await addMember(owner, holder.site.site_id, 'race_existing', 'viewer');
    const hash = (await db.admin(`select password_hash from trackmaru.users where login = 'race_existing'`)).rows[0]?.password_hash;
    expect(typeof hash === 'string' && hash.length > 0).toBe(true);
    const rs = await Promise.all(Array.from({ length: 4 }, () => owner.post(`/api/v1/sites/${other.site.site_id}/members`, { login: 'race_existing', role: 'viewer' })));
    expect(rs.map((r) => r.status)).toEqual(Array(4).fill(201));
    expect((await db.admin(`select password_hash from trackmaru.users where login = 'race_existing'`)).rows[0]?.password_hash).toBe(hash);
    expect((await db.admin(`select password_hash from trackmaru.users where login = 'owner_one'`)).rows).toEqual(before.rows);
  });

  it('config changes are recorded without secrets', async () => {
    const r = await db.admin(`select entity, action, summary from trackmaru.site_config_history where site_id = $1 order by at`, [sid]);
    expect(r.rows.map((x) => x.entity)).toEqual(expect.arrayContaining(['site', 'settings', 'keys', 'origins', 'members']));
    const dump = await dumpDb(db);
    expect(dump).not.toContain(PASSWORD);
    expect(r.rows.map((x) => x.summary).join()).not.toMatch(/pk_[0-9A-Za-z]{24}/);
  });
});

// INST-01 (parent t1tw): InstallStatus says "rejections ... in the last 24 h". The count and the state must use an exact
// rolling 24 h window ending at the server clock, not site-local day counters (a reject 25–48 h old must not count).
describe('INST-01 install-status uses an exact rolling 24 h window', () => {
  const fx1 = loadFixture('FX-01');
  const T = Date.parse('2026-11-25T12:00:00Z');
  const H = 3_600_000;
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { now: '2026-11-25T12:00:00Z' });
    owner = await setupOwner(srv, db);
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  // A batch from a foreign Origin → 403 origin_denied, attributed to the key's site at the server clock `at`.
  const rejectAt = async (key: string, at: number) => {
    srv.setNow(at);
    const r = await srv.req('POST', '/api/v1/collect', {
      headers: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://evil.example', 'user-agent': fx1.batches![0]!.delivery.agent },
      body: envelope(key, at, [{ ...fx1.batches![0]!.events[0], ts: at }]),
    });
    expect(r.status).toBe(403);
  };
  const statusAt = async (siteId: string, at: number) => {
    srv.setNow(at);
    const r = await owner.get(`/api/v1/sites/${siteId}/install-status`);
    expect(r.status).toBe(200);
    valid('InstallStatus', r.json());
    return r.json() as { state: string; last_received_at: string | null; recent_rejections: Record<string, number> };
  };
  const total = (s: { recent_rejections: Record<string, number> }) => Object.values(s.recent_rejections).reduce((a, b) => a + b, 0);

  it('a reject 25 h ago and nothing since → waiting with 0 recent rejections (same site-local day as now − 24 h)', async () => {
    srv.setNow(T);
    const s = await createSite(owner, { name: 'Rolling UTC', timezone: 'UTC' });
    await rejectAt(s.key.public_key, T - 25 * H);
    const st = await statusAt(s.site.site_id, T);
    expect(st).toMatchObject({ state: 'waiting', last_received_at: null });
    expect(total(st)).toBe(0);
  });
  it('a reject 23 h ago → rejected with exactly that rejection counted', async () => {
    srv.setNow(T);
    const s = await createSite(owner, { name: 'Recent UTC', timezone: 'UTC' });
    await rejectAt(s.key.public_key, T - 25 * H);
    await rejectAt(s.key.public_key, T - 23 * H);
    const st = await statusAt(s.site.site_id, T);
    expect(st.state).toBe('rejected');
    expect(st.recent_rejections).toMatchObject({ origin_denied: 1 });
    expect(total(st)).toBe(1);
  });
  it('boundary: a reject exactly 24 h ago counts, 24 h + 1 ms ago does not', async () => {
    srv.setNow(T);
    const at = await createSite(owner, { name: 'Edge in', timezone: 'UTC' });
    const past = await createSite(owner, { name: 'Edge out', timezone: 'UTC' });
    await rejectAt(at.key.public_key, T - 24 * H);
    await rejectAt(past.key.public_key, T - 24 * H - 1);
    const a = await statusAt(at.site.site_id, T);
    expect([a.state, a.recent_rejections.origin_denied]).toEqual(['rejected', 1]);
    const b = await statusAt(past.site.site_id, T);
    expect([b.state, total(b)]).toEqual(['waiting', 0]);
  });
  it('the window slides with the clock: the same reject drops out once it is older than 24 h', async () => {
    srv.setNow(T);
    const s = await createSite(owner, { name: 'Sliding', timezone: 'Asia/Seoul' });
    await rejectAt(s.key.public_key, T - 2 * H);
    expect((await statusAt(s.site.site_id, T)).state).toBe('rejected');
    srv.setNow(T + 22 * H);
    owner = await loginAs(srv, 'owner_one'); // the session idles out after 12 h
    expect((await statusAt(s.site.site_id, T + 22 * H)).state).toBe('rejected');
    const later = await statusAt(s.site.site_id, T + 22 * H + 1);
    expect([later.state, total(later)]).toEqual(['waiting', 0]);
  });
  it('DST fall-back (America/Los_Angeles, 2026-11-01): 24 h + 1 min ago excluded, 23 h 59 min ago included', async () => {
    const D = Date.parse('2026-11-01T20:00:00Z'); // 12:00 PST, after the 09:00Z fall-back; D − 24 h = 2026-10-31 13:00 PDT
    srv.setNow(D);
    const s = await createSite(owner, { name: 'DST', timezone: 'America/Los_Angeles' });
    await rejectAt(s.key.public_key, D - 24 * H - 60_000); // 12:59 PDT on 2026-10-31 (same local day as D − 24 h)
    const before = await statusAt(s.site.site_id, D);
    expect([before.state, total(before)]).toEqual(['waiting', 0]);
    await rejectAt(s.key.public_key, D - 24 * H + 60_000);
    const after = await statusAt(s.site.site_id, D);
    expect([after.state, after.recent_rejections.origin_denied]).toEqual(['rejected', 1]);
  });
  it('the site-local day counters (data quality) are still kept unchanged', async () => {
    srv.setNow(T);
    const s = await createSite(owner, { name: 'Daily', timezone: 'UTC' });
    await rejectAt(s.key.public_key, T - 25 * H);
    await rejectAt(s.key.public_key, T - 1 * H);
    const r = await db.admin(
      `select day::text as day, n::int as n from trackmaru.ingest_rejections where site_id = $1 and reason = 'origin_denied' order by day`,
      [s.site.site_id],
    );
    expect(r.rows).toEqual([{ day: '2026-11-24', n: 1 }, { day: '2026-11-25', n: 1 }]);
  });
});

describe('logins of invited users', () => {
  let db: TestDb;
  let srv: TestServer;
  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db);
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });
  it('an invited user who accepted can log in; an existing user accepts by proving the password', async () => {
    const owner = await setupOwner(srv, db);
    const a = await createSite(owner);
    await addMember(owner, a.site.site_id, 'viewer_two', 'viewer');
    await loginAs(srv, 'viewer_two');
    const b = await createSite(owner, { name: 'B' });
    const inv = await owner.post(`/api/v1/sites/${b.site.site_id}/members`, { login: 'viewer_two', role: 'viewer' });
    const wrong = await new Client(srv).post('/api/v1/auth/accept-invite', { invite_token: inv.json().invite_token, password: 'not the password!' });
    expect(wrong.status).toBe(401);
    const ok = await new Client(srv).post('/api/v1/auth/accept-invite', { invite_token: inv.json().invite_token, password: PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.json().memberships).toHaveLength(2);
  });
});
