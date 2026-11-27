// M2-04 GET …/pages (I-Q2-05 and the P/S split) on a stage 'M2' app. FX-01, FX-02 (S2), FX-06; limit; M1 app 404.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { Client, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { deliver, loadFixture, type FxSite, type SeededSite } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

function contractValid(body: unknown) {
  const v = validator('query-api', 'PagesResponse');
  if (!v(body)) throw new Error(`PagesResponse invalid: ${JSON.stringify(v.errors)}`);
}
async function siteFor(owner: Client, s: FxSite): Promise<SeededSite> {
  const r = await createSite(owner, { name: s.alias, timezone: s.tz, origins: s.origins ?? [] });
  return { siteId: r.site.site_id, key: r.key.public_key, keyId: r.key.key_id, tz: s.tz, origins: s.origins ?? [] };
}
type Row = { path: string; [k: string]: unknown };

describe('pages (stage M2)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  const pages = async (siteId: string, qs: string) => {
    const r = await owner.get(`/api/v1/sites/${siteId}/pages?${qs}`);
    expect(r.status).toBe(200);
    contractValid(r.json());
    return r.json() as { meta: Record<string, unknown>; data: { rows: Row[]; total_rows: number } };
  };
  const row = (b: { data: { rows: Row[] } }, path: string) => b.data.rows.find((r) => r.path === path);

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
    it('"/" = expected.m2 pages path=/, plus visitors 2, scroll and coverage', async () => {
      const b = await pages(s1.siteId, 'from=2026-11-20&to=2026-11-20');
      expect(row(b, '/')).toMatchObject(fx.expected.m2['pages 2026-11-20..2026-11-20 path=/']);
      expect(row(b, '/')).toMatchObject({
        group: null, visitors: 2,
        scroll: { b0_24: 0, b25_49: 1, b50_74: 1, b75_99: 0, b100: 1, den: 3 },
        engagement_coverage: { num: 3, den: 3, den_type: 'page_instance' },
      });
    });
    it('"/projects": pv 1, entries 0, exits 1/1, active 60000, visible 90000; bot page excluded; order and meta', async () => {
      const b = await pages(s1.siteId, 'from=2026-11-20&to=2026-11-20');
      expect(row(b, '/projects')).toMatchObject({ pageviews: 1, visitors: 1, entries: 0, exits: 1, exit_rate: { num: 1, den: 1 }, active_ms_median: 60_000, visible_ms_median: 90_000 });
      expect(b.data.rows.map((r) => r.path)).toEqual(['/', '/projects']);
      expect(b.data.total_rows).toBe(2);
      expect(b.meta).toMatchObject({ stage: 'M2', unavailable: [], exclusions: { bot_events: 1, internal_events: 0 }, provisional: false });
      expect(b.meta.coverage).toMatchObject({ engagement_coverage: { num: 4, den: 4 }, seq_gap: { num: 0, den: 10 } });
    });
    it('limit=1 → one row, total_rows 2', async () => {
      const b = await pages(s1.siteId, 'from=2026-11-20&to=2026-11-20&limit=1');
      expect(b.data).toMatchObject({ total_rows: 2, rows: [{ path: '/' }] });
    });
  });

  describe('FX-02 S2: P (pageview time) and S (session start) are never mixed', () => {
    const fx = loadFixture('FX-02');
    const sites: Record<string, SeededSite> = {};
    beforeAll(async () => {
      for (const s of fx.sites!) sites[s.alias] = await siteFor(owner, s);
      for (const b of fx.batches!) expect((await deliver(srv, b, sites)).status).toBe(202);
      srv.setNow(fx.now!);
    });
    it('11-20: "/" pv 1 entries 1 exits 0/1; "/a" pv 0 but exits 1/1 (pageview after `to`), coverage 0/0 null', async () => {
      const b = await pages(sites.S2!.siteId, 'from=2026-11-20&to=2026-11-20');
      expect(row(b, '/')).toMatchObject({ pageviews: 1, visitors: 1, entries: 1, exits: 0, exit_rate: { num: 0, den: 1 } });
      expect(row(b, '/a')).toMatchObject({ pageviews: 0, visitors: 0, entries: 0, exits: 1, exit_rate: { num: 1, den: 1 }, engagement_coverage: { num: 0, den: 0, rate: null } });
    });
    it('11-21: only "/a" (pv 1), exit_rate 0/0 → null', async () => {
      const b = await pages(sites.S2!.siteId, 'from=2026-11-21&to=2026-11-21');
      expect(b.data.rows.map((r) => r.path)).toEqual(['/a']);
      expect(row(b, '/a')).toMatchObject({ pageviews: 1, entries: 0, exits: 0, exit_rate: { num: 0, den: 0, rate: null } });
    });
  });

  describe('FX-06', () => {
    const fx = loadFixture('FX-06');
    let s: SeededSite;
    beforeAll(async () => {
      s = await siteFor(owner, fx.sites![0]!);
      for (const b of fx.batches!) expect((await deliver(srv, b, { S1: s })).status).toBe(202);
      srv.setNow(fx.now!);
    });
    it('"/seven" active 9000; "/six" active null, coverage 0/1; no "/ghost" row', async () => {
      const b = await pages(s.siteId, 'from=2026-11-20&to=2026-11-20');
      expect(row(b, '/seven')).toMatchObject({ ...fx.expected['pages path=/seven'], visible_ms_median: 12_000, scroll: { b50_74: 1, den: 1 } });
      expect(row(b, '/six')).toMatchObject(fx.expected['pages path=/six']);
      expect(row(b, '/ghost')).toBeUndefined();
    });
  });

  describe('routing and access', () => {
    it('viewer-level access: no session 401, non-member 404', async () => {
      const site = (await createSite(owner, { name: 'P', timezone: 'UTC' })).site.site_id;
      expect((await new Client(srv).get(`/api/v1/sites/${site}/pages?from=2026-11-20&to=2026-11-20`)).status).toBe(401);
      const other = await createTestDb();
      try {
        const o2srv = await startTestServer(other, { stage: 'M2' });
        try {
          const o2 = await setupOwner(o2srv, other, 'owner_two');
          const r = await o2.get(`/api/v1/sites/${site}/pages?from=2026-11-20&to=2026-11-20`);
          expect(r.status).toBe(404);
        } finally {
          await o2srv.close();
        }
      } finally {
        await other.drop();
      }
    });
    it('bad parameters → 400 validation_failed', async () => {
      const site = (await createSite(owner, { name: 'V', timezone: 'UTC' })).site.site_id;
      for (const qs of ['from=2026-11-20', 'from=2026-11-20&to=2026-11-20&limit=0', 'from=2026-11-20&to=2026-11-20&limit=501']) {
        const r = await owner.get(`/api/v1/sites/${site}/pages?${qs}`);
        expect(r.status, qs).toBe(400);
        expect(r.json().error).toBe('validation_failed');
      }
    });
    it('the default (M1) app has no pages route → JSON 404', async () => {
      const m1db = await createTestDb();
      const m1 = await startTestServer(m1db, { stage: 'M1' });
      try {
        const o = await setupOwner(m1, m1db);
        const site = (await createSite(o, { name: 'M1', timezone: 'UTC' })).site.site_id;
        const r = await o.get(`/api/v1/sites/${site}/pages?from=2026-11-20&to=2026-11-20`);
        expect(r.status).toBe(404);
        expect(r.json()).toEqual({ error: 'not_found' });
      } finally {
        await m1.close();
        await m1db.drop();
      }
    });
  });
});
