// goal-metrics (MET-17..21) and section-goal rows (MET-20), ADR-015 Q4/Q5. Pure, FX-01 / FX-02 / FX-09 by hand.
import type { GoalRule } from '@trackmaru/contracts/admin';
import { describe, expect, it } from 'vitest';
import { clickWithoutExposure, goalSummary, sectionGoalRows, type EEvent, type Goal, type GoalClick } from './goals.ts';
import type { SectionSnap } from './instances.ts';
import type { PageInstance } from './loaders.ts';
import { segmentSessions, type QEvent } from './sessions.ts';

let n = 0;
const ev = (sess: string, t: number, type: string, path: string, page_id: string, anon: string, props: Record<string, unknown> | null = null): QEvent => {
  const event_id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  return { session_id: sess, event_id, t, type, interactive: null, anon_id: anon, local_date: '', page_id, idp: 'persistent', path, props };
};
const T = (hhmmss: string) => Date.parse(`2026-11-20T${hhmmss}Z`);
const sec = (id: string, seen: boolean, run: number): SectionSnap => ({ id, seen, vis_ms: run, act_ms: run, max_run_ms: run, first_ms: seen ? 0 : null });
const inst = (page_id: string, path: string, sections: SectionSnap[]): PageInstance => ({
  page_id, path, anon_id: 'A', session_id: 's', t: 0, seqs: [1, 2],
  latest: { event_id: `e-${page_id}`, seq: 2, t: 0, active_ms: 0, visible_ms: 0, scroll_pct: 0, final: true, sections, sdk_version: '0.2.0' },
});
const goal = (goal_id: string, name: string, kind: Goal['kind'], rule: GoalRule): Goal => ({ goal_id, name, kind, rule });

// FX-01 (engagement omitted from S events — irrelevant to goals)
const resume = { kind: 'download', dpath: '/files/resume.pdf', ext: 'pdf', section: 'list' };
const social = { kind: 'outbound', host: 'social.example', section: 'contact' };
const S = segmentSessions([
  ev('s1', T('18:00:00'), 'pageview', '/', 'p31', 'A1'), ev('s1', T('18:00:40'), 'pageview', '/projects', 'p32', 'A1'),
  ev('s1', T('18:01:30'), 'click', '/projects', 'p32', 'A1', resume),
  ev('s2', T('19:00:00'), 'pageview', '/', 'p33', 'A2'),
  ev('s3', T('23:00:00'), 'pageview', '/', 'p34', 'A1'), ev('s3', T('23:00:30'), 'click', '/', 'p34', 'A1', social),
]);
const E: EEvent[] = S.flatMap((s) => s.events).map((e) => ({ type: e.type, path: e.path, props: e.props ?? {} }));
const P = [
  inst('p31', '/', [sec('hero', true, 8000), sec('projects', true, 500), sec('contact', false, 0)]),
  inst('p32', '/projects', [sec('list', true, 40_000)]),
  inst('p33', '/', [sec('hero', true, 3000), sec('projects', false, 0), sec('contact', false, 0)]),
  inst('p34', '/', [sec('hero', true, 2000), sec('projects', true, 1500), sec('contact', true, 4000)]),
];
const clicks: GoalClick[] = [
  { page_id: 'p32', event_id: 'c1', section: 'list', props: resume },
  { page_id: 'p34', event_id: 'c2', section: 'contact', props: social },
];
const G_res = goal('00000000-0000-4000-8000-000000000a01', 'Resume download click', 'intent', { type: 'click', kind: 'download', dpath: '/files/resume*' });
const G_soc = goal('00000000-0000-4000-8000-000000000a02', 'Social channel move', 'channel_move', { type: 'click', kind: 'outbound', host: 'social.example' });
const G_proj = goal('00000000-0000-4000-8000-000000000a03', 'Projects visit', 'content', { type: 'pageview_path', match: 'prefix', value: '/projects' });
const r = (num: number, den: number, den_type: string) => ({ num, den, den_type, low_sample: true, rate: den === 0 ? null : num / den });

describe('goalSummary (FX-01)', () => {
  it('G_res: events 1, sessions 1/3, visitors 1/2, by_section /projects·list 1/1, entry "/" 1/3, visited "/" 1/3 and "/projects" 1/1', () => {
    expect(goalSummary(G_res, { sessions: S, events: E, instances: P, clicks }, undefined)).toEqual({
      goal_id: G_res.goal_id, name: G_res.name, kind: 'intent', events: 1,
      sessions: r(1, 3, 'session'), visitors: r(1, 2, 'visitor'),
      by_section: [{ path: '/projects', section: 'list', conversion: r(1, 1, 'section_exposed') }],
      by_entry_page: [{ path: '/', conversion: r(1, 3, 'session') }],
      by_visited_page: [{ path: '/', conversion: r(1, 3, 'session') }, { path: '/projects', conversion: r(1, 1, 'session') }],
    });
  });
  it('G_soc: by_section "/"·contact 1/1 (fixture), visited "/" 1/3 and "/projects" 0/1 (num 0 rows kept)', () => {
    const g = goalSummary(G_soc, { sessions: S, events: E, instances: P, clicks }, undefined);
    expect(g).toMatchObject({ events: 1, sessions: r(1, 3, 'session'), visitors: r(1, 2, 'visitor') });
    expect(g.by_section).toEqual([{ path: '/', section: 'contact', conversion: r(1, 1, 'section_exposed') }]);
    expect(g.by_visited_page).toEqual([{ path: '/', conversion: r(1, 3, 'session') }, { path: '/projects', conversion: r(0, 1, 'session') }]);
  });
  it('G_proj: events 1, sessions 1/3; the /projects pageview itself is not "after /projects" (ADR-015 Q4) → 0/1; no section rows', () => {
    const g = goalSummary(G_proj, { sessions: S, events: E, instances: P, clicks }, undefined);
    expect(g).toMatchObject({ events: 1, sessions: r(1, 3, 'session'), visitors: r(1, 2, 'visitor'), by_section: [] });
    expect(g.by_visited_page).toEqual([{ path: '/', conversion: r(1, 3, 'session') }, { path: '/projects', conversion: r(0, 1, 'session') }]);
  });
  it('top cuts the path rows', () => {
    expect(goalSummary(G_res, { sessions: S, events: E, instances: P, clicks }, 1).by_visited_page).toEqual([{ path: '/', conversion: r(1, 3, 'session') }]);
  });
});

