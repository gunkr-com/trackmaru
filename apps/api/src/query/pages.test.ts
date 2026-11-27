// PageRow (query-api PageRow): P fields (pageviews, visitors, active/visible medians, scroll, coverage) and S fields
// (entries, exits, exit_rate) per path, never mixed. Pure.
import { describe, expect, it } from 'vitest';
import type { PageInstance } from './loaders.ts';
import { pageRows, sortLimitPages } from './pages.ts';
import { segmentSessions, type QEvent } from './sessions.ts';

let n = 0;
const ev = (sess: string, t: number, path: string, type = 'pageview', extra: Partial<QEvent> = {}): QEvent => {
  const event_id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  return { session_id: sess, event_id, t, type, interactive: null, anon_id: `anon-${sess}`, local_date: '2026-11-20', page_id: `pg-${event_id}`, idp: 'persistent', path, ...extra };
};
const inst = (page_id: string, path: string, anon_id: string, snap: { a: number; v: number; s: number } | null, sdk = '0.2.0'): PageInstance => ({
  page_id, path, anon_id, session_id: 's', t: 0, seqs: snap ? [1, 2] : [1],
  latest: snap ? { event_id: `e-${page_id}`, seq: 2, t: 0, active_ms: snap.a, visible_ms: snap.v, scroll_pct: snap.s, final: true, sections: [], sdk_version: sdk } : null,
});
const T = (hhmmss: string) => Date.parse(`2026-11-20T${hhmmss}Z`);

describe('pageRows', () => {
  it('FX-01: "/" pv 3, visitors 2, entries 3, exits 2, exit 2/3, active 12000, visible 31000; "/projects" exits 1/1', () => {
    const P = [
      inst('p31', '/', 'A1', { a: 20_000, v: 40_000, s: 60 }), inst('p32', '/projects', 'A1', { a: 60_000, v: 90_000, s: 100 }),
      inst('p33', '/', 'A2', { a: 3_000, v: 5_000, s: 25 }), inst('p34', '/', 'A1', { a: 12_000, v: 31_000, s: 100 }),
    ];
    const S = segmentSessions([
      ev('s1', T('18:00:00'), '/'), ev('s1', T('18:00:40'), '/projects'), ev('s1', T('18:01:30'), '/projects', 'click'),
      ev('s2', T('19:00:00'), '/'), ev('s3', T('23:00:00'), '/'), ev('s3', T('23:00:30'), '/', 'click'),
    ]);
    const rows = pageRows(P, S);
    expect(rows.find((r) => r.path === '/')).toEqual({
      path: '/', group: null, pageviews: 3, visitors: 2, entries: 3, exits: 2,
      exit_rate: { num: 2, den: 3, den_type: 'session', low_sample: true, rate: 2 / 3 },
      active_ms_median: 12_000, visible_ms_median: 31_000,
      scroll: { b0_24: 0, b25_49: 1, b50_74: 1, b75_99: 0, b100: 1, den: 3 }, scroll_sampling: 2, scroll_excluded: { sampling_1: 0, unknown: 0 },
      engagement_coverage: { num: 3, den: 3, den_type: 'page_instance', low_sample: true, rate: 1 },
    });
    expect(rows.find((r) => r.path === '/projects')).toMatchObject({
      pageviews: 1, visitors: 1, entries: 0, exits: 1, exit_rate: { num: 1, den: 1 }, active_ms_median: 60_000, visible_ms_median: 90_000,
    });
  });
  it('FX-02 S2 11-20: "/a" has no P instance in range but ends the S session → pv 0, exits 1/1, coverage 0/0 null', () => {
    const P = [inst('p41', '/', 'A', null)];
    const S = segmentSessions([ev('s4', Date.parse('2026-11-21T07:50:00Z'), '/'), ev('s4', Date.parse('2026-11-21T08:10:00Z'), '/a')]);
    const rows = pageRows(P, S);
    expect(rows.find((r) => r.path === '/')).toMatchObject({ pageviews: 1, entries: 1, exits: 0, exit_rate: { num: 0, den: 1 } });
    expect(rows.find((r) => r.path === '/a')).toMatchObject({
      pageviews: 0, visitors: 0, entries: 0, exits: 1, exit_rate: { num: 1, den: 1 },
      active_ms_median: null, visible_ms_median: null, scroll: { den: 0 }, engagement_coverage: { num: 0, den: 0, rate: null },
    });
  });
  it('FX-02 S2 11-21: P only ("/a"), no S → exit_rate 0/0 null, no "/" row', () => {
    const rows = pageRows([inst('p42', '/a', 'A', null)], []);
    expect(rows.map((r) => r.path)).toEqual(['/a']);
    expect(rows[0]!.exit_rate).toMatchObject({ num: 0, den: 0, rate: null });
  });
  it('FX-06: "/six" active null with coverage 0/1 rate 0; a path seen twice in one session counts that session once', () => {
    const rows = pageRows([inst('p61', '/six', 'A', null), inst('p62', '/seven', 'A', { a: 9_000, v: 12_000, s: 50 })], segmentSessions([
      ev('x', T('18:00:00'), '/six'), ev('x', T('18:01:00'), '/seven'), ev('x', T('18:02:00'), '/six'),
    ]));
    expect(rows.find((r) => r.path === '/six')).toMatchObject({ active_ms_median: null, engagement_coverage: { num: 0, den: 1, rate: 0 }, entries: 1, exits: 1, exit_rate: { num: 1, den: 1 } });
    expect(rows.find((r) => r.path === '/seven')).toMatchObject({ active_ms_median: 9_000, exits: 0, exit_rate: { num: 0, den: 1 } });
  });
});

