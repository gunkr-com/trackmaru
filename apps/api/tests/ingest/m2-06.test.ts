// M2-06 (ADR-008, stage 'M2' only) on real HTTP + PostgreSQL. I-ANOM-02 site daily quota: event attempts counted at
// step 8, conditional atomic upsert, refused batch adds nothing, 429 quota_exceeded + Retry-After to the next
// site-local midnight (DST 23/25 h), shared across keys, per-site isolation, one warning per site-day. I-ANOM-01
// suspicious: memory-only HMAC(site+peer) per minute, only the events past the threshold get flags 'suspicious',
// stored, is_bot untouched. The default M1 app keeps the M1 collect behaviour. Peer addresses appear nowhere.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../support/db.ts';
import { dumpDb, envelope, seedSite, type SeededSite } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const ORIGIN = 'https://site-one.example';
const AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const pv = (ts: number, extra: Record<string, unknown> = {}) => ({
  id: randomUUID(), type: 'pageview', ts, anon: randomUUID(), idp: 'persistent', sess: randomUUID(), page: randomUUID(), seq: 1, path: '/',
  props: { q: {}, ref: null, nav: 'initial', vw: 'lg' }, ...extra,
});
const send = (srv: TestServer, key: string, events: unknown[], peer = '192.0.2.10') =>
  srv.req('POST', '/api/v1/collect', {
    headers: { 'content-type': 'text/plain;charset=UTF-8', origin: ORIGIN, 'user-agent': AGENT, 'x-forwarded-for': peer },
    body: envelope(key, srv.deps.clock.now().getTime(), events), // sent_at = server clock, so no skew correction
  });
const usage = async (db: TestDb, siteId: string) =>
  (await db.admin('select day::text as day, n::int as n from trackmaru.site_daily_usage where site_id = $1 order by day', [siteId])).rows;
const reason = async (db: TestDb, table: 'ingest_rejections' | 'ingest_rejection_window', siteId: string, r: string) =>
  Number((await db.admin(`select coalesce(sum(n), 0)::int as n from trackmaru.${table} where site_id = $1 and reason = $2`, [siteId, r])).rows[0]?.n);

