// M1-02 collect endpoint on real HTTP + real PostgreSQL: I-ING-01..18 (I-ING-16 is M3), FX-07(a)–(n), FX-06
// duplicate, FX-08 API part, CORS, content types, rate limit, IP/PII never stored or logged.
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { deliver, dumpDb, envelope, loadFixture, seedSite, seedSites, type SeededSite } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const rowsFor = async (db: TestDb, siteId: string, eventId: string) =>
  (await db.admin('select * from trackmaru.events where site_id = $1 and event_id = $2', [siteId, eventId])).rows;
const counter = async (db: TestDb, table: 'ingest_rejections' | 'data_quality_counters', siteId: string, name: string) => {
  const col = table === 'ingest_rejections' ? 'reason' : 'counter';
  const r = await db.admin(`select coalesce(sum(n), 0)::int as n from trackmaru.${table} where site_id = $1 and ${col} = $2`, [siteId, name]);
  return Number(r.rows[0]!.n);
};

describe('FX-07 malicious and boundary batches (I-ING-02..13)', () => {
  const fx = loadFixture('FX-07');
  let db: TestDb;
  let srv: TestServer;
  let sites: Record<string, SeededSite>;
  const res: Record<number, Awaited<ReturnType<TestServer['req']>>> = {};

  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db);
    sites = await seedSites(db, fx.sites);
    for (const [i, b] of fx.batches!.entries()) res[i] = await deliver(srv, b, sites);
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  it('every batch gets the status the fixture expects, and errors are contract ApiError bodies', () => {
    for (const [i, b] of fx.batches!.entries()) {
      expect(res[i]!.status, `batch ${i}`).toBe(b.expect_status);
      if (res[i]!.status !== 202) expect(validator('common', 'ApiError')(res[i]!.json())).toBe(true);
      else expect(validator('ingest-api', 'IngestAccepted')(res[i]!.json())).toBe(true);
    }
  });
  it('(a)(b)(c) unknown key, foreign Origin, missing Origin → 403 key_or_origin, nothing stored', async () => {
    for (const i of [0, 1, 2]) {
      expect(res[i]!.json()).toEqual({ error: 'key_or_origin' });
      expect(await rowsFor(db, sites.S1!.siteId, fx.batches![i]!.events[0].id)).toHaveLength(0);
    }
  });
  it("(c) Origin: 'null' → 403 too", async () => {
    const b = fx.batches![2]!;
    const r = await deliver(srv, b, sites, { origin: 'null' });
    expect(r.status).toBe(403);
  });
  it('origin_denied is counted for the site', async () => {
    expect(await counter(db, 'ingest_rejections', sites.S1!.siteId, 'origin_denied')).toBeGreaterThanOrEqual(2);
  });
  it('(d) a script forging an allowed Origin is accepted: key + Origin are not authentication', async () => {
    expect(await rowsFor(db, sites.S1!.siteId, fx.batches![3]!.events[0].id)).toHaveLength(1);
  });
  it('(e) an event with a site_id field alone is rejected (unknown_field), the rest stored, reason counted', async () => {
    expect(res[4]!.json()).toEqual({ accepted: 1, rejected: [{ i: 1, reason: 'unknown_field' }] });
    expect(await counter(db, 'ingest_rejections', sites.S1!.siteId, 'unknown_field')).toBe(1);
  });
  it('(f) same id twice in one batch plus a resend → one row', async () => {
    expect(await rowsFor(db, sites.S1!.siteId, fx.batches![5]!.events[0].id)).toHaveLength(1);
  });
  it('(g) the same UUIDs on two sites are two separate rows', async () => {
    const id = fx.batches![7]!.events[0].id;
    expect(await rowsFor(db, sites.S1!.siteId, id)).toHaveLength(1);
    expect(await rowsFor(db, sites.S2!.siteId, id)).toHaveLength(1);
  });
  it('(h) 51 events → 413, nothing stored; a body over 32 KiB → 413', async () => {
    expect(await rowsFor(db, sites.S1!.siteId, fx.batches![9]!.events[0].id)).toHaveLength(0);
    const big = await srv.req('POST', '/api/v1/collect', {
      headers: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://site-one.example' },
      body: envelope(sites.S1!.key, 0, [{ pad: 'x'.repeat(33_000) }]),
    });
    expect(big.status).toBe(413);
  });
  it('(i) sanitised SDK path/query/ref stored as sent; PII strings absent from DB and responses', async () => {
    const [row] = await rowsFor(db, sites.S1!.siteId, fx.batches![10]!.events[0].id);
    expect(row).toMatchObject({ path: '/u/[email]/orders/[num]', query: { utm_source: 'x' }, referrer_host: 'mail.example' });
    const dump = await dumpDb(db);
    const bodies = Object.values(res).map((r) => r.text).join('\n');
    for (const s of ['jane.doe', 'a@example.com', 'zzz', 'access_token']) {
      expect(dump, s).not.toContain(s);
      expect(bodies, s).not.toContain(s);
    }
  });
  it('(i2) a raw PII path from a non-SDK caller is re-masked before storage and counted', async () => {
    const [row] = await rowsFor(db, sites.S1!.siteId, fx.batches![15]!.events[0].id);
    expect(row!.path).toBe('/u/[email]/orders/[num]');
    expect(await counter(db, 'data_quality_counters', sites.S1!.siteId, 'masked_path_events')).toBeGreaterThanOrEqual(1);
  });
  it('(j) ts far in the past → occurred_at = received_at, flag clock_adjusted', async () => {
    const [row] = await rowsFor(db, sites.S1!.siteId, fx.batches![11]!.events[0].id);
    expect((row!.occurred_at as Date).toISOString()).toBe('2026-11-20T18:00:00.000Z');
    expect(row!.flags).toContain('clock_adjusted');
  });
  it('(l) script-like path text is stored as a plain string', async () => {
    const [row] = await rowsFor(db, sites.S1!.siteId, fx.batches![13]!.events[0].id);
    expect(row!.path).toBe(fx.batches![13]!.events[0].path);
  });
  it('(m) a peer IP passed by a trusted proxy is in no table, log line or response', async () => {
    expect(await dumpDb(db)).not.toContain('203.0.113.7');
    expect(srv.logs.join('\n')).not.toContain('203.0.113.7');
    expect(Object.values(res).map((r) => r.text).join('\n')).not.toContain('203.0.113.7');
  });
  it('(n) only registered custom attrs are stored; drops counted; event accepted', async () => {
    expect(res[14]!.json()).toEqual({ accepted: 1, rejected: [] });
    const [row] = await rowsFor(db, sites.S1!.siteId, fx.batches![14]!.events[0].id);
    expect((row!.props as { attrs: unknown }).attrs).toEqual({ plan: 'basic' });
    // O2: the stored shape is the export contract's StoredCustomProps (interactive defaults to true).
    expect(row!.props).toMatchObject({ interactive: true });
    expect(validator('export', 'StoredCustomProps')(row!.props)).toBe(true);
    expect(await counter(db, 'data_quality_counters', sites.S1!.siteId, 'prop_unregistered')).toBe(3);
  });
  it('the raw User-Agent is not stored; only the reduction is', async () => {
    expect(await dumpDb(db)).not.toMatch(/Mozilla\/5\.0|curl-like-script/);
    const [row] = await rowsFor(db, sites.S1!.siteId, fx.batches![10]!.events[0].id);
    expect(row).toMatchObject({ browser: 'chrome', browser_major: 142, os: 'macos', device_type: 'desktop' });
  });
});

