// M2-04 GET …/sources and …/devices (I-Q2-08) on a stage 'M2' app: FX-01, UTM through collect, entry-only rule.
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

describe('sources / devices (stage M2)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  const get = async (ep: string, siteId: string, qs: string) => {
    const r = await owner.get(`/api/v1/sites/${siteId}/${ep}?${qs}`);
    expect(r.status).toBe(200);
    valid(ep === 'sources' ? 'SourcesResponse' : 'DevicesResponse', r.json());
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

  describe('FX-01', () => {
    const fx = loadFixture('FX-01');
    let s1: SeededSite;
    beforeAll(async () => {
      s1 = await siteFor(owner, fx.sites![0]!);
      for (const b of fx.batches!) expect((await deliver(srv, b, { S1: s1 })).status).toBe(202);
      srv.setNow(fx.now!);
    });
    it('sources: referrers [{null,2,1},{search.example,1,1}], utm [] (bot excluded)', async () => {
      const b = await get('sources', s1.siteId, 'from=2026-11-20&to=2026-11-20');
      expect(b.data).toEqual({ referrers: [{ host: null, sessions: 2, visitors: 1 }, { host: 'search.example', sessions: 1, visitors: 1 }], utm: [] });
      expect(b.meta).toMatchObject({ stage: 'M2', unavailable: [], exclusions: { bot_events: 1 } });
    });
    it('devices: stored slugs desktop / chrome / macos / lg × 3', async () => {
      const b = await get('devices', s1.siteId, 'from=2026-11-20&to=2026-11-20');
      expect(b.data).toEqual({
        device_type: [{ value: 'desktop', sessions: 3 }], browser: [{ value: 'chrome', sessions: 3 }],
        os: [{ value: 'macos', sessions: 3 }], viewport: [{ value: 'lg', sessions: 3 }],
      });
    });
  });

  describe('UTM and entry-only attribution through collect', () => {
    let s: SeededSite;
    beforeAll(async () => {
      s = await siteFor(owner, { alias: 'Utm', tz: 'UTC', origins: [ORIGIN] });
      const t0 = Date.parse('2026-11-18T10:00:00Z');
      const pv = (sess: string, t: number, q: Record<string, string>, ref: string | null, vw = 'md') => ({
        // one anon per session (anon = sess value) so visitors stay 1 per session
        id: randomUUID(), type: 'pageview', ts: t, anon: sess, idp: 'persistent', sess, page: randomUUID(), seq: 1, path: '/',
        props: { q, ref, nav: 'initial', vw },
      });
      const [a, b] = [randomUUID(), randomUUID()];
      expect((await deliver(srv, batch(t0, [pv(a, t0, { utm_source: 'news', utm_medium: 'email', token: 'abc' }, 'mail.example')]), { S1: s })).status).toBe(202);
      expect((await deliver(srv, batch(t0 + 60_000, [pv(a, t0 + 60_000, { utm_source: 'late' }, 'late.example', 'xs')]), { S1: s })).status).toBe(202);
      expect((await deliver(srv, batch(t0 + 120_000, [pv(b, t0 + 120_000, {}, null)]), { S1: s })).status).toBe(202);
      srv.setNow('2026-11-25T00:00:00Z');
    });
    it('sources: entry referrer and UTM only (non-utm keys never stored)', async () => {
      const b = await get('sources', s.siteId, 'from=2026-11-18&to=2026-11-18');
      expect(b.data.utm).toEqual([{ source: 'news', medium: 'email', campaign: null, sessions: 1 }]);
      expect(b.data.referrers).toEqual([{ host: 'mail.example', sessions: 1, visitors: 1 }, { host: null, sessions: 1, visitors: 1 }]);
    });
    it('devices: viewport from the entry pageview (md × 2, never the later xs)', async () => {
      const b = await get('devices', s.siteId, 'from=2026-11-18&to=2026-11-18');
      expect(b.data.viewport).toEqual([{ value: 'md', sessions: 2 }]);
    });
  });

  it('the default (M1) app has neither route → JSON 404', async () => {
    const m1db = await createTestDb();
    const m1 = await startTestServer(m1db, { stage: 'M1' });
    try {
      const o = await setupOwner(m1, m1db);
      const site = (await createSite(o, { name: 'M1', timezone: 'UTC' })).site.site_id;
      for (const ep of ['sources', 'devices']) expect((await o.get(`/api/v1/sites/${site}/${ep}?from=2026-11-20&to=2026-11-20`)).status).toBe(404);
    } finally {
      await m1.close();
      await m1db.drop();
    }
  });
});
