// sections (MET-13..15, P) and transitions (S) for one path. Pure.
import { describe, expect, it } from 'vitest';
import type { SectionSnap } from './instances.ts';
import type { PageInstance } from './loaders.ts';
import { sectionRows, transitionsData, type ClickRow } from './sections.ts';
import { segmentSessions, type QEvent } from './sessions.ts';

const sec = (id: string, seen: boolean, vis_ms: number, act_ms: number, max_run_ms: number): SectionSnap => ({ id, seen, vis_ms, act_ms, max_run_ms, first_ms: seen ? 0 : null });
const inst = (page_id: string, sections: SectionSnap[] | null): PageInstance => ({
  page_id, path: '/', anon_id: 'A', session_id: 's', t: 0, seqs: [1],
  latest: sections === null ? null : { event_id: `e-${page_id}`, seq: 2, t: 0, active_ms: 0, visible_ms: 0, scroll_pct: 0, final: true, sections, sdk_version: '0.2.0' },
});

describe('sectionRows', () => {
  // FX-01 "/" instances p31, p33, p34 (p34 has the contact click)
  const fx01 = [
    inst('p31', [sec('hero', true, 8000, 6000, 8000), sec('projects', true, 500, 500, 500), sec('contact', false, 0, 0, 0)]),
    inst('p33', [sec('hero', true, 3000, 3000, 3000), sec('projects', false, 0, 0, 0), sec('contact', false, 0, 0, 0)]),
    inst('p34', [sec('hero', true, 2000, 0, 2000), sec('projects', true, 1500, 0, 1500), sec('contact', true, 4000, 4000, 4000)]),
  ];
  const clicks: ClickRow[] = [{ page_id: 'p34', event_id: 'c1', section: 'contact' }, { page_id: 'p99', event_id: 'c2', section: 'hero' }];

  it('FX-01 "/": hero 3/3/3, projects seen 2/3 exposed 1/3 glimpsed 1/2 vis 1500, contact 1/3 vis 4000; order inventory ↓ id ↑', () => {
    const { marking_present, sections } = sectionRows(fx01, clicks);
    expect(marking_present).toBe(true);
    expect(sections.map((s) => s.id)).toEqual(['contact', 'hero', 'projects']);
    const by = Object.fromEntries(sections.map((s) => [s.id, s]));
    expect(by.hero).toEqual({
      id: 'hero', inventory: 3,
      seen: { num: 3, den: 3, den_type: 'section_inventory', low_sample: true, rate: 1 },
      exposed: { num: 3, den: 3, den_type: 'section_inventory', low_sample: true, rate: 1 },
      glimpsed_of_seen: { num: 0, den: 3, den_type: 'section_seen', low_sample: true, rate: 0 },
      vis_ms_median: 3000, act_ms_median: 3000, clicks: 0, goals: [],
    });
    expect(by.projects).toMatchObject({ seen: { num: 2, den: 3 }, exposed: { num: 1, den: 3 }, glimpsed_of_seen: { num: 1, den: 2 }, vis_ms_median: 1500, act_ms_median: 0 });
    expect(by.contact).toMatchObject({ seen: { num: 1, den: 3 }, exposed: { num: 1, den: 3 }, glimpsed_of_seen: { num: 0, den: 1 }, vis_ms_median: 4000, act_ms_median: 4000, clicks: 1 });
  });
  it('exposure at query time: max_run 999 is glimpsed, 1000 exposed (FX-14 boundary); no exposed → medians null', () => {
    const { sections } = sectionRows([inst('a', [sec('s', true, 999, 999, 999)]), inst('b', [sec('s', true, 1000, 900, 1000)])], []);
    expect(sections[0]).toMatchObject({ exposed: { num: 1, den: 2 }, glimpsed_of_seen: { num: 1, den: 2 }, vis_ms_median: 1000, act_ms_median: 900 });
    expect(sectionRows([inst('c', [sec('s', true, 400, 400, 400)])], []).sections[0]).toMatchObject({ vis_ms_median: null, act_ms_median: null });
  });
  it('no snapshot / empty section list → marking_present false, no rows', () => {
    expect(sectionRows([inst('x', null), inst('y', [])], [])).toEqual({ marking_present: false, sections: [] });
  });
  it('more than 50 section ids across instances → top 50 by inventory ↓ then id ↑ (schema maxItems 50)', () => {
    const many = Array.from({ length: 60 }, (_, i) => sec(`s${String(i).padStart(2, '0')}`, true, 1, 1, 1));
    const { sections } = sectionRows([inst('a', many.slice(0, 50)), inst('b', many.slice(10, 60))], []);
    expect(sections).toHaveLength(50);
    expect(sections[0]!.id).toBe('s10'); // inventory 2 (s10..s49) come first
    expect(sections[39]!.id).toBe('s49');
    expect(sections[40]!.id).toBe('s00');
  });
});

