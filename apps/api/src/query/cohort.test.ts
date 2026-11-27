// S / P / E cohorts with path rules and filters (ADR-015 Q1, N1; admin-api PathRules). Pure part.
import { describe, expect, it } from 'vitest';
import type { PvRow } from './loaders.ts';
import { buildCohort, NO_FILTERS } from './cohort.ts';
import { segmentSessions, type QEvent } from './sessions.ts';

let n = 0;
const B = { start: Date.parse('2026-11-20T00:00:00Z'), end: Date.parse('2026-11-21T00:00:00Z') };
const ev = (sess: string, t: number, path: string, extra: Partial<QEvent> = {}): QEvent => {
  const event_id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  return {
    session_id: sess, event_id, t, type: 'pageview', interactive: null, anon_id: `a-${sess}`, local_date: '2026-11-20', page_id: `pg-${event_id}`,
    idp: 'persistent', path, referrer_host: null, query: {}, device_type: 'desktop', browser: 'chrome', os: 'macos', vw: 'lg', ...extra,
  };
};
const pvRows = (events: QEvent[]): PvRow[] =>
  events.filter((e) => e.type === 'pageview' && e.t >= B.start && e.t < B.end).map((e) => ({ page_id: e.page_id, path: e.path, anon_id: e.anon_id, session_id: e.session_id, t: e.t }));
const inst = (events: QEvent[]) => pvRows(events).map((p) => ({ ...p, latest: null, seqs: [1] }));
const H = 3_600_000;

const events = [
  // pre-range mobile session that continues into the range (starts 11-19 23:30)
  ev('pre', B.start - 30 * 60_000, '/order/1', { device_type: 'mobile' }), ev('pre', B.start + 60_000, '/order/2', { device_type: 'mobile' }),
  ev('d1', B.start + H, '/', { referrer_host: 'search.example' }), ev('d1', B.start + H + 1000, '/projects/a'),
  ev('d2', B.start + 2 * H, '/'),
];
const rules = [
  { kind: 'normalize' as const, pattern: '/order/:id' },
  { kind: 'group' as const, name: 'orders', pattern: '/order/*' },
  { kind: 'group' as const, name: 'projects', pattern: '/projects*' },
];

describe('buildCohort', () => {
  it('no filters: S = sessions starting in range, P = pageviews in range, paths normalized with groups', () => {
    const c = buildCohort(segmentSessions(events), inst(events), B, rules, NO_FILTERS);
    expect(c.S.map((s) => s.session_id)).toEqual(['d1', 'd2']);
    expect(c.P.map((p) => [p.path, p.group])).toEqual([['/order/:id', 'orders'], ['/', null], ['/projects/a', 'projects'], ['/', null]]);
    expect(c.E.filter((e) => e.type === 'pageview').length).toBe(4);
    expect(c.filters).toEqual({ path_group: null, source: null, device: null });
  });
  it('device: S by entry pageview; P and E include the segment that started BEFORE the range (N1)', () => {
    const c = buildCohort(segmentSessions(events), inst(events), B, rules, { path_group: null, source: null, device: 'mobile' });
    expect(c.S).toEqual([]);
    expect(c.P.map((p) => p.path)).toEqual(['/order/:id']);
    expect(c.E.map((e) => e.path)).toEqual(['/order/:id']);
  });
  it('source: exact referrer host of the entry pageview; "" = direct', () => {
    const s = buildCohort(segmentSessions(events), inst(events), B, rules, { path_group: null, source: 'search.example', device: null });
    expect(s.S.map((x) => x.session_id)).toEqual(['d1']);
    expect(s.P.map((p) => p.path)).toEqual(['/', '/projects/a']);
    const direct = buildCohort(segmentSessions(events), inst(events), B, rules, { path_group: null, source: '', device: null });
    expect(direct.S.map((x) => x.session_id)).toEqual(['d2']);
    expect(direct.P.map((p) => p.session_id)).toEqual(['pre', 'd2']);
  });
  it('path_group: P and E are the group paths; S = sessions with ≥ 1 group pageview (all their events)', () => {
    const c = buildCohort(segmentSessions(events), inst(events), B, rules, { path_group: 'projects', source: null, device: null });
    expect(c.S.map((x) => x.session_id)).toEqual(['d1']);
    expect(c.S[0]!.events.map((e) => e.path)).toEqual(['/', '/projects/a']);
    expect(c.P.map((p) => p.path)).toEqual(['/projects/a']);
    expect(c.E.map((e) => e.path)).toEqual(['/projects/a']);
    const none = buildCohort(segmentSessions(events), inst(events), B, rules, { path_group: 'nope', source: null, device: null });
    expect([none.S.length, none.P.length, none.E.length]).toEqual([0, 0, 0]);
  });
  it('filters combine with AND', () => {
    const c = buildCohort(segmentSessions(events), inst(events), B, rules, { path_group: 'projects', source: '', device: null });
    expect([c.S.length, c.P.length]).toEqual([0, 0]);
  });
});
