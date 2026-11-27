// M3-09 GET …/export?kind=query_csv (I-EXP-02, ADR-017) on a real PostgreSQL test DB: for FX-01 every CSV endpoint,
// restored from its CSV, deep-equals the query API `data` for the same range; meta travels in X-Trackmaru-* headers.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CSV_ENDPOINTS, planFor } from '../../src/export/csv.ts';
import { Client, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { deliver, loadFixture, type SeededSite } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';
import { parseCsv, restore } from './support/csv-restore.ts';

const fx = loadFixture('FX-01');
const RANGE = 'from=2026-11-20&to=2026-11-20';
type FxGoal = { alias: string; name: string; kind: string; rule: unknown };

describe('export kind=query_csv (stage M2)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  let s1: SeededSite;
  const csv = (qs: string) => srv.req('GET', `/api/v1/sites/${s1.siteId}/export?${qs}`, { headers: { cookie: `tm_session=${owner.cookie}` } });

  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { stage: 'M2' });
    owner = await setupOwner(srv, db);
    const s = fx.sites![0]!;
    const r = await createSite(owner, { name: 'S1', timezone: s.tz, origins: s.origins ?? [] });
    s1 = { siteId: r.site.site_id, key: r.key.public_key, keyId: r.key.key_id, tz: s.tz, origins: s.origins ?? [] };
    for (const b of fx.batches!) expect((await deliver(srv, b, { S1: s1 })).status).toBe(202);
    let t = Date.parse('2026-11-24T00:00:00Z');
    const goals = [...(s as unknown as { goals: FxGoal[] }).goals,
      { alias: 'G_f', name: '=HYPERLINK("https://x.example","y")', kind: 'intent', rule: { type: 'click', kind: 'outbound', host: 'social.example' } }];
    for (const g of goals) {
      srv.setNow((t += 1000));
      expect((await owner.post(`/api/v1/sites/${s1.siteId}/goals`, { name: g.name, kind: g.kind, rule: g.rule })).status, g.alias).toBe(201);
    }
    expect((await owner.put(`/api/v1/sites/${s1.siteId}/path-rules`, { rules: [{ kind: 'group', name: 'work', pattern: '/projects*' }] })).status).toBe(200);
    srv.setNow(fx.now!);
    await owner.get('/api/v1/auth/me'); // keep the session warm after the clock move
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  // r1d: sections / transitions = the one pages/{encodeURIComponent(path)}/… response for the given path.
  const CASES = CSV_ENDPOINTS.flatMap((ep): { ep: (typeof CSV_ENDPOINTS)[number]; path: string | null; api: string; qs: string }[] => (ep === 'sections' || ep === 'transitions'
    ? ['/', '/projects'].map((path) => ({ ep, path, api: `pages/${encodeURIComponent(path)}/${ep}`, qs: `&path=${encodeURIComponent(path)}` }))
    : [{ ep, path: null, api: ep, qs: '' }]));
  for (const { ep, path, api: apiPath, qs } of CASES) {
    it(`I-EXP-02 ${ep}${path ? ` path=${path}` : ''}: CSV restored = API data; contract / metrics_version / tzdata headers = API meta`, async () => {
      const api = await owner.get(`/api/v1/sites/${s1.siteId}/${apiPath}?${RANGE}`);
      expect(api.status).toBe(200);
      const r = await csv(`kind=query_csv&endpoint=${ep}&${RANGE}${qs}`);
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(r.headers['content-disposition']).toBe(`attachment; filename="trackmaru-query_csv-${ep}-2026-11-20-2026-11-20.csv"`);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      const meta = api.json().meta;
      expect(r.headers['x-trackmaru-contract']).toBe(String(meta.contract));
      expect(r.headers['x-trackmaru-metrics-version']).toBe(String(meta.metrics_version));
      expect(r.headers['x-trackmaru-tzdata']).toBe(meta.tzdata);
      expect(r.text.startsWith('table,key,parent_key,')).toBe(true); // no comment line before the header
      expect(restore(planFor(ep), r.text)).toEqual(api.json().data);
    });
  }

  it('the data is real (not an empty comparison): FX-01 numbers are in the cells', async () => {
    const rows = parseCsv((await csv(`kind=query_csv&endpoint=overview&${RANGE}`)).text);
    const h = rows[0]!;
    const data = rows[1]!;
    expect(data[h.indexOf('session_basis.sessions')]).toBe('3');
    expect(data[h.indexOf('session_basis.bounce_num')]).toBe('1');
    expect(data[h.indexOf('session_basis.bounce_rate')]).toBe('0.3333333333333333');
    const g = parseCsv((await csv(`kind=query_csv&endpoint=goal-metrics&${RANGE}`)).text);
    expect(g.filter((x) => x[0] === 'goals')).toHaveLength(4);
    expect(g.filter((x) => x[0] === 'goals.by_section').length).toBeGreaterThan(0);
  });

  it('formula guard on the real path: a goal name starting with = is exported as \'=…, numbers stay plain', async () => {
    const text = (await csv(`kind=query_csv&endpoint=goal-metrics&${RANGE}`)).text;
    expect(text).toContain('"\'=HYPERLINK(""https://x.example"",""y"")"');
    expect(text).not.toMatch(/,=HYPERLINK/);
  });

  it('r1d path rules over HTTP: required for sections / transitions, forbidden elsewhere → 400 /path', async () => {
    for (const qs of [`endpoint=sections&${RANGE}`, `endpoint=transitions&${RANGE}`, `endpoint=pages&${RANGE}&path=%2F`, `endpoint=sections&${RANGE}&path=nope`]) {
      const r = await csv(`kind=query_csv&${qs}`);
      expect(r.status, qs).toBe(400);
      expect(r.json()).toEqual({ error: 'validation_failed', fields: ['/path'] });
    }
  });
  it('sections numbers are the FX-01 ones (not an empty comparison): "/" hero inventory 3, seen 3/3', async () => {
    const rows = parseCsv((await csv(`kind=query_csv&endpoint=sections&${RANGE}&path=%2F`)).text);
    const h = rows[0]!;
    const hero = rows.find((x) => x[0] === 'sections' && x[h.indexOf('sections.id')] === 'hero')!;
    expect(hero[h.indexOf('sections.inventory')]).toBe('3');
    expect([hero[h.indexOf('sections.seen_num')], hero[h.indexOf('sections.seen_den')]]).toEqual(['3', '3']);
    expect(rows[1]![h.indexOf('path')]).toBe('/');
  });
});
