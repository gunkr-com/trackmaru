// Compare real query responses (overview, pages, goal-metrics, pages/{path}/sections) with a scenario's M2
// expectations: fixed numbers for counts, the section oracle (support/m2check.ts) for timing-dependent rows.
// Returns readable mismatches (empty = match). Ratios are compared on num/den only.
import type { SectionExp } from './m2check.ts';

type Ratio = { num: number; den: number };
type Obj = Record<string, unknown>;
export interface M2Expected {
  overview: { sessions: number; visitors: number; pageviews: number; bounce: Ratio; single_page: Ratio; engaged: Ratio; memory_id: Ratio };
  pages: Record<string, { pageviews: number; visitors: number; entries: number; exits: number; exit_rate: Ratio }>;
  goals: Record<string, { events: number; sessions: Ratio; visitors: Ratio }>;
  sectionPaths: readonly string[];
}
export interface M2Responses {
  overview: { meta: { stage: string }; data: { session_basis: Obj; event_basis: Obj } };
  pages: { data: { rows: Obj[] } };
  goalMetrics: { data: { goals: Obj[] } };
  sections: Record<string, { data: { sections: Obj[] } }>;
}

const j = (v: unknown) => JSON.stringify(v);
const nd = (v: unknown) => (v && typeof v === 'object' ? { num: (v as Ratio).num, den: (v as Ratio).den } : v);

function fields(out: string[], where: string, want: Record<string, unknown>, got: Obj) {
  for (const [k, w] of Object.entries(want)) {
    const g = typeof w === 'object' ? nd(got[k]) : got[k];
    if (j(g) !== j(w)) out.push(`${where}.${k}: expected ${j(w)}, got ${j(g)}`);
  }
}

export function compareM2(exp: M2Expected, r: M2Responses, oracle: Record<string, SectionExp[]>): string[] {
  const out: string[] = [];
  if (r.overview.meta.stage !== 'M2') out.push(`stage: expected M2, got ${r.overview.meta.stage}`);
  const { pageviews, ...sb } = exp.overview;
  fields(out, 'overview', sb, r.overview.data.session_basis);
  fields(out, 'overview', { pageviews }, r.overview.data.event_basis);
  for (const [path, want] of Object.entries(exp.pages)) {
    const row = r.pages.data.rows.find((x) => x.path === path);
    if (!row) out.push(`pages[${path}] missing (rows: ${j(r.pages.data.rows.map((x) => x.path))})`);
    else fields(out, `pages[${path}]`, want, row);
  }
  for (const [name, want] of Object.entries(exp.goals)) {
    const g = r.goalMetrics.data.goals.find((x) => x.name === name);
    if (!g) out.push(`goals[${name}] missing`);
    else fields(out, `goals[${name}]`, want, g);
  }
  for (const path of exp.sectionPaths) {
    const rows = r.sections[path]?.data.sections ?? [];
    const want = oracle[path] ?? [];
    for (const w of want) {
      const row = rows.find((x) => x.id === w.id);
      if (!row) {
        out.push(`sections[${path}][${w.id}] missing`);
        continue;
      }
      fields(out, `sections[${path}][${w.id}]`, { inventory: w.inventory, seen: { num: w.seen, den: w.inventory }, exposed: { num: w.exposed, den: w.inventory }, clicks: w.clicks }, row);
    }
    for (const row of rows) if (!want.some((w) => w.id === row.id)) out.push(`sections[${path}][${String(row.id)}] unexpected`);
  }
  return out;
}

/** GET the four M2 query endpoints of one site and range through the real API (owner session). `raw` keeps every
 * status/body with its schema def name for validation. */
export async function fetchM2<O>(get: (o: O, path: string) => Promise<{ status: number; body: unknown }>, owner: O, siteId: string, from: string, to: string, exp: M2Expected) {
  const base = `/api/v1/sites/${siteId}`;
  const q = `?from=${from}&to=${to}`;
  const raw: { name: string; def: string; status: number; body: unknown }[] = [];
  const one = async (name: string, def: string, path: string) => {
    const r = await get(owner, base + path + q);
    raw.push({ name, def, ...r });
    return r.body as never;
  };
  const responses: M2Responses = {
    overview: await one('overview', 'OverviewResponse', '/overview'),
    pages: await one('pages', 'PagesResponse', '/pages'),
    goalMetrics: await one('goal-metrics', 'GoalMetricsResponse', '/goal-metrics'),
    sections: {},
  };
  for (const p of exp.sectionPaths) responses.sections[p] = await one(`sections ${p}`, 'SectionsResponse', `/pages/${encodeURIComponent(p)}/sections`);
  return { responses, raw };
}
