// GET …/goal-metrics (query-api GoalMetricsData; metrics.md MET-17..21; ADR-015 Q4/Q5/Q7). Goal rules are applied
// at query time to stored events (retroactive). Cohorts per field: events = E (count only), sessions / visitors /
// by_entry_page / by_visited_page = S (whole session, even after `to`), by_section = P. Stage M2.
import type { GoalRule } from '@trackmaru/contracts/admin';
import { QUERY } from '@trackmaru/contracts/constants';
import type { Queryable } from '../db/pool.ts';
import type { SiteContext } from '../types.ts';
import { isExposed, uniqueSections } from './instances.ts';
import { loadCohort, loadPathRules } from './cohort.ts';
import { bounds, type Bounds, type PageInstance } from './loaders.ts';
import { cohortMeta } from './meta.ts';
import type { Params } from './params.ts';
import { ratio, type Ratio } from './ratio.ts';
import { applyPathRules, matchGoal, type RuleEvent } from './rules.ts';
import type { ClickRow } from './sections.ts';
import { sessionVisitors, type QEvent, type Segment } from './sessions.ts';

export type GoalKind = 'intent' | 'channel_move' | 'completion' | 'content';
export interface Goal {
  goal_id: string;
  name: string;
  kind: GoalKind;
  rule: GoalRule;
}
export type EEvent = RuleEvent;
export interface GoalClick extends ClickRow {
  props: Record<string, unknown>;
}
export interface GoalContext {
  sessions: readonly Segment[]; // S
  events: readonly EEvent[]; // E (bot / internal excluded)
  instances: readonly PageInstance[]; // P
  clicks: readonly GoalClick[]; // clicks of P instances
}

const asRule = (e: QEvent): RuleEvent => ({ type: e.type, path: e.path, props: e.props ?? {} });
const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function pathRows(m: Map<string, { num: number; den: number }>, top: number) {
  return [...m]
    .map(([path, v]) => ({ path, conversion: ratio(v.num, v.den, 'session') }))
    .sort((a, b) => b.conversion.den - a.conversion.den || b.conversion.num - a.conversion.num || byPath(a.path, b.path))
    .slice(0, top);
}

const exposedIn = (i: PageInstance, section: string) => {
  const s = uniqueSections(i.latest?.sections ?? []).find((x) => x.id === section);
  return s !== undefined && isExposed(s);
};

// MET-20 per (path, section) for one click goal: den = P instances of the path with the section exposed,
// num = those with a matching goal click in that section, cwe = non-exposed instances with such a click.
function sectionStats(goal: Goal, instances: readonly PageInstance[], clicks: readonly GoalClick[]) {
  const out = new Map<string, { path: string; section: string; num: number; den: number; cwe: number }>();
  if (goal.rule.type !== 'click') return out;
  const inst = new Map(instances.map((i) => [i.page_id, i]));
  const clicked = new Map<string, Set<string>>(); // "path\u0000section" → page ids with a matching click
  for (const c of clicks) {
    const i = inst.get(c.page_id);
    if (!i || !c.section || !matchGoal(goal.rule, { type: 'click', path: i.path, props: c.props })) continue;
    const k = `${i.path}\u0000${c.section}`;
    clicked.set(k, (clicked.get(k) ?? new Set()).add(i.page_id));
  }
  for (const [k, pages] of clicked) {
    const [path, section] = k.split('\u0000') as [string, string];
    let den = 0;
    let num = 0;
    let cwe = 0;
    for (const i of instances) {
      if (i.path !== path) continue;
      const exp = exposedIn(i, section);
      if (exp) den++;
      if (pages.has(i.page_id)) {
        if (exp) num++;
        else cwe++;
      }
    }
    out.set(k, { path, section, num, den, cwe });
  }
  return out;
}

export function goalSummary(goal: Goal, ctx: GoalContext, top: number | undefined) {
  const n = top ?? QUERY.top_n_default;
  const S = ctx.sessions.filter((s) => !s.orphan);
  const converting: Segment[] = [];
  const entry = new Map<string, { num: number; den: number }>();
  const visited = new Map<string, { num: number; den: number }>();
  for (const s of S) {
    const hits = s.events.map((e, i) => (matchGoal(goal.rule, asRule(e)) ? i : -1)).filter((i) => i >= 0);
    const conv = hits.length > 0;
    if (conv) converting.push(s);
    const pvs = s.events.map((e, i) => ({ e, i })).filter((x) => x.e.type === 'pageview');
    const ent = entry.get(pvs[0]!.e.path) ?? { num: 0, den: 0 };
    ent.den++;
    if (conv) ent.num++;
    entry.set(pvs[0]!.e.path, ent);
    const first = new Map<string, number>();
    for (const { e, i } of pvs) if (!first.has(e.path)) first.set(e.path, i);
    for (const [path, at] of first) {
      const v = visited.get(path) ?? { num: 0, den: 0 };
      v.den++;
      if (hits.some((h) => h > at)) v.num++; // strictly after X's first pageview in (occurred_at, event_id) order
      visited.set(path, v);
    }
  }
  const by_section = [...sectionStats(goal, ctx.instances, ctx.clicks).values()]
    .sort((a, b) => b.den - a.den || byPath(a.path, b.path) || byPath(a.section, b.section))
    .slice(0, n)
    .map((x) => ({ path: x.path, section: x.section, conversion: ratio(x.num, x.den, 'section_exposed') }));
  return {
    goal_id: goal.goal_id,
    name: goal.name,
    kind: goal.kind,
    events: ctx.events.filter((e) => matchGoal(goal.rule, e)).length,
    sessions: ratio(converting.length, S.length, 'session'),
    visitors: ratio(sessionVisitors(converting).size, sessionVisitors(S).size, 'visitor'),
    by_section,
    by_entry_page: pathRows(entry, n),
    by_visited_page: pathRows(visited, n),
  };
}