describe('sortLimitPages (ADR-015 Q7: pageviews ↓ → path ↑, limit default 500, total before limit)', () => {
  it('orders and cuts', () => {
    const rows = pageRows([inst('a', '/b', 'A', null), inst('b', '/a', 'A', null), inst('c', '/c', 'A', null), inst('d', '/c', 'B', null)], []);
    expect(sortLimitPages(rows, undefined).rows.map((r) => r.path)).toEqual(['/c', '/a', '/b']);
    expect(sortLimitPages(rows, 2)).toMatchObject({ total_rows: 3, rows: [{ path: '/c' }, { path: '/a' }] });
  });
});

describe('pageRows: MET-16 counts the scroll sampling 2 cohort only (metrics_version 2)', () => {
  const invariant = (r: ReturnType<typeof pageRows>[number]) => r.scroll.den + r.scroll_excluded.sampling_1 + r.scroll_excluded.unknown === r.engagement_coverage.num;

  it('mixed path: 0.2.0 counted, 0.1.0 and an unregistered build excluded, a missing snapshot is neither', () => {
    const P = [
      inst('m1', '/m', 'A', { a: 1000, v: 2000, s: 30 }), inst('m2', '/m', 'B', { a: 2000, v: 3000, s: 60 }), inst('m3', '/m', 'C', { a: 3000, v: 4000, s: 100 }),
      inst('m4', '/m', 'D', { a: 4000, v: 5000, s: 10 }, '0.1.0'), inst('m5', '/m', 'E', { a: 5000, v: 6000, s: 100 }, '0.1.0'),
      inst('m6', '/m', 'F', { a: 6000, v: 7000, s: 50 }, '0.3.0'), inst('m7', '/m', 'G', null),
    ];
    const [row] = pageRows(P, []);
    expect(row!.scroll).toEqual({ b0_24: 0, b25_49: 1, b50_74: 1, b75_99: 0, b100: 1, den: 3 });
    expect(row!.scroll_sampling).toBe(2);
    expect(row!.scroll_excluded).toEqual({ sampling_1: 2, unknown: 1 });
    // every other P field still uses all six snapshots (MET-08) and all seven instances (MET-10)
    expect(row!.engagement_coverage).toMatchObject({ num: 6, den: 7 });
    expect(row!.active_ms_median).toBe(3500);
    expect(row!.visible_ms_median).toBe(4500);
    expect(row!.pageviews).toBe(7);
    expect(invariant(row!)).toBe(true);
  });
  it('old-only path: no sampling-2 data (den 0) is not "no snapshot"; the old values are never put in the buckets', () => {
    const [row] = pageRows([inst('o1', '/o', 'A', { a: 1, v: 1, s: 100 }, '0.1.0'), inst('o2', '/o', 'B', { a: 1, v: 1, s: 55 }, '0.1.0')], []);
    expect(row!.scroll).toEqual({ b0_24: 0, b25_49: 0, b50_74: 0, b75_99: 0, b100: 0, den: 0 });
    expect(row!.scroll_excluded).toEqual({ sampling_1: 2, unknown: 0 });
    expect(row!.engagement_coverage).toMatchObject({ num: 2, den: 2 });
  });
  it('unknown-only and no-snapshot-only paths', () => {
    const rows = pageRows([inst('u1', '/u', 'A', { a: 1, v: 1, s: 40 }, '0.0.0-dev'), inst('n1', '/n', 'B', null)], []);
    expect(rows.find((r) => r.path === '/u')).toMatchObject({ scroll: { den: 0 }, scroll_excluded: { sampling_1: 0, unknown: 1 }, engagement_coverage: { num: 1, den: 1 } });
    expect(rows.find((r) => r.path === '/n')).toMatchObject({ scroll: { den: 0 }, scroll_sampling: 2, scroll_excluded: { sampling_1: 0, unknown: 0 }, engagement_coverage: { num: 0, den: 1 } });
  });
  it('the row invariant holds for every row of a seeded mix', () => {
    let seed = 7;
    const r = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);
    const versions = ['0.2.0', '0.2.0', '0.1.0', '9.9.9', '0.0.0-dev'];
    const P = Array.from({ length: 400 }, (_, i) =>
      inst(`x${i}`, `/p${Math.floor(r() * 9)}`, `a${Math.floor(r() * 50)}`, r() < 0.2 ? null : { a: 1, v: 1, s: Math.floor(r() * 101) }, versions[Math.floor(r() * versions.length)]!),
    );
    const rows = pageRows(P, []);
    expect(rows.length).toBe(9);
    for (const row of rows) expect(invariant(row), row.path).toBe(true);
    expect(rows.reduce((n, x) => n + x.scroll.den, 0)).toBe(P.filter((i) => i.latest?.sdk_version === '0.2.0').length);
    expect(rows.reduce((n, x) => n + x.scroll_excluded.unknown, 0)).toBe(P.filter((i) => i.latest && !['0.1.0', '0.2.0'].includes(i.latest.sdk_version)).length);
  });
});
