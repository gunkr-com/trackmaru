// MET-16 scroll sampling cohort and envelope majors on a real PostgreSQL test DB (contract 2, metrics_version 2,
// docs/ADR.md ADR-018). Real batches go through POST /collect with explicit stamps: the stored row keeps the major
// (`v`) and SDK build (`sdk`) it was received with, `pages` counts only snapshots whose OWN row was sent by a build
// registered for scroll sampling 2, and the raw JSONL and the query CSV carry the same facts.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { Client, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { insertEvent, loadFixture, OLD_STAMP, SYNTHETIC_STAMP, type Stamp } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';
import { parseCsv } from '../export/support/csv-restore.ts';
import { loadEvents, parseJsonl } from '../export/support/load-export.ts';

const ORIGIN = 'https://site-one.example';
const DESKTOP = loadFixture('FX-01').batches![0]!.delivery.agent;
const MOBILE = ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'].join(' ');
const RANGE = 'from=2026-11-20&to=2026-11-20';
const T0 = Date.parse('2026-11-20T10:00:00Z');
const NEW = SYNTHETIC_STAMP; // v 2, 0.2.0
const OLD = OLD_STAMP; // v 1, 0.1.0
const UNREGISTERED: Stamp = { v: 2, sdk: '9.9.9' };

type Row = { path: string; scroll: { den: number; [k: string]: number }; scroll_sampling: number; scroll_excluded: { sampling_1: number; unknown: number }; engagement_coverage: { num: number; den: number }; [k: string]: unknown };
const invariant = (r: Row) => r.scroll.den + r.scroll_excluded.sampling_1 + r.scroll_excluded.unknown === r.engagement_coverage.num;

