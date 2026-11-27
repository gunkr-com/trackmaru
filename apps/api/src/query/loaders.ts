// Shared query loaders (metrics.md cohorts). Every S-based endpoint uses sessionEvents (one lookback / 24 h anchor
// rule, FB-2); every P-based endpoint uses pageviewsInRange + instanceRows. Dates and bounds come from PostgreSQL
// only (ADR-006). Bot and internal events are excluded everywhere here.
import { METRICS } from '@trackmaru/contracts/constants';
import type { Queryable } from '../db/pool.ts';
import { engagementCoverage, latestSnapshot, seqGap, type Snapshot } from './instances.ts';
import type { QEvent } from './sessions.ts';

const { MAX_SESSION_MS, SESSION_SPLIT_MS } = METRICS;

export interface Bounds {
  start: number; // epoch ms of `from` 00:00 site-local
  end: number; // epoch ms of `to` + 1 day 00:00 site-local
}

export async function bounds(q: Queryable, tz: string, from: string, to: string): Promise<Bounds> {
  const [b] = await q.query<{ start: number; end: number }>(
    `select (extract(epoch from ($2::date)::timestamp at time zone $1) * 1000)::bigint as start,
            (extract(epoch from ($3::date + 1)::timestamp at time zone $1) * 1000)::bigint as "end"`,
    [tz, from, to],
  );
  return b!;
}

// Events of every session touching the read window, from each session's last reset point (first event or a gap
// > SESSION_SPLIT) at or before the period start — so MAX_SESSION anchors never depend on the window (FB-2).
export async function sessionEvents(q: Queryable, siteId: string, tz: string, b: Bounds): Promise<QEvent[]> {
  const readStart = new Date(b.start - MAX_SESSION_MS - SESSION_SPLIT_MS);
  const readEnd = new Date(b.end + MAX_SESSION_MS);
  return q.query<QEvent>(
    `with win as (
       select distinct session_id from events
       where site_id = $1 and not is_bot and not is_internal and occurred_at >= $2 and occurred_at < $3
     ), hist as (
       select e.session_id, e.event_id, e.occurred_at, e.type, e.props, e.anon_id, e.page_id, e.id_persistence, e.path,
              e.referrer_host, e.query, e.device_type, e.browser, e.os, e.vw,
              lag(e.occurred_at) over (partition by e.session_id order by e.occurred_at, e.event_id) as prev
       from events e join win on win.session_id = e.session_id
       where e.site_id = $1 and not e.is_bot and not e.is_internal and e.occurred_at < $3
     ), reset as (
       select session_id,
              max(occurred_at) filter (
                where (prev is null or extract(epoch from occurred_at - prev) * 1000 > $5) and occurred_at <= $6
              ) as from_ts
       from hist group by session_id
     )
     select h.session_id::text, h.event_id::text, (extract(epoch from h.occurred_at) * 1000)::bigint as t, h.type,
            h.props ->> 'interactive' as interactive, h.anon_id::text, h.page_id::text, h.id_persistence as idp, h.path,
            h.referrer_host, h.query, h.device_type, h.browser, h.os, h.vw,
            case when h.type in ('click', 'form', 'custom') then h.props end as props,
            to_char(h.occurred_at at time zone $4, 'YYYY-MM-DD') as local_date
     from hist h join reset r on r.session_id = h.session_id
     where h.occurred_at >= coalesce(r.from_ts, '-infinity'::timestamptz)
     order by h.session_id, h.occurred_at, h.event_id`,
    [siteId, readStart, readEnd, tz, SESSION_SPLIT_MS, new Date(b.start)],
  );
}

export interface PvRow {
  page_id: string;
  path: string;
  anon_id: string;
  session_id: string;
  t: number;
}

// P: page instances whose pageview time is in [start, end). One row per page_id (its first pageview in range).
export async function pageviewsInRange(q: Queryable, siteId: string, b: Bounds): Promise<PvRow[]> {
  return q.query<PvRow>(
    `select distinct on (page_id) page_id::text, path, anon_id::text, session_id::text,
            (extract(epoch from occurred_at) * 1000)::bigint as t
     from events
     where site_id = $1 and type = 'pageview' and not is_bot and not is_internal and occurred_at >= $2 and occurred_at < $3
     order by page_id, occurred_at, event_id`,
    [siteId, new Date(b.start), new Date(b.end)],
  );
}

