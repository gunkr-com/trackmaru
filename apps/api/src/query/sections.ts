// GET …/pages/{key}/sections (MET-13..15 over P) and …/pages/{key}/transitions (adjacent pageview pairs in S).
// The path comes only from c.var.pagePath (decoded once by the backend raw guard). Stage M2.
// Section rows come from the instances' LATEST snapshot section lists; exposure is decided here (max_run ≥ 1000).
import { EVENT, QUERY } from '@trackmaru/contracts/constants';
import type { Queryable } from '../db/pool.ts';
import type { SiteContext } from '../types.ts';
import { isExposed, uniqueSections } from './instances.ts';
import { loadCohort } from './cohort.ts';
import type { PageInstance } from './loaders.ts';
import { cohortMeta } from './meta.ts';
import type { Params } from './params.ts';
import { ratio, type Ratio } from './ratio.ts';
import { median, type Segment } from './sessions.ts';
import { loadGoalClicks, loadGoals, sectionGoalRows } from './goals.ts';

export interface ClickRow {
  page_id: string;
  event_id: string;
  section: string | null;
}

export interface SectionRow {
  id: string;
  inventory: number;
  seen: Ratio<'section_inventory'>;
  exposed: Ratio<'section_inventory'>;
  glimpsed_of_seen: Ratio<'section_seen'>;
  vis_ms_median: number | null;
  act_ms_median: number | null;
  clicks: number;
  goals: unknown[]; // SectionGoalRow, filled by goal evaluation (M2-05)
}

const MAX_SECTIONS = EVENT.max_sections; // = query-api SectionsData.sections maxItems 50 (ADR-015 Q7)

export function sectionRows(instances: readonly PageInstance[], clicks: readonly ClickRow[]): { marking_present: boolean; sections: SectionRow[] } {
  const pages = new Set(instances.map((i) => i.page_id));
  const acc = new Map<string, { inventory: number; seen: number; exposed: number; glimpsed: number; vis: number[]; act: number[] }>();
  let marking = false;
  for (const i of instances) {
    for (const s of uniqueSections(i.latest?.sections ?? [])) {
      marking = true;
      const a = acc.get(s.id) ?? { inventory: 0, seen: 0, exposed: 0, glimpsed: 0, vis: [], act: [] };
      const exp = isExposed(s);
      a.inventory++;
      if (s.seen) a.seen++;
      if (exp) {
        a.exposed++;
        a.vis.push(s.vis_ms);
        a.act.push(s.act_ms);
      }
      if (s.seen && !exp) a.glimpsed++;
      acc.set(s.id, a);
    }
  }
  const clickCount = new Map<string, number>();
  for (const c of clicks) if (c.section && pages.has(c.page_id)) clickCount.set(c.section, (clickCount.get(c.section) ?? 0) + 1);
  const sections = [...acc]
    .map(([id, a]) => ({
      id,
      inventory: a.inventory,
      seen: ratio(a.seen, a.inventory, 'section_inventory'),
      // exposed instances are counted among the inventory; glimpsed ⊆ seen by construction
      exposed: ratio(a.exposed, a.inventory, 'section_inventory'),
      glimpsed_of_seen: ratio(a.glimpsed, a.seen, 'section_seen'),
      vis_ms_median: median(a.vis),
      act_ms_median: median(a.act),
      clicks: clickCount.get(id) ?? 0,
      goals: [],
    }))
    .sort((x, y) => y.inventory - x.inventory || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
    .slice(0, MAX_SECTIONS);
  return { marking_present: marking, sections };
}

export function transitionsData(sessions: readonly Segment[], path: string, top: number | undefined) {
  let entries = 0;
  let exits = 0;
  const prev = new Map<string, number>();
  const next = new Map<string, number>();
  const inc = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const s of sessions) {
    if (s.orphan) continue;
    const pvs = s.events.filter((e) => e.type === 'pageview').map((e) => e.path);
    if (pvs[0] === path) entries++;
    if (pvs[pvs.length - 1] === path) exits++;
    for (let i = 1; i < pvs.length; i++) {
      if (pvs[i] === path) inc(prev, pvs[i - 1]!);
      if (pvs[i - 1] === path) inc(next, pvs[i]!);
    }
  }
  const n = top ?? QUERY.top_n_default;
  const list = (m: Map<string, number>) =>
    [...m].map(([p, count]) => ({ path: p, count })).sort((a, b) => b.count - a.count || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).slice(0, n);
  return { path, entries, exits, previous: list(prev), next: list(next) };
}

export async function sections(q: Queryable, site: SiteContext, path: string, p: Params, now: Date, tzdata: string) {
  const c = await loadCohort(q, site, p);
  const mine = c.P.filter((i) => i.path === path); // c.P paths are normalized, as is the decoded key
  const clicks = await loadGoalClicks(q, site.siteId, mine.map((i) => i.page_id));
  const { marking_present, sections: list } = sectionRows(mine, clicks);
  const goalRows = sectionGoalRows(await loadGoals(q, site.siteId), mine, clicks, path);
  for (const row of list) row.goals = goalRows.get(row.id) ?? [];
  return { meta: await cohortMeta(q, site, p, c, now, tzdata), data: { path, marking_present, sections: list } };
}

export async function transitions(q: Queryable, site: SiteContext, path: string, p: Params, now: Date, tzdata: string) {
  const c = await loadCohort(q, site, p);
  return { meta: await cohortMeta(q, site, p, c, now, tzdata), data: transitionsData(c.S, path, p.top) };
}