describe('QSEC-DUP01: one snapshot listing the same section id twice (schema allows it)', () => {
  const hero = (seen: boolean, run: number) => sec('hero', seen, run, run, run);
  const cases = [
    { name: 'exposed entry first', list: [hero(true, 2000), hero(true, 0)], exposed: true },
    { name: 'glimpsed entry first', list: [hero(true, 0), hero(true, 2000)], exposed: false },
  ];
  for (const c of cases) {
    it(`${c.name}: the instance counts once and the FIRST entry decides (inventory 1, exposed xor glimpsed)`, () => {
      const r = sectionRows([inst('p1', c.list)], []).sections[0]!;
      expect(r.inventory).toBe(1);
      expect(r.seen).toMatchObject({ num: 1, den: 1 });
      expect(r.exposed).toMatchObject({ num: c.exposed ? 1 : 0, den: 1 });
      expect(r.glimpsed_of_seen).toMatchObject({ num: c.exposed ? 0 : 1, den: 1 });
      expect(r.vis_ms_median).toBe(c.exposed ? 2000 : null); // fields of the chosen entry only, no max of both
    });
  }
});

describe('transitionsData', () => {
  let n = 0;
  const pv = (sess: string, t: number, path: string): QEvent => {
    const event_id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    return { session_id: sess, event_id, t, type: 'pageview', interactive: null, anon_id: 'A', local_date: '', page_id: event_id, idp: 'persistent', path };
  };
  const T0 = Date.parse('2026-11-20T18:00:00Z');
  const S = segmentSessions([
    pv('s1', T0, '/'), pv('s1', T0 + 40_000, '/projects'),
    pv('s2', T0, '/'), pv('s3', T0, '/'),
    pv('s4', T0, '/b'), pv('s4', T0 + 1000, '/'), pv('s4', T0 + 2000, '/'), pv('s4', T0 + 3000, '/a'),
  ]);
  it('FX-01-like "/": entries, exits, adjacent pairs (self pair counted), count ↓ path ↑', () => {
    expect(transitionsData(S, '/', undefined)).toEqual({
      path: '/', entries: 3, exits: 2,
      previous: [{ path: '/', count: 1 }, { path: '/b', count: 1 }],
      next: [{ path: '/', count: 1 }, { path: '/a', count: 1 }, { path: '/projects', count: 1 }],
    });
  });
  it('"/projects": previous "/" 1, exits 1; top cuts', () => {
    expect(transitionsData(S, '/projects', undefined)).toEqual({ path: '/projects', entries: 0, exits: 1, previous: [{ path: '/', count: 1 }], next: [] });
    expect(transitionsData(S, '/', 1).next).toEqual([{ path: '/', count: 1 }]);
  });
  it('unknown path → zeros and empty lists', () => {
    expect(transitionsData(S, '/u/[num]', undefined)).toEqual({ path: '/u/[num]', entries: 0, exits: 0, previous: [], next: [] });
  });
});