export interface SnapRow {
  page_id: string;
  event_id: string;
  seq: number;
  t: number;
  /** SDK build claimed by the batch that carried THIS row (stored as received). */
  sdk_version: string;
  props: { active_ms: number; visible_ms: number; scroll_pct: number; final: boolean; sections: Snapshot['sections'] };
}

// For the given page ids, with no time bound (a snapshot after `to` still belongs to its instance): the engagement
// rows carrying each page's highest seq (ties resolved in Node by latestSnapshot) and every distinct received seq.
export async function instanceRows(q: Queryable, siteId: string, pageIds: readonly string[]): Promise<{ snaps: SnapRow[]; seqs: Map<string, number[]> }> {
  if (pageIds.length === 0) return { snaps: [], seqs: new Map() };
  const ids = [...new Set(pageIds)];
  const snaps = await q.query<SnapRow>(
    `select page_id::text, event_id::text, seq, (extract(epoch from occurred_at) * 1000)::bigint as t, props, sdk_version
     from (select e.*, max(e.seq) over (partition by e.page_id) as mx
           from events e
           where e.site_id = $1 and e.page_id = any($2::uuid[]) and e.type = 'engagement' and not e.is_bot and not e.is_internal) x
     where seq = mx`,
    [siteId, ids],
  );
  const seqRows = await q.query<{ page_id: string; seqs: number[] }>(
    `select page_id::text, array_agg(distinct seq order by seq) as seqs
     from events
     where site_id = $1 and page_id = any($2::uuid[]) and not is_bot and not is_internal
     group by page_id`,
    [siteId, ids],
  );
  return { snaps, seqs: new Map(seqRows.map((r) => [r.page_id, r.seqs])) };
}

export interface PageInstance extends PvRow {
  latest: Snapshot | null;
  seqs: number[];
}

// P instances in range with their latest snapshot and seqs, plus meta.coverage over them (MET-10, MET-11).
export async function loadInstances(q: Queryable, siteId: string, b: Bounds): Promise<PageInstance[]> {
  const pvs = await pageviewsInRange(q, siteId, b);
  const rows = await instanceRows(q, siteId, pvs.map((x) => x.page_id));
  return instancesFromRows(pvs, rows.snaps, rows.seqs);
}

export function coverageOf(instances: readonly PageInstance[]) {
  return { engagement_coverage: engagementCoverage(instances.map((i) => i.latest)), seq_gap: seqGap(instances.map((i) => i.seqs)) };
}

export function toSnapshot(r: SnapRow): Snapshot {
  const p = r.props;
  return { event_id: r.event_id, seq: r.seq, t: r.t, active_ms: p.active_ms, visible_ms: p.visible_ms, scroll_pct: p.scroll_pct, final: p.final, sections: p.sections, sdk_version: r.sdk_version };
}

// Latest snapshot per page id among the candidate rows.
export function latestByPage(snaps: readonly SnapRow[]): Map<string, Snapshot> {
  const byPage = new Map<string, Snapshot[]>();
  for (const r of snaps) {
    const list = byPage.get(r.page_id) ?? [];
    list.push(toSnapshot(r));
    byPage.set(r.page_id, list);
  }
  const out = new Map<string, Snapshot>();
  for (const [page, list] of byPage) out.set(page, latestSnapshot(list)!);
  return out;
}

// P instances = pageview rows joined with their latest snapshot and received seqs. Snapshot rows for page ids
// without a pageview in the set (FX-06 /ghost) are ignored.
export function instancesFromRows(pvs: readonly PvRow[], snaps: readonly SnapRow[], seqs: ReadonlyMap<string, number[]>): PageInstance[] {
  const latest = latestByPage(snaps);
  return pvs.map((p) => ({ ...p, latest: latest.get(p.page_id) ?? null, seqs: seqs.get(p.page_id) ?? [] }));
}