export interface SectionGoalRow {
  goal_id: string;
  name: string;
  conversion: Ratio<'section_exposed'>;
  click_without_exposure: number;
}

// SectionRow.goals for one path: section id → rows, goals in their configured order.
export function sectionGoalRows(goals: readonly Goal[], instances: readonly PageInstance[], clicks: readonly GoalClick[], path: string): Map<string, SectionGoalRow[]> {
  const mine = instances.filter((i) => i.path === path);
  const out = new Map<string, SectionGoalRow[]>();
  for (const g of goals) {
    for (const st of sectionStats(g, mine, clicks).values()) {
      const row = { goal_id: g.goal_id, name: g.name, conversion: ratio(st.num, st.den, 'section_exposed'), click_without_exposure: st.cwe };
      out.set(st.section, [...(out.get(st.section) ?? []), row]);
    }
  }
  return out;
}

// data-quality click_without_exposure: distinct (instance, section) pairs with a section-goal click (any goal)
// where the section was not exposed in that instance.
export function clickWithoutExposure(goals: readonly Goal[], instances: readonly PageInstance[], clicks: readonly GoalClick[]): number {
  const inst = new Map(instances.map((i) => [i.page_id, i]));
  const pairs = new Set<string>();
  for (const c of clicks) {
    const i = inst.get(c.page_id);
    if (!i || !c.section || exposedIn(i, c.section)) continue;
    if (goals.some((g) => g.rule.type === 'click' && matchGoal(g.rule, { type: 'click', path: i.path, props: c.props }))) pairs.add(`${c.page_id}\u0000${c.section}`);
  }
  return pairs.size;
}

export async function loadGoals(q: Queryable, siteId: string): Promise<Goal[]> {
  return q.query<Goal>(`select goal_id::text, name, kind, rule from goals where site_id = $1 order by created_at, goal_id`, [siteId]);
}

// E events that goal rules can match (engagement never matches a rule).
export async function loadRuleEvents(q: Queryable, siteId: string, b: Bounds): Promise<EEvent[]> {
  return q.query<EEvent>(
    `select type, path, case when type = 'pageview' then '{}'::jsonb else props end as props
     from events where site_id = $1 and occurred_at >= $2 and occurred_at < $3 and not is_bot and not is_internal and type <> 'engagement'`,
    [siteId, new Date(b.start), new Date(b.end)],
  );
}

export async function loadGoalClicks(q: Queryable, siteId: string, pageIds: readonly string[]): Promise<GoalClick[]> {
  if (pageIds.length === 0) return [];
  return q.query<GoalClick>(
    `select page_id::text, event_id::text, props ->> 'section' as section, props
     from events where site_id = $1 and page_id = any($2::uuid[]) and type = 'click' and not is_bot and not is_internal`,
    [siteId, [...new Set(pageIds)]],
  );
}

export async function goalMetrics(q: Queryable, site: SiteContext, p: Params, now: Date, tzdata: string) {
  const c = await loadCohort(q, site, p);
  const ctx: GoalContext = {
    sessions: c.S,
    events: c.E.filter((e) => e.type !== 'engagement').map(asRule), // normalized paths, filters applied
    instances: c.P,
    clicks: await loadGoalClicks(q, site.siteId, c.P.map((i) => i.page_id)),
  };
  const goals = await loadGoals(q, site.siteId);
  return { meta: await cohortMeta(q, site, p, c, now, tzdata), data: { goals: goals.map((g) => goalSummary(g, ctx, p.top)) } };
}

// POST …/goals/preview (admin-api GoalPreview, owner): matching E events in the last 7 site-local days, today
// included. "Today" and the 7-day bounds are computed by PostgreSQL in the site time zone (ADR-006). Paths are
// normalized with the current path rules, as for goal-metrics.
export async function goalPreview(q: Queryable, site: SiteContext, rule: GoalRule, now: Date) {
  const [d] = await q.query<{ from: string; to: string }>(
    `select to_char(($2::timestamptz at time zone $1)::date - 6, 'YYYY-MM-DD') as "from",
            to_char(($2::timestamptz at time zone $1)::date, 'YYYY-MM-DD') as "to"`,
    [site.tz, now],
  );
  const b = await bounds(q, site.tz, d!.from, d!.to);
  const rules = await loadPathRules(q, site.siteId);
  const events = (await loadRuleEvents(q, site.siteId, b)).map((e) => ({ ...e, path: applyPathRules(rules, e.path).path }));
  return { matches_7d: events.filter((e) => matchGoal(rule, e)).length, from: d!.from, to: d!.to };
}
