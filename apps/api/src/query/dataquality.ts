// GET …/data-quality (query-api DataQualityData). Filters are accepted but not applied (ADR-015 Q1): meta.filters null.
// - rejected: ingest_rejections, site-local RECEIVE day ∈ [from, to] (no stored event to date them).
// - masked_path_events / prop_unregistered / prop_invalid: data_quality_counters, day = the event's occurred_at local
//   day, new rows only (backend Q9) → E.
// - bot / internal / suspicious / clock_adjusted: E counts (bot and internal never overlap: internal = ¬bot).
// - orphan_events (Q3): E events of pageview-less segments ∪ non-pageview events whose page_id has no pageview.
// - engagement_coverage / seq_gap: P. memory_id: S (same definition as overview).
// Stage M2.
import type { Queryable } from '../db/pool.ts';
import type { SiteContext } from '../types.ts';
import { bounds, coverageOf, loadInstances, sessionEvents, type Bounds } from './loaders.ts';
import { buildMeta, loadExclusions } from './meta.ts';
import type { Params } from './params.ts';
import { ratio } from './ratio.ts';
import { segmentSessions, sessionBasisM2, type Segment } from './sessions.ts';
import { clickWithoutExposure, loadGoalClicks, loadGoals } from './goals.ts';

const REJECTION_KEYS = ['unknown_field', 'missing_field', 'invalid_value', 'malformed_batch', 'too_large', 'origin_denied', 'rate_limited', 'quota_exceeded'] as const;
type RejectionCounts = Record<(typeof REJECTION_KEYS)[number], number>;

export function rejectedCounts(rows: readonly { reason: string; n: number }[]): RejectionCounts {
  const out = Object.fromEntries(REJECTION_KEYS.map((k) => [k, 0])) as RejectionCounts;
  for (const r of rows) if ((REJECTION_KEYS as readonly string[]).includes(r.reason)) out[r.reason as keyof RejectionCounts] += r.n;
  return out;
}

export function orphanEvents(segments: readonly Segment[], b: Bounds, pageOrphanIds: ReadonlySet<string>): number {
  const ids = new Set(pageOrphanIds);
  for (const s of segments) if (s.orphan) for (const e of s.events) if (e.t >= b.start && e.t < b.end) ids.add(e.event_id);
  return ids.size;
}


export async function dataQuality(q: Queryable, site: SiteContext, p: Params, now: Date, tzdata: string) {
  const { siteId, tz } = site;
  const b = await bounds(q, tz, p.from, p.to);
  const range = [siteId, new Date(b.start), new Date(b.end)];
  const all = segmentSessions(await sessionEvents(q, siteId, tz, b));
  const S = all.filter((s) => !s.orphan && s.start >= b.start && s.start < b.end);

  const rejected = await q.query<{ reason: string; n: number }>(
    `select reason, sum(n)::bigint as n from ingest_rejections where site_id = $1 and day between $2::date and $3::date group by reason`,
    [siteId, p.from, p.to],
  );
  const counters = await q.query<{ counter: string; n: number }>(
    `select counter, sum(n)::bigint as n from data_quality_counters where site_id = $1 and day between $2::date and $3::date group by counter`,
    [siteId, p.from, p.to],
  );
  const counter = (k: string) => counters.find((c) => c.counter === k)?.n ?? 0;
  const [e] = await q.query<{ events: number; clock: number; suspicious: number }>(
    `select count(*)::int as events,
            count(*) filter (where 'clock_adjusted' = any(flags))::int as clock,
            count(*) filter (where 'suspicious' = any(flags))::int as suspicious
     from events where site_id = $1 and occurred_at >= $2 and occurred_at < $3 and not is_bot and not is_internal`,
    range,
  );
  const pageOrphans = await q.query<{ event_id: string }>(
    `select e.event_id::text from events e
     where e.site_id = $1 and e.occurred_at >= $2 and e.occurred_at < $3 and not e.is_bot and not e.is_internal and e.type <> 'pageview'
       and not exists (select 1 from events pv where pv.site_id = e.site_id and pv.page_id = e.page_id
                       and pv.type = 'pageview' and not pv.is_bot and not pv.is_internal)`,
    range,
  );
  const exclusions = await loadExclusions(q, siteId, b);
  const instances = await loadInstances(q, siteId, b);
  const coverage = coverageOf(instances);
  const cwe = clickWithoutExposure(await loadGoals(q, siteId), instances, await loadGoalClicks(q, siteId, instances.map((i) => i.page_id)));

  return {
    meta: buildMeta({ site, params: p, tzdata, now, bounds: b, stage: 'M2', unavailable: [], exclusions, coverage }),
    data: {
      rejected: rejectedCounts(rejected),
      bot_events: exclusions.bot_events,
      internal_events: exclusions.internal_events,
      suspicious_events: e!.suspicious,
      orphan_events: orphanEvents(all, b, new Set(pageOrphans.map((r) => r.event_id))),
      masked_path_events: counter('masked_path_events'),
      prop_unregistered: counter('prop_unregistered'),
      prop_invalid: counter('prop_invalid'),
      click_without_exposure: cwe, // MET-20: section-goal clicks (all goals) on non-exposed (instance, section) pairs
      engagement_coverage: coverage.engagement_coverage,
      seq_gap: coverage.seq_gap,
      memory_id: sessionBasisM2(S, new Map()).memory_id,
      clock_adjusted: ratio(e!.clock, e!.events, 'event'),
    },
  };
}
