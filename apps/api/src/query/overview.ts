// GET …/overview (query-api.md, metrics.md). M1 fields always; M2 fields only on a stage 'M2' app (ADR-015 Q10). Dates, day/hour bounds and local labels are computed by
// PostgreSQL only (ADR-006); Node segments sessions on epoch milliseconds and counts.
import { QUERY } from '@trackmaru/contracts/constants';
import type { Queryable } from '../db/pool.ts';
import type { SiteContext, Stage } from '../types.ts';
import { loadCohort, type Cohort } from './cohort.ts';
import { coverageOf, instanceRows, latestByPage, type Bounds } from './loaders.ts';
import { buildMeta, loadExclusions } from './meta.ts';
import type { Params } from './params.ts';
import { sessionBasis, sessionBasisM2, sessionVisitors, type Segment } from './sessions.ts';

export const M1_UNAVAILABLE: readonly string[] = QUERY.fields_by_stage.overview.M2;

export function hourLabel(localHour: string, offsetSec: number): string {
  const sign = offsetSec < 0 ? '-' : '+';
  const a = Math.abs(offsetSec);
  const hh = String(Math.floor(a / 3600)).padStart(2, '0');
  const mm = String(Math.floor((a % 3600) / 60)).padStart(2, '0');
  return `${localHour}:00 ${sign}${hh}:${mm}`;
}

// Session basis for a cohort: M1 fields, plus MET-06/09/memory_id on M2. MET-09 reads the latest snapshot of every
// page instance whose pageview is in an S segment (even after `to`); snapshots have no time bound.
async function sessionBasisFor(q: Queryable, siteId: string, c: Cohort, stage: Stage) {
  if (stage !== 'M2') return { ...sessionBasis(c.S), engaged: null, session_active_ms_median: null, memory_id: null };
  const sPages = c.S.flatMap((s) => s.events.filter((e) => e.type === 'pageview').map((e) => e.page_id));
  const rows = await instanceRows(q, siteId, sPages);
  const active = new Map([...latestByPage(rows.snaps)].map(([page, snap]) => [page, snap.active_ms]));
  return sessionBasisM2(c.S, active);
}

const pageviewsOf = (c: Cohort) => c.E.filter((e) => e.type === 'pageview');

export async function overview(q: Queryable, site: SiteContext, p: Params, now: Date, tzdata: string, stage: Stage = 'M1') {
  const { siteId, tz } = site;
  const c = await loadCohort(q, site, p);
  const b: Bounds = c.b;
  const basis = await sessionBasisFor(q, siteId, c, stage);
  const pvs = pageviewsOf(c); // E pageviews (filtered), each with its DB-computed local date

  const dates = await q.query<{ d: string }>(
    `select to_char(d, 'YYYY-MM-DD') as d from generate_series($1::date, $2::date, interval '1 day') d order by 1`,
    [p.from, p.to],
  );
  const firstDate = (s: Segment) => s.events[0]!.local_date;
  const series = dates.map(({ d }) => {
    const ss = c.S.filter((s) => firstDate(s) === d);
    return { date: d, sessions: ss.length, visitors: sessionVisitors(ss).size, pageviews: pvs.filter((e) => e.local_date === d).length };
  });

  let seriesHourly = null;
  if (p.interval === 'hour') {
    const hours = await q.query<{ start: Date; hh: string; off: number }>(
      `select h as start, to_char(h at time zone $1, 'HH24') as hh,
              extract(epoch from (h at time zone $1) - (h at time zone 'UTC'))::int as off
       from generate_series($2::timestamptz, $3::timestamptz - interval '1 hour', interval '1 hour') h order by h`,
      [tz, new Date(b.start), new Date(b.end)],
    );
    // Hour index = whole hours since the DB-computed period start (epoch arithmetic only; labels come from the DB).
    const hourOf = (t: number) => Math.floor((t - b.start) / 3_600_000);
    seriesHourly = hours.map((h, i) => {
      const ss = c.S.filter((s) => hourOf(s.start) === i);
      return {
        start: h.start.toISOString(),
        label: hourLabel(h.hh, h.off),
        sessions: ss.length,
        visitors: sessionVisitors(ss).size,
        pageviews: pvs.filter((e) => hourOf(e.t) === i).length,
      };
    });
  }

  // compare=previous (M2): the same number of days directly before, same filters and cohort rules (DB date math).
  let compare = null;
  let compareRange = null;
  if (stage === 'M2' && p.compare === 'previous') {
    const [r] = await q.query<{ from: string; to: string }>(
      `select to_char($1::date - ($2::date - $1::date + 1), 'YYYY-MM-DD') as "from", to_char($1::date - 1, 'YYYY-MM-DD') as "to"`,
      [p.from, p.to],
    );
    compareRange = { from: r!.from, to: r!.to };
    const pc = await loadCohort(q, site, { ...compareRange, filters: p.filters });
    compare = { ...compareRange, session_basis: await sessionBasisFor(q, siteId, pc, stage), event_basis: { pageviews: pageviewsOf(pc).length } };
  }

  return {
    meta: buildMeta({
      site, params: p, tzdata, now, bounds: b, stage,
      unavailable: stage === 'M2' ? [] : M1_UNAVAILABLE,
      exclusions: await loadExclusions(q, siteId, b),
      coverage: stage === 'M2' ? coverageOf(c.P) : { engagement_coverage: null, seq_gap: null },
      compare: compareRange,
      ...(stage === 'M2' ? { filters: c.filters } : {}),
    }),
    data: {
      session_basis: basis,
      event_basis: { pageviews: pvs.length },
      series,
      compare,
      series_hourly: seriesHourly,
    },
  };
}
