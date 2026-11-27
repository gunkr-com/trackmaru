// M3-09 GET …/export?kind=events (I-EXP-01, I-EXP-05, I-EXP-07, E8; I-EXP-04 in deletions.test.ts) on a real PostgreSQL test DB.
// FX-01 S1 goes in through the real collect endpoint; rows are compared with the stored events table.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { Client, addMember, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { deliver, loadFixture, type SeededSite } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const fx = loadFixture('FX-01');
const RANGE = 'from=2026-11-20&to=2026-11-20';
const valid = (def: string, body: unknown) => {
  const v = validator('export', def);
  if (!v(body)) throw new Error(`${def} invalid: ${JSON.stringify(v.errors)}`);
};
const lines = (text: string) => {
  expect(text.endsWith('\n')).toBe(true);
  return text.slice(0, -1).split('\n').map((l) => JSON.parse(l));
};
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v);

async function siteWith(owner: Client, name: string): Promise<SeededSite> {
  const s = fx.sites![0]!;
  const r = await createSite(owner, { name, timezone: s.tz, origins: s.origins ?? [] });
  return { siteId: r.site.site_id, key: r.key.public_key, keyId: r.key.key_id, tz: s.tz, origins: s.origins ?? [] };
}

describe('export kind=events (stage M2)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  let s1: SeededSite;
  let s2: SeededSite;
  // Raw GET with the client's session: Client.call would JSON-parse any content type containing "json" (x-ndjson).
  const exp = (siteId: string, qs: string, who: Client = owner) =>
    srv.req('GET', `/api/v1/sites/${siteId}/export?${qs}`, { headers: { cookie: `tm_session=${who.cookie}` } });

  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { stage: 'M2' });
    owner = await setupOwner(srv, db);
    s1 = await siteWith(owner, 'S1');
    s2 = await siteWith(owner, 'S2');
    for (const b of fx.batches!) expect((await deliver(srv, b, { S1: s1 })).status).toBe(202);
    // S2 gets the first batch again under fresh ids (same day): it must never appear in an S1 export.
    const b0 = fx.batches![0]!;
    const other = { ...b0, events: b0.events.map((e) => ({ ...e, id: '00000000-0000-4000-8000-0000000002ff' })) };
    expect((await deliver(srv, other, { S1: s2 })).status).toBe(202);
    srv.setNow(fx.now!);
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  describe('I-EXP-01 JSONL', () => {
    it('header line ExportHeader (trackmaru-events, contract, metrics_version, from/to), then one ExportEventRow per stored event', async () => {
      const r = await exp(s1.siteId, `kind=events&${RANGE}`);
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toBe('application/x-ndjson');
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.headers['x-content-type-options']).toBe('nosniff'); // ADR-017: common to every kind
      expect(r.headers['content-disposition']).toBe('attachment; filename="trackmaru-events-2026-11-20-2026-11-20.jsonl"');
      const [header, ...rows] = lines(r.text);
      valid('ExportHeader', header);
      expect(header).toEqual({
        format: 'trackmaru-events', format_version: 1, contract: 2, metrics_version: 2,
        site_id: s1.siteId, tz: 'America/Los_Angeles', exported_at: '2026-11-25T00:00:00.000Z', from: '2026-11-20', to: '2026-11-20',
      });
      for (const row of rows) valid('ExportEventRow', row);
      const fxIds = fx.batches!.flatMap((b) => b.events.map((e) => e.id as string));
      expect(rows.map((x) => x.event_id).sort()).toEqual([...fxIds].sort()); // bot row included: is_bot is a stored column
      expect(rows.filter((x) => x.is_bot).map((x) => x.bot_reason)).toHaveLength(1);
    });
    it('rows are the stored columns as-is, ordered occurred_at ↑ → event_id ↑ (only: query null → {}, E3a pageview props from columns)', async () => {
      const rows = lines((await exp(s1.siteId, `kind=events&${RANGE}`)).text).slice(1);
      const stored = (await db.admin(`select * from trackmaru.events where site_id = $1 order by occurred_at, event_id`, [s1.siteId])).rows;
      const asRow = (s: Record<string, unknown>) => {
        const { site_id: _s, ...rest } = s;
        const o = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, k === 'query' && v === null ? {} : iso(v)]));
        if (o.type === 'pageview') o.props = { q: o.query, ref: o.referrer_host, nav: o.nav, vw: o.vw };
        return o;
      };
      expect(rows).toEqual(stored.map(asRow));
      expect(stored.some((s) => s.query === null)).toBe(true); // the {} branch is really exercised
      expect(stored.filter((s) => s.type === 'pageview').map((s) => s.props)).toEqual([{}, {}, {}, {}, {}]); // stored pageview props
    });
    it('the range is site-local days computed by PostgreSQL: the next day has the header only', async () => {
      const r = await exp(s1.siteId, 'kind=events&from=2026-11-21&to=2026-11-21');
      expect(r.status).toBe(200);
      const all = lines(r.text);
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ from: '2026-11-21', to: '2026-11-21' });
    });
    it('E8: no raw user-agent, peer address or page URL in the export (none is stored)', async () => {
      const text = (await exp(s1.siteId, `kind=events&${RANGE}`)).text;
      expect(text).not.toContain('Mozilla');
      expect(text).not.toContain('Googlebot');
      expect(text).not.toContain('127.0.0.1');
      expect(text).not.toContain('https://');
    });
    it('bad parameters → 400 validation_failed with fields', async () => {
      const r = await exp(s1.siteId, 'kind=events&from=2026-11-20');
      expect(r.status).toBe(400);
      expect(r.json()).toEqual({ error: 'validation_failed', fields: ['/to'] });
      expect((await exp(s1.siteId, 'kind=events&from=2026-11-21&to=2026-11-20')).json()).toEqual({ error: 'validation_failed', fields: ['/to'] });
    });
  });

  describe('I-EXP-05 isolation and access', () => {
    it('other site rows never appear; each site exports only its own', async () => {
      const ids1 = lines((await exp(s1.siteId, `kind=events&${RANGE}`)).text).slice(1).map((x) => x.event_id);
      const rows2 = lines((await exp(s2.siteId, `kind=events&${RANGE}`)).text).slice(1);
      expect(ids1).not.toContain('00000000-0000-4000-8000-0000000002ff');
      expect(rows2.map((x) => x.event_id)).toEqual(['00000000-0000-4000-8000-0000000002ff']);
    });
    it('non-member and unknown site → the same JSON 404; viewer → 403; no session → 401', async () => {
      const outsider = await addMember(owner, s2.siteId, 'outsider_one', 'owner');
      const a = await exp(s1.siteId, `kind=events&${RANGE}`, outsider);
      const b = await exp('00000000-0000-4000-8000-00000000dead', `kind=events&${RANGE}`, outsider);
      expect([a.status, b.status]).toEqual([404, 404]);
      expect(a.text).toBe(b.text);
      expect(a.json()).toEqual({ error: 'not_found' });
      const viewer = await addMember(owner, s1.siteId, 'viewer_one', 'viewer');
      const v = await exp(s1.siteId, `kind=events&${RANGE}`, viewer);
      expect(v.status).toBe(403);
      expect(v.json()).toEqual({ error: 'forbidden' });
      expect((await srv.req('GET', `/api/v1/sites/${s1.siteId}/export?kind=events&${RANGE}`)).status).toBe(401);
    });
  });
});

describe('I-EXP-07 fail-closed ledger', () => {
  it('export answers 503 unavailable for an owner while the ledger is not ready', async () => {
    const db = await createTestDb();
    let ready = true;
    const srv = await startTestServer(db, { stage: 'M2', ledgerReady: () => ready });
    try {
      const owner = await setupOwner(srv, db);
      const site = (await createSite(owner)).site.site_id;
      ready = false;
      for (const kind of [`kind=events&${RANGE}`, 'kind=config', `kind=query_csv&endpoint=overview&${RANGE}`]) {
        const r = await owner.get(`/api/v1/sites/${site}/export?${kind}`);
        expect(r.status, kind).toBe(503);
        expect(r.json()).toEqual({ error: 'unavailable' });
      }
    } finally {
      await srv.close();
      await db.drop();
    }
  });
});
