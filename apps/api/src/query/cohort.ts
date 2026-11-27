// One place that builds the S / P / E cohorts for a request (metrics.md 집합), with path rules applied
// retroactively (admin-api PathRules) and the M2 filters (ADR-015 Q1, N1):
// - source / device: a session SEGMENT matches when its entry pageview has that referrer host ("" = direct) /
//   device_type. S = matching segments that start in range; P = in-range pageview instances whose segment matches
//   (segments that started before the range included); E = in-range events of matching segments.
// - path_group: P = instances whose normalized path is in the group; E = events whose path is in the group;
//   S = sessions with ≥ 1 pageview in the group (all their events).
// Filters combine with AND. Bot / internal events never reach here (excluded by the loaders).
import type { PathRule } from '@trackmaru/contracts/admin';
import type { Queryable } from '../db/pool.ts';
import type { SiteContext } from '../types.ts';
import { bounds, loadInstances, sessionEvents, type Bounds, type PageInstance } from './loaders.ts';
import type { Params } from './params.ts';
import { applyPathRules } from './rules.ts';
import { segmentSessions, type QEvent, type Segment } from './sessions.ts';

export interface Filters {
  path_group: string | null;
  source: string | null;
  device: string | null;
}
export const NO_FILTERS: Filters = { path_group: null, source: null, device: null };

export interface CohortInstance extends PageInstance {
  group: string | null;
}

export interface Cohort {
  segments: Segment[]; // every loaded segment, paths normalized
  S: Segment[];
  P: CohortInstance[];
  E: QEvent[]; // in-range events of the loaded segments (orphans included when unfiltered)
  filters: Filters;
  groupOf: (normalizedPath: string) => string | null;
}

export function buildCohort(segments: readonly Segment[], instances: readonly PageInstance[], b: Bounds, rules: readonly PathRule[], filters: Filters): Cohort {
  const cache = new Map<string, { path: string; group: string | null }>();
  const map = (raw: string) => {
    let m = cache.get(raw);
    if (!m) cache.set(raw, (m = applyPathRules(rules, raw)));
    return m;
  };
  const groups = new Map<string, string | null>(); // normalized path → group
  const norm = (raw: string) => {
    const m = map(raw);
    groups.set(m.path, m.group);
    return m.path;
  };
  const segs = segments.map((s) => ({ ...s, events: s.events.map((e) => ({ ...e, path: norm(e.path) })) }));
  const groupOf = (path: string) => (groups.has(path) ? groups.get(path)! : map(path).group);

  const bySession = filters.source !== null || filters.device !== null;
  const entryOk = (s: Segment) => {
    if (!bySession) return true;
    const entry = s.events.find((e) => e.type === 'pageview');
    if (!entry) return false;
    if (filters.source !== null && (entry.referrer_host ?? null) !== (filters.source === '' ? null : filters.source)) return false;
    if (filters.device !== null && entry.device_type !== filters.device) return false;
    return true;
  };
  const segOfPage = new Map<string, Segment>();
  const segOfEvent = new Map<string, Segment>();
  for (const s of segs) {
    for (const e of s.events) {
      segOfEvent.set(e.event_id, s);
      if (e.type === 'pageview' && !segOfPage.has(e.page_id)) segOfPage.set(e.page_id, s);
    }
  }
  const pg = filters.path_group;

  const S = segs.filter(
    (s) => !s.orphan && s.start >= b.start && s.start < b.end && entryOk(s) && (pg === null || s.events.some((e) => e.type === 'pageview' && groupOf(e.path) === pg)),
  );
  const P = instances
    .map((i) => {
      const path = norm(i.path);
      return { ...i, path, group: groupOf(path) };
    })
    .filter((i) => {
      if (bySession) {
        const s = segOfPage.get(i.page_id);
        if (!s || !entryOk(s)) return false;
      }
      return pg === null || i.group === pg;
    });
  const E = segs
    .flatMap((s) => s.events)
    .filter((e) => e.t >= b.start && e.t < b.end)
    .filter((e) => (!bySession || entryOk(segOfEvent.get(e.event_id)!)) && (pg === null || groupOf(e.path) === pg));

  return { segments: segs, S, P, E, filters: { ...filters }, groupOf };
}

export async function loadPathRules(q: Queryable, siteId: string): Promise<PathRule[]> {
  return (await q.query<{ rule: PathRule }>('select rule from path_rules where site_id = $1 order by position', [siteId])).map((r) => r.rule);
}

export async function loadCohort(q: Queryable, site: SiteContext, p: Pick<Params, 'from' | 'to' | 'filters'>): Promise<Cohort & { b: Bounds; rules: PathRule[] }> {
  const b = await bounds(q, site.tz, p.from, p.to);
  const segments = segmentSessions(await sessionEvents(q, site.siteId, site.tz, b));
  const instances = await loadInstances(q, site.siteId, b);
  const rules = await loadPathRules(q, site.siteId);
  return { ...buildCohort(segments, instances, b, rules, p.filters ?? NO_FILTERS), b, rules };
}
