// M3-09 I-EXP-03 round trip on real PostgreSQL: FX-01 S1 (collect + goals + path rule) is exported (events JSONL +
// config JSON), the TEST-ONLY loader puts both into an EMPTY database, and every query endpoint recomputes the same
// response there (meta.site_id / generated_at aside), including the frozen FX-01 expected values.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { deliver, loadFixture } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';
import { loadConfig, loadEvents, parseJsonl } from './support/load-export.ts';

const fx = loadFixture('FX-01');
const RANGE = 'from=2026-11-20&to=2026-11-20';
const ENDPOINTS = ['overview', 'overview?compare=previous', 'pages', 'sources', 'devices', 'goal-metrics', 'data-quality', 'annotations',
  'pages/%2F/sections', 'pages/%2F/transitions', 'pages/%2Fprojects/sections', 'pages/%2Fprojects/transitions'];
type FxGoal = { alias: string; name: string; kind: string; rule: unknown };

interface Side { db: TestDb; srv: TestServer; owner: Client; site: string; key: string }
async function side(): Promise<Side> {
  const db = await createTestDb();
  const srv = await startTestServer(db, { stage: 'M2' });
  const owner = await setupOwner(srv, db);
  const s = fx.sites![0]!;
  const r = await createSite(owner, { name: 'S1', timezone: s.tz, origins: s.origins ?? [] });
  return { db, srv, owner, site: r.site.site_id, key: r.key.public_key };
}
const url = (site: string, ep: string) => `/api/v1/sites/${site}/${ep.replace(/\?/, `?${RANGE}&`)}${ep.includes('?') ? '' : `?${RANGE}`}`;
const norm = (body: { meta: Record<string, unknown> }) => ({ ...body, meta: { ...body.meta, site_id: '-', generated_at: '-' } });

describe('I-EXP-03 round trip through an empty DB (test-only loader)', () => {
  let src: Side;
  let dst: Side;
  let loaded = 0;

  beforeAll(async () => {
    src = await side();
    const s = fx.sites![0]!;
    const seeded = { S1: { siteId: src.site, key: src.key, keyId: '', tz: s.tz, origins: s.origins ?? [] } };
    for (const b of fx.batches!) expect((await deliver(src.srv, b, seeded)).status).toBe(202);
    let t = Date.parse('2026-11-24T00:00:00Z');
    for (const g of (s as unknown as { goals: FxGoal[] }).goals) {
      src.srv.setNow((t += 1000));
      expect((await src.owner.post(`/api/v1/sites/${src.site}/goals`, { name: g.name, kind: g.kind, rule: g.rule })).status).toBe(201);
    }
    src.srv.setNow((t += 1000));
    expect((await src.owner.put(`/api/v1/sites/${src.site}/path-rules`, { rules: [{ kind: 'group', name: 'work', pattern: '/projects*' }] })).status).toBe(200);
    src.srv.setNow(fx.now!);
    const get = (qs: string) => src.srv.req('GET', `/api/v1/sites/${src.site}/export?${qs}`, { headers: { cookie: `tm_session=${src.owner.cookie}` } });
    const events = parseJsonl((await get(`kind=events&${RANGE}`)).text);
    const config = (await get('kind=config')).json();

    dst = await side();
    dst.srv.setNow(fx.now!);
    const before = await dst.db.admin(`select count(*)::int as n from trackmaru.events`);
    expect(before.rows[0]!.n).toBe(0); // really empty
    await loadEvents(dst.db, dst.site, events.rows);
    await loadConfig(dst.db, dst.site, config);
    loaded = events.rows.length;
  });
  afterAll(async () => {
    for (const s of [src, dst]) if (s) await s.srv.close().then(() => s.db.drop());
  });

  it('the source really holds FX-01 (sanity: all 11 events delivered and exported)', () => {
    expect(loaded).toBe(fx.batches!.flatMap((b) => b.events).length);
  });

  for (const ep of ENDPOINTS) {
    it(`${ep}: same response from exported data`, async () => {
      const a = await src.owner.get(url(src.site, ep));
      const b = await dst.owner.get(url(dst.site, ep));
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(norm(b.json())).toEqual(norm(a.json()));
    });
  }

  it('the recomputed numbers are the frozen FX-01 expected values', async () => {
    const ov = (await dst.owner.get(url(dst.site, 'overview'))).json();
    expect(ov.data.session_basis).toMatchObject(fx.expected.m2['overview 2026-11-20..2026-11-20'].session_basis); // the fixture lists a subset
    expect(ov.data.event_basis).toEqual(fx.expected.m2['overview 2026-11-20..2026-11-20'].event_basis);
    expect(ov.meta.exclusions.bot_events).toBe(fx.expected.m2['meta.exclusions.bot_events']);
  });
});