describe('FX-07(k) rate limits (I-ING-11)', () => {
  let db: TestDb;
  let srv: TestServer;
  let a: SeededSite;
  let b: SeededSite;
  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { limits: { collectPerKeyPerMin: 10, collectPerPeerPerMin: 10 } });
    a = await seedSite(db, { tz: 'UTC', origins: ['https://site-one.example'] });
    b = await seedSite(db, { tz: 'UTC', origins: ['https://site-one.example'] });
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });
  // IngestBatch requires 1..50 events: send one valid pageview per request.
  const pv = () => ({
    id: randomUUID(), type: 'pageview', ts: Date.parse('2026-11-20T18:00:00Z'), anon: randomUUID(), idp: 'persistent',
    sess: randomUUID(), page: randomUUID(), seq: 1, path: '/', props: { q: {}, ref: null, nav: 'initial', vw: 'lg' },
  });
  const send = (s: SeededSite, peer: string) =>
    srv.req('POST', '/api/v1/collect', {
      headers: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://site-one.example', 'user-agent': 'Mozilla/5.0', 'x-forwarded-for': peer },
      body: envelope(s.key, Date.parse('2026-11-20T18:00:00Z'), [pv()]),
    });

  it('11th request on one key within a minute → 429 rate_limited + Retry-After, counted', async () => {
    srv.setNow('2026-11-20T18:00:00Z');
    const st: number[] = [];
    for (let i = 0; i < 10; i++) st.push((await send(a, `198.51.100.${i + 1}`)).status);
    expect(st).toEqual(Array(10).fill(202));
    const last = await send(a, '198.51.100.99');
    expect(last.status).toBe(429);
    expect(last.json()).toEqual({ error: 'rate_limited' });
    expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
    expect(await counter(db, 'ingest_rejections', a.siteId, 'rate_limited')).toBeGreaterThanOrEqual(1);
  });
  it('11th request from one peer across keys → 429 (hashed peer bucket)', async () => {
    srv.setNow('2026-11-20T18:05:00Z');
    const st: number[] = [];
    for (let i = 0; i < 11; i++) st.push((await send(i % 2 ? a : b, '203.0.113.50')).status);
    expect(st.slice(0, 10)).toEqual(Array(10).fill(202));
    expect(st[10]).toBe(429);
  });
  // O-F1 (privacy M1 final, parent-assigned): ingest-api.md CORS — an allowed Origin gets ACAO + Vary, and 429 is only
  // answered after the key and Origin checks, so it must carry them too (the browser then delivers the 429 to the SDK,
  // which retries once; Retry-After itself is not exposed to JS — the contract has no Access-Control-Expose-Headers).
  it('O-F1: 429 after the key/Origin checks carries ACAO=<allowed Origin>, Vary: Origin, no credentials; 403s stay closed', async () => {
    srv.setNow('2026-11-20T18:10:00Z');
    for (let i = 0; i < 10; i++) expect((await send(a, `192.0.2.${i + 1}`)).status).toBe(202);
    const limited = await send(a, '192.0.2.99');
    expect(limited.status).toBe(429);
    expect(limited.json()).toEqual({ error: 'rate_limited' });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(limited.headers['access-control-allow-origin']).toBe('https://site-one.example');
    expect(limited.headers.vary).toMatch(/Origin/);
    expect(limited.headers['access-control-allow-credentials']).toBeUndefined();
    // same exhausted key, foreign Origin → 403 key_or_origin, no CORS (Origin check comes before the rate limit)
    const foreign = await srv.req('POST', '/api/v1/collect', {
      headers: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://evil.example', 'user-agent': 'Mozilla/5.0', 'x-forwarded-for': '192.0.2.98' },
      body: envelope(a.key, Date.parse('2026-11-20T18:00:00Z'), [pv()]),
    });
    expect(foreign.status).toBe(403);
    expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
    // unknown key from an allowed Origin → 403, no CORS
    const unknown = await srv.req('POST', '/api/v1/collect', {
      headers: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://site-one.example', 'user-agent': 'Mozilla/5.0', 'x-forwarded-for': '192.0.2.97' },
      body: envelope(`pk_${'Z'.repeat(24)}`, Date.parse('2026-11-20T18:00:00Z'), [pv()]),
    });
    expect(unknown.status).toBe(403);
    expect(unknown.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('FX-08 bot and internal classification, API part (I-ING-18)', () => {
  const fx = loadFixture('FX-08');
  let db: TestDb;
  let srv: TestServer;
  let sites: Record<string, SeededSite>;
  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db);
    sites = await seedSites(db, fx.sites);
    for (const b of fx.batches!) expect((await deliver(srv, b, sites)).status).toBe(202);
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });
  it('Googlebot and HeadlessChrome → bot (ua), empty UA → bot (ua_missing), internal CIDR → is_internal; all stored', async () => {
    for (const [id, reason] of Object.entries(fx.expected.bot_reason as Record<string, string>)) {
      const [row] = await rowsFor(db, sites.S1!.siteId, id);
      expect(row, id).toMatchObject({ is_bot: true, bot_reason: reason });
    }
    for (const id of Object.keys(fx.expected.is_internal)) {
      const [row] = await rowsFor(db, sites.S1!.siteId, id);
      expect(row).toMatchObject({ is_internal: true, is_bot: false });
    }
    const total = await db.admin('select count(*)::int n from trackmaru.events where site_id = $1', [sites.S1!.siteId]);
    expect(total.rows[0]!.n).toBe(5);
  });
  it('IPv6 peer behind the trusted proxy matches an IPv6 internal range', async () => {
    const s = await seedSite(db, { tz: 'UTC', origins: ['https://site-one.example'], internal_ranges: ['2001:db8::/32'] });
    const ev = { ...fx.batches![4]!.events[0], id: '00000000-0000-4000-8000-0000000005f6' };
    const r = await deliver(srv, { ...fx.batches![4]!, delivery: { ...fx.batches![4]!.delivery, key: 'X', peer: '2001:db8::7' }, events: [ev] }, { X: s });
    expect(r.status).toBe(202);
    expect((await rowsFor(db, s.siteId, ev.id))[0]).toMatchObject({ is_internal: true });
    expect(await dumpDb(db)).not.toContain('2001:db8::7');
  });
});

