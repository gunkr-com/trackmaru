// GET …/pages (query-api PageRow, metrics.md MET-08, 10, 12, 16). P fields come only from page instances whose
// pageview is in range; S fields only from sessions starting in range (exits == exit_rate.num ≤ den). Stage M2.
import { QUERY } from '@trackmaru/contracts/constants';
import type { Queryable } from '../db/pool.ts';
import type { SiteContext } from '../types.ts';
import { loadCohort } from './cohort.ts';
import { engagementCoverage, SCROLL_SAMPLING_REPORTED, scrollBuckets, scrollSampling, type ScrollBuckets } from './instances.ts';
import type { PageInstance } from './loaders.ts';
import { cohortMeta } from './meta.ts';
import type { Params } from './params.ts';
import { ratio, type Ratio } from './ratio.ts';
import { median, type Segment } from './sessions.ts';

export interface PageRow {
  path: string;
  group: string | null;
  pageviews: number;
  visitors: number;
  entries: number;
  exits: number;
  exit_rate: Ratio<'session'>;
  active_ms_median: number | null;
  visible_ms_median: number | null;
  /** MET-16 for the reported scroll sampling cohort only (never summed across sampling ids). */
  scroll: ScrollBuckets;
  scroll_sampling: number;
  /** Instances with a snapshot that `scroll` does not count. scroll.den + both = engagement_coverage.num. */
  scroll_excluded: { sampling_1: number; unknown: number };
  engagement_coverage: Ratio<'page_instance'>;
}

export function pageRows(instances: readonly PageInstance[], sessions: readonly Segment[], groupOf: (path: string) => string | null = () => null): PageRow[] {
  const P = new Map<string, PageInstance[]>();
  for (const i of instances) P.set(i.path, [...(P.get(i.path) ?? []), i]);
  const entries = new Map<string, number>();
  const exits = new Map<string, number>();
  const seenIn = new Map<string, number>(); // S sessions with ≥ 1 pageview of the path (exit_rate den)
  const inc = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const s of sessions) {
    if (s.orphan) continue;
    const pvs = s.events.filter((e) => e.type === 'pageview');
    inc(entries, pvs[0]!.path);
    inc(exits, pvs[pvs.length - 1]!.path);
    for (const path of new Set(pvs.map((e) => e.path))) inc(seenIn, path);
  }
  const paths = new Set([...P.keys(), ...seenIn.keys()]);
  return [...paths].map((path) => {
    const inst = P.get(path) ?? [];
    const snaps = inst.map((i) => i.latest).filter((x) => x !== null);
    // MET-16 cohort: classified from the selected snapshot's own sdk_version. An instance without a snapshot is in
    // neither count (it is engagement_coverage.den − num). MET-08 medians and MET-10 below keep using every snapshot.
    const counted: number[] = [];
    const excluded = { sampling_1: 0, unknown: 0 };
    for (const s of snaps) {
      const sampling = scrollSampling(s.sdk_version);
      if (sampling === SCROLL_SAMPLING_REPORTED) counted.push(s.scroll_pct);
      else if (sampling === 1) excluded.sampling_1++;
      else excluded.unknown++;
    }
    const ex = exits.get(path) ?? 0;
    return {
      path,
      group: groupOf(path),
      pageviews: inst.length,
      visitors: new Set(inst.map((i) => i.anon_id)).size,
      entries: entries.get(path) ?? 0,
      exits: ex,
      exit_rate: ratio(ex, seenIn.get(path) ?? 0, 'session'),
      active_ms_median: median(snaps.map((s) => s.active_ms)),
      visible_ms_median: median(snaps.map((s) => s.visible_ms)),
      scroll: scrollBuckets(counted),
      scroll_sampling: SCROLL_SAMPLING_REPORTED,
      scroll_excluded: excluded,
      engagement_coverage: engagementCoverage(inst.map((i) => i.latest)),
    };
  });
}

// ADR-015 Q7: pageviews ↓ → path ↑; limit (default rows_max 500); total_rows before the cut.
export function sortLimitPages(rows: readonly PageRow[], limit: number | undefined): { rows: PageRow[]; total_rows: number } {
  const sorted = [...rows].sort((a, b) => b.pageviews - a.pageviews || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { rows: sorted.slice(0, limit ?? QUERY.rows_max), total_rows: sorted.length };
}

export async function pages(q: Queryable, site: SiteContext, p: Params, now: Date, tzdata: string) {
  const c = await loadCohort(q, site, p);
  return { meta: await cohortMeta(q, site, p, c, now, tzdata), data: sortLimitPages(pageRows(c.P, c.S, c.groupOf), p.limit) };
}