describe('scroll sampling cohort and envelope majors (stage M2)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  let site: { siteId: string; key: string };
  let t = T0;
  const sent: { id: string; stamp: Stamp }[] = [];
  let preexisting: string;

  const post = (body: unknown, agent = DESKTOP) => {
    srv.setNow(t);
    return srv.req('POST', '/api/v1/collect', { headers: { 'content-type': 'text/plain;charset=UTF-8', 'user-agent': agent, origin: ORIGIN }, body: JSON.stringify(body) });
  };
  const send = async (stamp: Stamp, events: Array<{ id: string; [k: string]: unknown }>, agent = DESKTOP) => {
    t += 1000;
    const stamped = events.map((e) => ({ ...e, ts: t }));
    const r = await post({ k: site.key, v: stamp.v, sdk: stamp.sdk, sent_at: t, events: stamped }, agent);
    expect(r.status, r.text).toBe(202);
    for (const e of stamped) sent.push({ id: e.id, stamp });
  };
  /** One page instance on `path`: its pageview from `pv`, and (unless null) one engagement snapshot from `snap`. */
  const instance = async (path: string, pv: Stamp, snap: { stamp: Stamp; scroll: number; id?: string } | null, agent = DESKTOP) => {
    const base = { anon: randomUUID(), idp: 'persistent', sess: randomUUID(), page: randomUUID(), path };
    await send(pv, [{ ...base, id: randomUUID(), type: 'pageview', seq: 1, props: { q: {}, ref: null, nav: 'initial', vw: 'lg' } }], agent);
    const eng = (s: { scroll: number; id?: string }) => ({ ...base, id: s.id ?? randomUUID(), type: 'engagement', seq: 2, props: { active_ms: 5000, visible_ms: 9000, scroll_pct: s.scroll, final: true, sections: [] } });
    if (snap) await send(snap.stamp, [eng(snap)], agent);
    return { base, eng };
  };
  const pages = async (qs = '') => {
    const r = await owner.get(`/api/v1/sites/${site.siteId}/pages?${RANGE}${qs}`);
    expect(r.status).toBe(200);
    const v = validator('query-api', 'PagesResponse');
    if (!v(r.json())) throw new Error(`PagesResponse invalid: ${JSON.stringify(v.errors)}`);
    return r.json() as { meta: Record<string, unknown>; data: { rows: Row[]; total_rows: number } };
  };
  const exp = (qs: string, s = site.siteId, o = owner, on = srv) => on.req('GET', `/api/v1/sites/${s}/export?${qs}`, { headers: { cookie: `tm_session=${o.cookie}` } });
  const stored = async (id: string) => (await db.admin('select sdk_version, contract_version from trackmaru.events where event_id = $1', [id])).rows[0];

  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { stage: 'M2' });
    owner = await setupOwner(srv, db);
    const r = await createSite(owner, { name: 'Cohort', timezone: 'UTC', origins: [ORIGIN] });
    site = { siteId: r.site.site_id, key: r.key.public_key };
    // a row stored before any of this (old client, written directly): it must come out untouched
    preexisting = await insertEvent(db, site.siteId, { at: '2026-11-20T09:00:00Z', path: '/before' });

    await instance('/p', NEW, { stamp: NEW, scroll: 30 }); // i1 counted
    await instance('/p', NEW, { stamp: NEW, scroll: 60 }, MOBILE); // i2 counted (mobile)
    await instance('/p', { v: 1, sdk: '0.2.0' }, { stamp: { v: 1, sdk: '0.2.0' }, scroll: 100 }); // i3 counted: a v 1 envelope claiming 0.2.0
    await instance('/p', OLD, { stamp: OLD, scroll: 10 }, MOBILE); // i4 sampling 1 (mobile)
    await instance('/p', { v: 2, sdk: '0.1.0' }, { stamp: { v: 2, sdk: '0.1.0' }, scroll: 100 }); // i5 sampling 1: a v 2 envelope claiming 0.1.0
    await instance('/p', UNREGISTERED, { stamp: UNREGISTERED, scroll: 50 }); // i6 unknown
    await instance('/p', NEW, null); // i7 no snapshot at all
    await instance('/p', NEW, { stamp: OLD, scroll: 80 }); // i8 pageview by 0.2.0, snapshot row by 0.1.0 → sampling 1
    await instance('/p', OLD, { stamp: NEW, scroll: 80 }); // i9 pageview by 0.1.0, snapshot row by 0.2.0 → counted
    // i10: two snapshots at the same highest seq; the lowest event_id (sent by 0.1.0, scroll 5) is the selected row
    const tie = await instance('/p', NEW, { stamp: OLD, scroll: 5, id: '00000000-0000-4000-8000-00000000000a' });
    await send(NEW, [tie.eng({ scroll: 95, id: 'ffffffff-ffff-4fff-8fff-fffffffffff0' })]);
    await instance('/old', OLD, { stamp: OLD, scroll: 100 });
    await instance('/old', OLD, { stamp: OLD, scroll: 55 });
    srv.setNow('2026-11-25T00:00:00Z');
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  describe('intake: envelope majors', () => {
    it.each([0, 3, '2', '1', 1.5, null, true])('v = %j is rejected as a malformed batch and stores nothing', async (v) => {
      const id = randomUUID();
      const e = { id, type: 'pageview', ts: T0, anon: randomUUID(), idp: 'persistent', sess: randomUUID(), page: randomUUID(), seq: 1, path: '/bad', props: { q: {}, ref: null, nav: 'initial', vw: 'lg' } };
      const r = await post({ k: site.key, v, sdk: '0.2.0', sent_at: T0, events: [e] });
      expect(r.status).toBe(400);
      expect(r.json()).toEqual({ error: 'malformed_batch' });
      expect(await stored(id)).toBeUndefined();
    });
    it('a missing v is rejected', async () => {
      const e = { id: randomUUID(), type: 'pageview', ts: T0, anon: randomUUID(), idp: 'persistent', sess: randomUUID(), page: randomUUID(), seq: 1, path: '/bad', props: { q: {}, ref: null, nav: 'initial', vw: 'lg' } };
      const r = await post({ k: site.key, sdk: '0.2.0', sent_at: T0, events: [e] });
      expect(r.status).toBe(400);
      expect(r.json()).toEqual({ error: 'malformed_batch' });
      expect(await stored(e.id)).toBeUndefined();
    });
    it('every accepted event is stored with the major and the SDK build of its own batch', async () => {
      expect(sent.length).toBeGreaterThan(20);
      for (const s of sent) expect(await stored(s.id), s.id).toEqual({ sdk_version: s.stamp.sdk, contract_version: s.stamp.v });
      const majors = (await db.admin('select contract_version, count(*)::int as n from trackmaru.events where site_id = $1 group by 1 order by 1', [site.siteId])).rows;
      expect(majors.map((m) => m.contract_version)).toEqual([1, 2]); // both majors really stored, neither rewritten
    });
    it('a row stored before is not rewritten', async () => {
      expect(await stored(preexisting)).toEqual({ sdk_version: '0.1.0', contract_version: 1 });
    });
  });

  describe('pages: MET-16 for the sampling 2 cohort', () => {
    it('meta states contract 2 and metrics_version 2', async () => {
      expect((await pages()).meta).toMatchObject({ contract: 2, metrics_version: 2 });
    });
    it('"/p": four counted, four sampling 1, one unknown; the missing snapshot is in neither', async () => {
      const r = (await pages()).data.rows.find((x) => x.path === '/p')!;
      expect(r.pageviews).toBe(10);
      expect(r.engagement_coverage).toMatchObject({ num: 9, den: 10 });
      expect(r.scroll).toEqual({ b0_24: 0, b25_49: 1, b50_74: 1, b75_99: 1, b100: 1, den: 4 }); // 30, 60, 80 (i9), 100 (i3)
      expect(r.scroll_sampling).toBe(2);
      expect(r.scroll_excluded).toEqual({ sampling_1: 4, unknown: 1 }); // i4, i5, i8, i10 / i6
      expect(invariant(r)).toBe(true);
      expect(r.active_ms_median).toBe(5000); // MET-08 still uses every snapshot
    });
    it('"/old": old-only path has den 0 with both instances excluded, and still full coverage', async () => {
      const r = (await pages()).data.rows.find((x) => x.path === '/old')!;
      expect(r.scroll).toEqual({ b0_24: 0, b25_49: 0, b50_74: 0, b75_99: 0, b100: 0, den: 0 });
      expect(r.scroll_excluded).toEqual({ sampling_1: 2, unknown: 0 });
      expect(r.engagement_coverage).toMatchObject({ num: 2, den: 2 });
    });
    it('filtered cohort (device=mobile): the invariant holds against the filtered coverage', async () => {
      const r = (await pages('&device=mobile')).data.rows.find((x) => x.path === '/p')!;
      expect(r.pageviews).toBe(2);
      expect(r.engagement_coverage).toMatchObject({ num: 2, den: 2 });
      expect(r.scroll).toMatchObject({ b50_74: 1, den: 1 });
      expect(r.scroll_excluded).toEqual({ sampling_1: 1, unknown: 0 });
      expect(invariant(r)).toBe(true);
    });
    it('every row of every view satisfies the invariant', async () => {
      for (const qs of ['', '&device=mobile', '&device=desktop']) for (const r of (await pages(qs)).data.rows) expect(invariant(r), `${qs} ${r.path}`).toBe(true);
    });
  });

  describe('exports carry the same facts', () => {
    it('query CSV: three cohort columns on every pages row, contract and metrics headers 2', async () => {
      const r = await exp(`kind=query_csv&endpoint=pages&${RANGE}`);
      expect(r.status).toBe(200);
      expect(r.headers['x-trackmaru-contract']).toBe('2');
      expect(r.headers['x-trackmaru-metrics-version']).toBe('2');
      const [header, ...lines] = parseCsv(r.text);
      const col = (name: string) => {
        const i = header!.indexOf(name);
        expect(i, `column ${name} in ${header!.join(',')}`).toBeGreaterThanOrEqual(0);
        return i;
      };
      const [cPath, cSampling, cOld, cUnknown, cDen] = ['rows.path', 'rows.scroll_sampling', 'rows.scroll_excluded.sampling_1', 'rows.scroll_excluded.unknown', 'rows.scroll.den'].map(col);
      const rows = lines.filter((l) => l[header!.indexOf('table')] === 'rows');
      expect(rows.length).toBe(3);
      for (const l of rows) expect(l[cSampling!]).toBe('2');
      const p = rows.find((l) => l[cPath!] === '/p')!;
      expect([p[cDen!], p[cOld!], p[cUnknown!]]).toEqual(['4', '4', '1']);
      const o = rows.find((l) => l[cPath!] === '/old')!;
      expect([o[cDen!], o[cOld!], o[cUnknown!]]).toEqual(['0', '2', '0']);
    });
    it('events JSONL: header is the exporting server (contract 2, metrics 2, format 1); each row keeps what it was received with', async () => {
      const r = await exp(`kind=events&${RANGE}`);
      expect(r.status).toBe(200);
      const { header, rows } = parseJsonl(r.text);
      expect(header).toMatchObject({ format_version: 1, contract: 2, metrics_version: 2 });
      const hv = validator('export', 'ExportHeader');
      expect(hv(header), JSON.stringify(hv.errors)).toBe(true);
      const rv = validator('export', 'ExportEventRow');
      const byId = new Map(rows.map((x) => [x.event_id, x]));
      for (const s of sent) {
        const row = byId.get(s.id)!;
        expect(rv(row), JSON.stringify(rv.errors)).toBe(true);
        expect([row.sdk_version, row.contract_version], s.id).toEqual([s.stamp.sdk, s.stamp.v]);
      }
      expect([byId.get(preexisting)!.sdk_version, byId.get(preexisting)!.contract_version]).toEqual(['0.1.0', 1]);
    });
    it('round trip: the JSONL loaded into an empty database gives the same pages rows, cohort split included', async () => {
      const { rows } = parseJsonl((await exp(`kind=events&${RANGE}`)).text);
      const db2 = await createTestDb();
      const srv2 = await startTestServer(db2, { stage: 'M2' });
      try {
        const owner2 = await setupOwner(srv2, db2);
        const s2 = (await createSite(owner2, { name: 'Cohort', timezone: 'UTC', origins: [ORIGIN] })).site.site_id;
        await loadEvents(db2, s2, rows);
        srv2.setNow('2026-11-25T00:00:00Z');
        const r2 = await owner2.get(`/api/v1/sites/${s2}/pages?${RANGE}`);
        expect(r2.status).toBe(200);
        expect((r2.json() as { data: unknown }).data).toEqual((await pages()).data);
      } finally {
        await srv2.close();
        await db2.drop();
      }
    });
  });
});