describe('FX-02 cross-midnight conversion (I-GOAL-02): S sees the whole session, E only the period', () => {
  const s4 = segmentSessions([
    ev('s4', Date.parse('2026-11-21T07:50:00Z'), 'pageview', '/', 'p41', 'A'), ev('s4', Date.parse('2026-11-21T08:10:00Z'), 'pageview', '/a', 'p42', 'A'),
    ev('s4', Date.parse('2026-11-21T08:12:00Z'), 'click', '/a', 'p42', 'A', { kind: 'outbound', host: 'social.example' }),
  ]);
  it('11-20: events 0 (click is on 11-21), sessions 1/1; 11-21: events 1, sessions 0/0 → null', () => {
    expect(goalSummary(G_soc, { sessions: s4, events: [], instances: [], clicks: [] }, undefined)).toMatchObject({ events: 0, sessions: r(1, 1, 'session'), visitors: r(1, 1, 'visitor') });
    const d21 = goalSummary(G_soc, { sessions: [], events: [{ type: 'click', path: '/a', props: { kind: 'outbound', host: 'social.example' } }], instances: [], clicks: [] }, undefined);
    expect(d21).toMatchObject({ events: 1, sessions: r(0, 0, 'session'), visitors: r(0, 0, 'visitor') });
  });
});

describe('MET-20 section goals and click_without_exposure (FX-09, ADR-015 Q5)', () => {
  const tagged = { kind: 'tagged', label: 'cta', section: 'tall' };
  const G_cta = goal('00000000-0000-4000-8000-000000000a09', 'CTA', 'channel_move', { type: 'click', label: 'cta' });
  const P9 = [inst('pv1', '/', [sec('tall', true, 1500), sec('fast', true, 400)]), inst('pv2', '/', [sec('tall', true, 1500), sec('fast', true, 400)])];
  it('FX-09: tall exposed in both instances, goal click in pv1 → 1/2 low_sample', () => {
    expect(sectionGoalRows([G_cta], P9, [{ page_id: 'pv1', event_id: 'x', section: 'tall', props: tagged }], '/')).toEqual(
      new Map([['tall', [{ goal_id: G_cta.goal_id, name: 'CTA', conversion: r(1, 2, 'section_exposed'), click_without_exposure: 0 }]]]),
    );
  });
  it('a goal click in a section that was NOT exposed leaves the numerator and counts in click_without_exposure', () => {
    const c = [{ page_id: 'pv1', event_id: 'x', section: 'fast', props: { ...tagged, section: 'fast' } }];
    expect(sectionGoalRows([G_cta], P9, c, '/').get('fast')).toEqual([{ goal_id: G_cta.goal_id, name: 'CTA', conversion: r(0, 0, 'section_exposed'), click_without_exposure: 1 }]);
    expect(clickWithoutExposure([G_cta], P9, c)).toBe(1);
  });
  it('data-quality cwe: union over goals, distinct (instance, section); non-goal clicks ignored', () => {
    const G_any = goal('00000000-0000-4000-8000-000000000a10', 'Any tagged', 'intent', { type: 'click', kind: 'tagged' });
    const c = [
      { page_id: 'pv1', event_id: 'x', section: 'fast', props: { ...tagged, section: 'fast' } },
      { page_id: 'pv1', event_id: 'y', section: 'fast', props: { ...tagged, section: 'fast' } },
      { page_id: 'pv2', event_id: 'z', section: 'fast', props: { kind: 'outbound', host: 'x.example', section: 'fast' } },
    ];
    expect(clickWithoutExposure([G_cta, G_any], P9, c)).toBe(1);
  });
});

describe('QSEC-DUP01: goals, section rows and data-quality agree on the first entry per id', () => {
  const hero = (run: number) => sec('hero', true, run);
  const G = goal('00000000-0000-4000-8000-000000000a11', 'CTA', 'intent', { type: 'click', label: 'cta' });
  const c: GoalClick[] = [{ page_id: 'p1', event_id: 'x', section: 'hero', props: { kind: 'tagged', label: 'cta', section: 'hero' } }];
  for (const [name, list, exposed] of [['exposed first', [hero(2000), hero(0)], true], ['glimpsed first', [hero(0), hero(2000)], false]] as const) {
    it(name, () => {
      const P = [inst('p1', '/', [...list])];
      expect(sectionGoalRows([G], P, c, '/').get('hero')).toEqual([
        { goal_id: G.goal_id, name: 'CTA', conversion: r(exposed ? 1 : 0, exposed ? 1 : 0, 'section_exposed'), click_without_exposure: exposed ? 0 : 1 },
      ]);
      expect(clickWithoutExposure([G], P, c)).toBe(exposed ? 0 : 1);
      expect(goalSummary(G, { sessions: [], events: [], instances: P, clicks: c }, undefined).by_section).toEqual([
        { path: '/', section: 'hero', conversion: r(exposed ? 1 : 0, exposed ? 1 : 0, 'section_exposed') },
      ]);
    });
  }
});
