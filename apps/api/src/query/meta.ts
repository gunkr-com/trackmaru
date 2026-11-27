// Common QueryMeta for every query endpoint (query-api QueryMeta). provisional = now < end of `to` + MAX_SESSION.
import { CONTRACT_VERSION, METRICS, METRICS_VERSION } from '@trackmaru/contracts/constants';
import type { Queryable } from '../db/pool.ts';
import type { Stage } from '../types.ts';
import { coverageOf, type Bounds, type PageInstance } from './loaders.ts';

export interface Exclusions {
  bot_events: number;
  internal_events: number;
}

export interface MetaInput {
  site: { siteId: string; tz: string };
  params: { from: string; to: string };
  tzdata: string;
  now: Date;
  bounds: Bounds;
  stage: Stage;
  unavailable: readonly string[];
  exclusions: Exclusions;
  coverage: { engagement_coverage: unknown; seq_gap: unknown };
  compare?: { from: string; to: string } | null;
  filters?: { path_group: string | null; source: string | null; device: string | null };
}

export function buildMeta(m: MetaInput) {
  return {
    site_id: m.site.siteId,
    from: m.params.from,
    to: m.params.to,
    tz: m.site.tz,
    tzdata: m.tzdata,
    generated_at: m.now.toISOString(),
    contract: CONTRACT_VERSION,
    metrics_version: METRICS_VERSION,
    stage: m.stage,
    provisional: m.now.getTime() < m.bounds.end + METRICS.MAX_SESSION_MS,
    unavailable: [...m.unavailable],
    exclusions: m.exclusions,
    coverage: m.coverage,
    compare: m.compare ?? null,
    filters: m.filters ?? { path_group: null, source: null, device: null },
  };
}

// meta.exclusions: bot events and non-bot internal events in E (independent of filters, ADR-015).
export async function loadExclusions(q: Queryable, siteId: string, b: Bounds): Promise<Exclusions> {
  const [r] = await q.query<Exclusions>(
    `select count(*) filter (where is_bot)::int as bot_events,
            count(*) filter (where is_internal and not is_bot)::int as internal_events
     from events where site_id = $1 and occurred_at >= $2 and occurred_at < $3`,
    [siteId, new Date(b.start), new Date(b.end)],
  );
  return r!;
}

// Meta of an M2 cohort endpoint: exclusions over all of E, coverage over the (filtered) P, applied filters echoed.
export async function cohortMeta(
  q: Queryable, site: MetaInput['site'], params: MetaInput['params'], c: { b: Bounds; P: readonly PageInstance[]; filters: NonNullable<MetaInput['filters']> },
  now: Date, tzdata: string,
) {
  return buildMeta({
    site, params, tzdata, now, bounds: c.b, stage: 'M2', unavailable: [],
    exclusions: await loadExclusions(q, site.siteId, c.b), coverage: coverageOf(c.P), filters: c.filters,
  });
}
