// O1 (privacy-m1-ingest-r1): a distinctive raw UA and IPv4/IPv6 peer sentinels sent on accepted, rejected,
// rate-limited, malformed and oversized collect requests never appear in the DB, the app log or any response.
// (Process stdout/stderr of a real server is checked by the ops suite.)
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../support/db.ts';
import { dumpDb, envelope, seedSite, type SeededSite } from '../support/fixtures.ts';
import { startTestServer, type RawResponse, type TestServer } from '../support/server.ts';

const UA = 'Mozilla/5.0 UA-SENTINEL-7f3a9c (compatible)';
const PEERS = ['2001:db8::abcd:9f3a', '203.0.113.199'];
const pv = () => ({
  id: randomUUID(), type: 'pageview', ts: Date.parse('2026-11-20T18:00:00Z'), anon: randomUUID(), idp: 'persistent',
  sess: randomUUID(), page: randomUUID(), seq: 1, path: '/', props: { q: {}, ref: null, nav: 'initial', vw: 'lg' },
});

describe('O1 UA / IP sentinels on every collect outcome', () => {
  let db: TestDb;
  let srv: TestServer;
  let site: SeededSite;
  const responses: RawResponse[] = [];
  const statuses = new Set<number>();

  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { limits: { collectPerKeyPerMin: 3, collectPerPeerPerMin: 1000 } });
    site = await seedSite(db, { tz: 'UTC', origins: ['https://site-one.example'] });
    srv.setNow('2026-11-20T18:00:00Z');
    for (const peer of PEERS) {
      const h = (over: Record<string, string> = {}) => ({
        'content-type': 'text/plain;charset=UTF-8', origin: 'https://site-one.example', 'user-agent': UA, 'x-forwarded-for': peer, ...over,
      });
      const send = async (headers: Record<string, string>, body: string) => {
        const r = await srv.req('POST', '/api/v1/collect', { headers, body });
        responses.push(r);
        statuses.add(r.status);
      };
      await send(h(), envelope(site.key, Date.parse('2026-11-20T18:00:00Z'), [pv()])); // 202
      await send(h({ origin: 'https://evil.example' }), envelope(site.key, 0, [pv()])); // 403
      await send(h(), '{not json'); // 400
      await send(h(), 'x'.repeat(40_000)); // 413
      await send(h(), envelope(site.key, Date.parse('2026-11-20T18:00:00Z'), [{ ...pv(), site_id: site.siteId }])); // 202 + rejected
    }
    // exhaust the per-key bucket → 429
    for (let i = 0; i < 3; i++) {
      const r = await srv.req('POST', '/api/v1/collect', {
        headers: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://site-one.example', 'user-agent': UA, 'x-forwarded-for': PEERS[i % 2]! },
        body: envelope(site.key, Date.parse('2026-11-20T18:00:00Z'), [pv()]),
      });
      responses.push(r);
      statuses.add(r.status);
    }
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  it('covers 202, 400, 403, 413 and 429', () => {
    expect([...statuses].sort()).toEqual([202, 400, 403, 413, 429]);
  });
  it('no sentinel in any table', async () => {
    const dump = await dumpDb(db);
    for (const s of ['UA-SENTINEL', ...PEERS, '2001:db8']) expect(dump, s).not.toContain(s);
  });
  it('no sentinel in the app log', () => {
    const log = srv.logs.join('\n');
    for (const s of ['UA-SENTINEL', ...PEERS]) expect(log, s).not.toContain(s);
  });
  it('no sentinel in any response body or header', () => {
    const all = responses.map((r) => r.text + JSON.stringify(r.headers)).join('\n');
    for (const s of ['UA-SENTINEL', ...PEERS]) expect(all, s).not.toContain(s);
  });
});