describe('I-ANOM-02 site daily quota (stage M2)', () => {
  const NOW = Date.parse('2026-11-25T03:00:00Z'); // 12:00 in Asia/Seoul → next local midnight 15:00Z
  let db: TestDb;
  let srv: TestServer;
  const site = (tz = 'Asia/Seoul'): Promise<SeededSite> => seedSite(db, { tz, origins: [ORIGIN] });
  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { stage: 'M2', now: '2026-11-25T03:00:00Z', limits: { quotaSiteDaily: 5 } });
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  it('accepts up to the cap; the batch that would cross it → 429 quota_exceeded + Retry-After, CORS like other post-check 429s, nothing added', async () => {
    srv.setNow(NOW);
    const a = await site();
    expect((await send(srv, a.key, [pv(NOW), pv(NOW)])).status).toBe(202);
    expect((await send(srv, a.key, [pv(NOW), pv(NOW)])).status).toBe(202);
    const r = await send(srv, a.key, [pv(NOW), pv(NOW)]);
    expect([r.status, r.json()]).toEqual([429, { error: 'quota_exceeded' }]);
    expect(r.headers['retry-after']).toBe('43200');
    expect(r.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(r.headers['access-control-allow-credentials']).toBeUndefined();
    expect(await usage(db, a.siteId)).toEqual([{ day: '2026-11-25', n: 4 }]);
    expect((await send(srv, a.key, [pv(NOW)])).status).toBe(202); // 4 + 1 = 5 fits exactly
    expect((await send(srv, a.key, [pv(NOW)])).status).toBe(429);
    expect(await usage(db, a.siteId)).toEqual([{ day: '2026-11-25', n: 5 }]);
    // recorded like every other rejection: receive-day counter and the rolling install-status window
    expect(await reason(db, 'ingest_rejections', a.siteId, 'quota_exceeded')).toBe(2);
    expect(await reason(db, 'ingest_rejection_window', a.siteId, 'quota_exceeded')).toBe(2);
    const stored = (await db.admin('select count(*)::int as n from trackmaru.events where site_id = $1', [a.siteId])).rows[0]?.n;
    expect(stored).toBe(5);
  });
  it('usage counts attempts at step 8: resends and later-invalid events consume quota (not stored volume)', async () => {
    srv.setNow(NOW);
    const b = await site();
    const e = pv(NOW);
    const bad = pv(NOW, { zzz: 1 });
    expect((await send(srv, b.key, [e, bad])).json()).toMatchObject({ accepted: 1, rejected: [{ i: 1, reason: 'unknown_field' }] });
    expect((await send(srv, b.key, [e])).status).toBe(202); // resend of the same id
    expect(await usage(db, b.siteId)).toEqual([{ day: '2026-11-25', n: 3 }]);
    expect((await db.admin('select count(*)::int as n from trackmaru.events where site_id = $1', [b.siteId])).rows[0]?.n).toBe(1);
  });
  it('one warning log per site and site-local day (site id only, no peer, HMAC or salt)', async () => {
    srv.setNow(NOW);
    const c = await site();
    srv.logs.length = 0;
    await send(srv, c.key, [pv(NOW), pv(NOW), pv(NOW), pv(NOW), pv(NOW)], '198.51.100.23');
    for (let i = 0; i < 3; i++) expect((await send(srv, c.key, [pv(NOW)], '198.51.100.23')).status).toBe(429);
    const warns = srv.logs.filter((l) => l.includes('site_quota_exceeded'));
    expect(warns).toHaveLength(1);
    expect(JSON.parse(warns[0]!)).toMatchObject({ event: 'site_quota_exceeded', site_id: c.siteId });
    expect(srv.logs.join('\n')).not.toContain('198.51.100.23');
  });
  it('the cap is per site and shared by all of its keys; other sites are not affected', async () => {
    srv.setNow(NOW);
    const d = await site();
    const other = await site();
    expect((await send(srv, d.key, [pv(NOW), pv(NOW), pv(NOW), pv(NOW), pv(NOW)])).status).toBe(202);
    const key2 = `pk_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
    await db.admin('insert into trackmaru.site_keys(key_id, site_id, public_key) values ($1, $2, $3)', [randomUUID(), d.siteId, key2]);
    expect((await send(srv, key2, [pv(NOW)])).status).toBe(429);
    expect((await send(srv, other.key, [pv(NOW), pv(NOW)])).status).toBe(202);
  });
  it('a new site-local day starts from zero', async () => {
    srv.setNow(NOW);
    const e = await site();
    await send(srv, e.key, [pv(NOW), pv(NOW), pv(NOW), pv(NOW), pv(NOW)]);
    expect((await send(srv, e.key, [pv(NOW)])).status).toBe(429);
    const next = Date.parse('2026-11-25T15:00:00Z'); // 00:00 on 2026-11-26 in Seoul
    srv.setNow(next);
    expect((await send(srv, e.key, [pv(next)])).status).toBe(202);
    expect(await usage(db, e.siteId)).toEqual([{ day: '2026-11-25', n: 5 }, { day: '2026-11-26', n: 1 }]);
  });
  it('concurrent requests never record usage over the cap', async () => {
    srv.setNow(NOW);
    const f = await site();
    const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => send(srv, f.key, [pv(NOW), pv(NOW)], `192.0.2.${100 + i}`)));
    expect(rs.map((r) => r.status).sort()).toEqual([202, 202, 429, 429, 429, 429]);
    expect(await usage(db, f.siteId)).toEqual([{ day: '2026-11-25', n: 4 }]);
  });
  it('a batch larger than the whole cap is refused without adding to the usage', async () => {
    srv.setNow(NOW);
    const g = await site();
    expect((await send(srv, g.key, Array.from({ length: 6 }, () => pv(NOW)))).status).toBe(429);
    expect(await usage(db, g.siteId)).toEqual([{ day: '2026-11-25', n: 0 }]); // row exists only for the warning flag
    expect((await send(srv, g.key, [pv(NOW), pv(NOW)])).status).toBe(202);
  });
  it('Retry-After on DST days: 25 h (fall back) and 23 h (spring forward) in America/Los_Angeles', async () => {
    const fall = Date.parse('2026-11-01T07:30:00Z'); // 00:30 PDT; next midnight 2026-11-02 00:00 PST = 08:00Z
    srv.setNow(fall);
    const h = await site('America/Los_Angeles');
    await send(srv, h.key, [pv(fall), pv(fall), pv(fall), pv(fall), pv(fall)]);
    expect((await send(srv, h.key, [pv(fall)])).headers['retry-after']).toBe(String(24.5 * 3600));
    const spring = Date.parse('2027-03-14T08:30:00Z'); // 00:30 PST; next midnight 2027-03-15 00:00 PDT = 07:00Z
    srv.setNow(spring);
    const i = await site('America/Los_Angeles');
    await send(srv, i.key, [pv(spring), pv(spring), pv(spring), pv(spring), pv(spring)]);
    expect((await send(srv, i.key, [pv(spring)])).headers['retry-after']).toBe(String(22.5 * 3600));
  });
  it('no peer address in any table after quota refusals', async () => {
    expect(await dumpDb(db)).not.toMatch(/198\.51\.100\.23|192\.0\.2\.10[0-5]?\b/);
  });
});

describe('I-ANOM-01 suspicious volume flag (stage M2)', () => {
  const NOW = Date.parse('2026-11-25T03:00:10Z');
  let db: TestDb;
  let srv: TestServer;
  let a: SeededSite;
  let b: SeededSite;
  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { stage: 'M2', now: '2026-11-25T03:00:10Z', limits: { suspiciousPeerEventsPerMin: 3 } });
    a = await seedSite(db, { tz: 'UTC', origins: [ORIGIN] });
    b = await seedSite(db, { tz: 'UTC', origins: [ORIGIN] });
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });
  const rowsOf = async (ids: string[]) =>
    (await db.admin('select event_id::text as id, flags, is_bot from trackmaru.events where event_id = any($1::uuid[])', [ids])).rows as { id: string; flags: string[]; is_bot: boolean }[];
  const flagsById = async (ids: string[]) => {
    const rows = await rowsOf(ids);
    return ids.map((id) => rows.find((r) => r.id === id)?.flags ?? null);
  };

  it('only the events past the per-minute threshold are flagged; they are stored and is_bot is untouched', async () => {
    srv.setNow(NOW);
    const first = [pv(NOW), pv(NOW)];
    const second = [pv(NOW), pv(NOW), pv(NOW)];
    expect((await send(srv, a.key, first, '198.51.100.40')).status).toBe(202);
    expect((await send(srv, a.key, second, '198.51.100.40')).status).toBe(202);
    expect(await flagsById([...first, ...second].map((e) => e.id))).toEqual([[], [], [], ['suspicious'], ['suspicious']]);
    expect((await rowsOf([...first, ...second].map((e) => e.id))).every((r) => r.is_bot === false)).toBe(true);
  });
  it('ordinals follow batch positions (attempts): an invalid event still takes its place in the count', async () => {
    srv.setNow(NOW + 60_000);
    const evs = [pv(NOW + 60_000), pv(NOW + 60_000), pv(NOW + 60_000, { zzz: 1 }), pv(NOW + 60_000)];
    expect((await send(srv, a.key, evs, '198.51.100.41')).json()).toMatchObject({ accepted: 3 });
    expect(await flagsById([evs[0]!.id, evs[1]!.id, evs[3]!.id])).toEqual([[], [], ['suspicious']]);
  });
  it('another peer, the same peer on another site, and the next minute start from zero', async () => {
    srv.setNow(NOW + 120_000);
    const t = NOW + 120_000;
    const p1 = [pv(t), pv(t), pv(t), pv(t)];
    await send(srv, a.key, p1, '198.51.100.42');
    const p2 = [pv(t), pv(t)];
    await send(srv, a.key, p2, '198.51.100.43');
    const p3 = [pv(t), pv(t)];
    await send(srv, b.key, p3, '198.51.100.42');
    expect(await flagsById(p1.map((e) => e.id))).toEqual([[], [], [], ['suspicious']]);
    expect(await flagsById([...p2, ...p3].map((e) => e.id))).toEqual([[], [], [], []]);
    srv.setNow(NOW + 180_000);
    const later = [pv(NOW + 180_000)];
    await send(srv, a.key, later, '198.51.100.42');
    expect(await flagsById([later[0]!.id])).toEqual([[]]);
  });
  it('flags keep the clock flag first: [clock_adjusted, suspicious]', async () => {
    srv.setNow(NOW + 240_000);
    const evs = [pv(NOW + 240_000), pv(NOW + 240_000), pv(NOW + 240_000), pv(Date.parse('2020-01-01T00:00:00Z'))];
    await send(srv, a.key, evs, '198.51.100.44');
    expect(await flagsById([evs[3]!.id])).toEqual([['clock_adjusted', 'suspicious']]);
  });
  it('no peer address in any table or log line', async () => {
    const dump = await dumpDb(db);
    const logs = srv.logs.join('\n');
    for (const p of ['198.51.100.40', '198.51.100.41', '198.51.100.42', '198.51.100.43', '198.51.100.44']) {
      expect(dump, p).not.toContain(p);
      expect(logs, p).not.toContain(p);
    }
  });
});

describe('an M1 app keeps the M1 collect behaviour (no quota, no suspicious flag)', () => {
  const NOW = Date.parse('2026-11-25T03:00:00Z');
  let db: TestDb;
  let srv: TestServer;
  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { stage: 'M1', now: '2026-11-25T03:00:00Z', limits: { quotaSiteDaily: 2, suspiciousPeerEventsPerMin: 1 } });
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });
  it('limits are ignored at stage M1', async () => {
    const s = await seedSite(db, { tz: 'UTC', origins: [ORIGIN] });
    const evs = [pv(NOW), pv(NOW), pv(NOW)];
    expect((await send(srv, s.key, evs)).status).toBe(202);
    expect((await send(srv, s.key, [pv(NOW)])).status).toBe(202);
    expect(await usage(db, s.siteId)).toEqual([]);
    const flags = (await db.admin('select flags from trackmaru.events where site_id = $1', [s.siteId])).rows.map((r) => r.flags);
    expect(flags.every((f) => Array.isArray(f) && f.length === 0)).toBe(true);
  });
});