describe('CORS, content types and FX-01 delivery (I-ING-01, 14, 15)', () => {
  const fx = loadFixture('FX-01');
  let db: TestDb;
  let srv: TestServer;
  let sites: Record<string, SeededSite>;
  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db);
    sites = await seedSites(db, fx.sites);
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  it('FX-01 batches are all accepted and stored (11 events incl. the bot)', async () => {
    for (const b of fx.batches!) {
      const r = await deliver(srv, b, sites);
      expect(r.status).toBe(202);
      expect(r.headers['access-control-allow-origin']).toBe('https://site-one.example');
      expect(r.headers.vary).toMatch(/Origin/);
      expect(r.headers['access-control-allow-credentials']).toBeUndefined();
    }
    const n = await db.admin('select count(*)::int n from trackmaru.events where site_id = $1', [sites.S1!.siteId]);
    expect(n.rows[0]!.n).toBe(11);
  });
  it('application/json is accepted too (non-SDK callers)', async () => {
    const b = fx.batches![0]!;
    const r = await deliver(srv, b, sites, { 'content-type': 'application/json' });
    expect(r.status).toBe(202);
  });
  it('OPTIONS preflight: allowed Origin → 204 with CORS headers; foreign Origin → 403 without them', async () => {
    const ok = await srv.req('OPTIONS', '/api/v1/collect', {
      headers: { origin: 'https://site-one.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
    });
    expect(ok.status).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe('https://site-one.example');
    expect(ok.headers['access-control-allow-methods']).toContain('POST');
    const bad = await srv.req('OPTIONS', '/api/v1/collect', { headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    expect(bad.status).toBe(403);
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
  it('storage id is never accepted on the collect path (envelope 400, event unknown_field)', async () => {
    const b = fx.batches![0]!;
    const env = JSON.parse(envelope(sites.S1!.key, b.delivery.sent_at, b.events));
    const r1 = await srv.req('POST', '/api/v1/collect', {
      headers: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://site-one.example', 'user-agent': b.delivery.agent },
      body: JSON.stringify({ ...env, storage_id: sites.S1!.siteId }),
    });
    expect(r1.status).toBe(400);
    const ev = { ...b.events[0], id: '00000000-0000-4000-8000-0000000001ff', storage_id: sites.S1!.siteId };
    const r2 = await deliver(srv, { ...b, events: [ev] }, sites);
    expect(r2.json()).toEqual({ accepted: 0, rejected: [{ i: 0, reason: 'unknown_field' }] });
  });
  it('a revoked key is refused immediately', async () => {
    await db.admin('update trackmaru.site_keys set active = false, revoked_at = now() where key_id = $1', [sites.S1!.keyId]);
    const r = await deliver(srv, fx.batches![0]!, sites);
    expect(r.status).toBe(403);
  });
});

// I-ING-16 (M3-02): collect on a real deletion ledger — 202 while ok; 503 'unavailable' once the ledger is fail-closed
// (here: an unwritable ledger file made the first deletion fail), nothing stored.
describe('I-ING-16 collect behind a real ledger', () => {
  const fx = loadFixture('FX-01');
  let db: TestDb;
  let srv: TestServer;
  let sites: Record<string, SeededSite>;
  let dir = '';
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tm-t1vn-ing16-'));
    db = await createTestDb();
    srv = await startTestServer(db, { now: fx.now, ledger: { dir } });
    sites = await seedSites(db, fx.sites);
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
    chmodSync(join(dir, 'deletions.jsonl'), 0o600);
    if (dir.startsWith(join(tmpdir(), 'tm-t1vn-ing16-'))) rmSync(dir, { recursive: true });
  });
  it('202 on an ok ledger, then 503 unavailable with nothing stored after the ledger fails closed', async () => {
    expect((await deliver(srv, fx.batches![0]!, sites)).status).toBe(202);
    const before = await db.admin('select count(*)::int n from trackmaru.events');
    chmodSync(join(dir, 'deletions.jsonl'), 0o444);
    await expect(srv.ledger!.deleteVisitor(sites.S1!.siteId, randomUUID())).rejects.toThrow();
    const r = await deliver(srv, fx.batches![1] ?? fx.batches![0]!, sites);
    expect([r.status, r.json()]).toEqual([503, { error: 'unavailable' }]);
    expect((await db.admin('select count(*)::int n from trackmaru.events')).rows).toEqual(before.rows);
  });
});

// Q9 (query-decisions r2, ADR-015): data-quality event counters must match E — only rows actually inserted (duplicates
// dropped by ON CONFLICT do not count, also under concurrent resends) and dated by the event's occurred_at in the
// site's time zone. Rejections stay on the site-local receive day.
describe('Q9 data-quality counters: new rows only, occurred_at local day, idempotent', () => {
  const R = Date.parse('2026-11-20T15:10:00Z'); // 00:10 on 2026-11-21 in Asia/Seoul
  const MIN = 60_000;
  let db: TestDb;
  let srv: TestServer;
  let site: SeededSite;
  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { now: '2026-11-20T15:10:00Z' });
    site = await seedSite(db, { tz: 'Asia/Seoul', origins: ['https://site-one.example'], custom_prop_keys: [{ key: 'plan', type: 'slug' }] });
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  const batch = () => {
    const b = { anon: randomUUID(), idp: 'persistent', sess: randomUUID(), page: randomUUID() };
    return [
      // 23:50 local on 11-20: masked path → masked_path_events on 2026-11-20
      { ...b, id: randomUUID(), seq: 1, type: 'pageview', ts: R - 20 * MIN, path: '/orders/123456789012', props: { q: {}, ref: null, nav: 'initial', vw: 'lg' } },
      // 00:05 local on 11-21: 2 unregistered keys + 1 registered key with a wrong type
      { ...b, id: randomUUID(), seq: 2, type: 'custom', ts: R - 5 * MIN, path: '/', props: { name: 'signup', attrs: { plan: 7, note: 'x', color: 'red' } } },
      // rejected (unknown_field) → ingest_rejections on the receive day 2026-11-21
      { ...b, id: randomUUID(), seq: 3, type: 'pageview', ts: R, path: '/', zzz: 1, props: { q: {}, ref: null, nav: 'spa', vw: 'lg' } },
    ];
  };
  const send = (events: unknown[]) =>
    srv.req('POST', '/api/v1/collect', {
      headers: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://site-one.example', 'user-agent': 'Mozilla/5.0' },
      body: envelope(site.key, R, events),
    });
  const quality = async () =>
    (await db.admin(
      'select day::text as day, counter, n::int as n from trackmaru.data_quality_counters where site_id = $1 order by day, counter', [site.siteId],
    )).rows;
  const rejections = async () =>
    (await db.admin('select day::text as day, reason, n::int as n from trackmaru.ingest_rejections where site_id = $1 order by day, reason', [site.siteId])).rows;

  const once = [
    { day: '2026-11-20', counter: 'masked_path_events', n: 1 },
    { day: '2026-11-21', counter: 'prop_invalid', n: 1 },
    { day: '2026-11-21', counter: 'prop_unregistered', n: 2 },
  ];

  it('counts each new row on its occurred_at local day; rejections on the receive day', async () => {
    const r = await send(batch());
    expect(r.status).toBe(202);
    expect(r.json()).toMatchObject({ accepted: 2, rejected: [{ i: 2, reason: 'unknown_field' }] });
    expect(await quality()).toEqual(once);
    expect(await rejections()).toEqual([{ day: '2026-11-21', reason: 'unknown_field', n: 1 }]);
  });
  it('a resend of the same ids (FX-06 style) adds nothing to the event counters', async () => {
    await db.admin('delete from trackmaru.data_quality_counters where site_id = $1', [site.siteId]);
    await db.admin('delete from trackmaru.ingest_rejections where site_id = $1', [site.siteId]);
    const events = batch();
    expect((await send(events)).status).toBe(202);
    const again = await send(events);
    expect(again.json()).toMatchObject({ accepted: 2 });
    expect(await quality()).toEqual(once);
    // every rejected request is still counted (receive-day semantics, nothing is stored for it)
    expect(await rejections()).toEqual([{ day: '2026-11-21', reason: 'unknown_field', n: 2 }]);
  });
  // Q9-BATCHDUP (parent review): ingest-api.md step 12 stores one row per (site, id) also for duplicates inside one
  // batch, and step 13 counts them in `accepted`. The counters must follow the stored row (the first occurrence).
  it('duplicate ids inside one batch: one stored row (first occurrence), counters match that row, accepted counts all', async () => {
    await db.admin('delete from trackmaru.data_quality_counters where site_id = $1', [site.siteId]);
    const b = { anon: randomUUID(), idp: 'persistent', sess: randomUUID(), page: randomUUID() };
    const pv = (id: string, seq: number, path: string) => ({ ...b, id, seq, type: 'pageview', ts: R - 20 * MIN, path, props: { q: {}, ref: null, nav: 'spa', vw: 'lg' } });
    const x = randomUUID();
    const y = randomUUID();
    const r = await send([pv(x, 1, '/plain'), pv(x, 2, '/orders/123456789012'), pv(y, 3, '/orders/111111111111'), pv(y, 4, '/orders/222222222222')]);
    expect(r.json()).toEqual({ accepted: 4, rejected: [] });
    const rows = (await db.admin('select event_id::text as id, path, seq from trackmaru.events where site_id = $1 and event_id = any($2::uuid[]) order by seq', [site.siteId, [x, y]])).rows;
    expect(rows).toEqual([{ id: x, path: '/plain', seq: 1 }, { id: y, path: '/orders/[num]', seq: 3 }]);
    expect(await quality()).toEqual([{ day: '2026-11-20', counter: 'masked_path_events', n: 1 }]);
  });
  it('concurrent resends of one new batch are counted exactly once', async () => {
    await db.admin('delete from trackmaru.data_quality_counters where site_id = $1', [site.siteId]);
    const events = batch();
    const rs = await Promise.all(Array.from({ length: 4 }, () => send(events)));
    expect(rs.map((r) => r.status)).toEqual([202, 202, 202, 202]);
    expect(await quality()).toEqual(once);
  });
});
