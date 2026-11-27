// Collect-path SQL (bound parameters only). Owner: backend.
import type { Queryable } from '../db/pool.ts';
import type { EventRow, PropType } from './process.ts';

export const EVENT_COLUMNS = [
  'site_id', 'event_id', 'type', 'occurred_at', 'received_at', 'anon_id', 'id_persistence', 'session_id', 'page_id', 'seq',
  'path', 'query', 'referrer_host', 'nav', 'vw', 'browser', 'browser_major', 'os', 'device_type', 'is_bot', 'bot_reason',
  'is_internal', 'flags', 'sdk_version', 'contract_version', 'props',
] as const satisfies readonly (keyof EventRow)[];

const JSONB = new Set(['query', 'props']);

export function insertStatement(rows: EventRow[]): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const tuples = rows.map((r) => {
    const ph = EVENT_COLUMNS.map((c) => {
      const v = r[c];
      params.push(JSONB.has(c) && v !== null ? JSON.stringify(v) : v);
      return `$${params.length}${JSONB.has(c) ? '::jsonb' : ''}`;
    });
    return `(${ph.join(', ')})`;
  });
  return {
    sql: `insert into events (${EVENT_COLUMNS.join(', ')}) values ${tuples.join(', ')} on conflict (site_id, event_id) do nothing returning event_id`,
    params,
  };
}

// Returns the ids of the rows actually inserted: a duplicate (same site_id, event_id), also one inserted concurrently
// by another request, is skipped by ON CONFLICT and not returned (Q9 counters count new rows only).
export async function insertEvents(q: Queryable, rows: EventRow[]): Promise<Set<string>> {
  if (rows.length === 0) return new Set();
  const { sql, params } = insertStatement(rows);
  return new Set((await q.query<{ event_id: string }>(sql, params)).map((r) => r.event_id));
}

export interface KeySite {
  siteId: string;
  keyId: string;
  tz: string;
  queryAllow: string[];
  origins: string[];
  internalRanges: string[];
  customKeys: Record<string, PropType>;
}

export async function resolveKey(q: Queryable, publicKey: string): Promise<KeySite | null> {
  const rows = await q.query<{
    site_id: string; key_id: string; timezone: string; settings: { query_allow?: string[] };
    origins: string[]; ranges: string[]; ckeys: Record<string, PropType>;
  }>(
    `select s.site_id, k.key_id, s.timezone, s.settings,
       coalesce((select array_agg(o.origin) from site_origins o where o.site_id = s.site_id), '{}') as origins,
       coalesce((select array_agg(r.cidr::text) from internal_ranges r where r.site_id = s.site_id), '{}') as ranges,
       coalesce((select jsonb_object_agg(c.key, c.type) from custom_prop_keys c where c.site_id = s.site_id), '{}'::jsonb) as ckeys
     from site_keys k join sites s on s.site_id = k.site_id
     where k.public_key = $1 and k.active and s.deleted_at is null`,
    [publicKey],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    siteId: r.site_id, keyId: r.key_id, tz: r.timezone, queryAllow: r.settings.query_allow ?? [],
    origins: r.origins, internalRanges: r.ranges, customKeys: r.ckeys,
  };
}

// Preflight carries no key, so the Origin must belong to at least one live site.
export async function originKnown(q: Queryable, origin: string): Promise<boolean> {
  const r = await q.query(
    `select 1 from site_origins o join sites s on s.site_id = o.site_id where o.origin = $1 and s.deleted_at is null limit 1`,
    [origin],
  );
  return r.length > 0;
}

// Rejections: the site-local day counter (data quality) and, for install-status (INST-01), an exact-time row in
// ingest_rejection_window so "the last 24 h" can be counted exactly. Rows older than 48 h are pruned in the same statement.
export async function bumpRejections(q: Queryable, siteId: string, tz: string, atIso: string, counts: Record<string, number>): Promise<void> {
  const entries = Object.entries(counts).filter(([, n]) => n > 0);
  if (entries.length === 0) return;
  await q.query(
    `with c as (select e.key as reason, e.value::bigint as n from jsonb_each_text($4::jsonb) e),
     daily as (
       insert into ingest_rejections (site_id, day, reason, n)
       select $1, ($3::timestamptz at time zone $2)::date, c.reason, c.n from c
       on conflict (site_id, day, reason) do update set n = ingest_rejections.n + excluded.n
     ),
     pruned as (delete from ingest_rejection_window where site_id = $1 and at < $3::timestamptz - interval '48 hours')
     insert into ingest_rejection_window (site_id, at, reason, n)
     select $1, $3::timestamptz, c.reason, c.n from c
     on conflict (site_id, at, reason) do update set n = ingest_rejection_window.n + excluded.n`,
    [siteId, tz, atIso, JSON.stringify(Object.fromEntries(entries))],
  );
}

// Q9 / ADR-015: data-quality event counters (masked_path_events, prop_unregistered, prop_invalid) for the rows that
// were actually inserted, each on the site-local day of its occurred_at (computed by PostgreSQL, ADR-006), so they
// match E. Call only with rows returned by insertEvents, in the same transaction.
export async function bumpQuality(
  q: Queryable, siteId: string, tz: string, rows: { occurredAt: string; counters: Record<string, number> }[],
): Promise<void> {
  const items = rows.flatMap((r) => Object.entries(r.counters).filter(([, n]) => n > 0).map(([counter, n]) => ({ occurred: r.occurredAt, counter, n })));
  if (items.length === 0) return;
  await q.query(
    `insert into data_quality_counters (site_id, day, counter, n)
     select $1, agg.local_day, agg.counter, sum(agg.n)::bigint from (
       select (rec.occurred::timestamptz at time zone $2)::date as local_day, rec.counter, rec.n
       from jsonb_to_recordset($3::jsonb) as rec(occurred text, counter text, n bigint)
     ) agg group by agg.local_day, agg.counter
     on conflict (site_id, day, counter) do update set n = data_quality_counters.n + excluded.n`,
    [siteId, tz, JSON.stringify(items)],
  );
}

// M2-06 site daily quota (ADR-008). Check and increment in one conditional upsert, so concurrent requests can never
// record usage over the cap and a refused batch adds nothing. n counts event attempts at step 8 (not stored rows).
// When refused: Retry-After = seconds until the next site-local midnight (PostgreSQL, DST 23/25 h days included) and
// firstWarning is true for exactly one refusal per site and site-local day (warned_at set atomically).
export async function reserveQuota(
  q: Queryable, siteId: string, tz: string, atIso: string, n: number, limit: number,
): Promise<{ ok: true } | { ok: false; retryAfterSec: number; firstWarning: boolean }> {
  if (n <= limit) {
    const r = await q.query(
      `insert into site_daily_usage (site_id, day, n) values ($1, ($3::timestamptz at time zone $2)::date, $4)
       on conflict (site_id, day) do update set n = site_daily_usage.n + excluded.n
       where site_daily_usage.n + excluded.n <= $5
       returning n`,
      [siteId, tz, atIso, n, limit],
    );
    if (r.length) return { ok: true };
  }
  const [w] = await q.query<{ s: number; first: number }>(
    `with w as (
       insert into site_daily_usage (site_id, day, n, warned_at) values ($1, ($3::timestamptz at time zone $2)::date, 0, $3::timestamptz)
       on conflict (site_id, day) do update set warned_at = excluded.warned_at where site_daily_usage.warned_at is null
       returning 1
     )
     select greatest(1, ceil(extract(epoch from (
              ((date_trunc('day', $3::timestamptz at time zone $2) + interval '1 day') at time zone $2) - $3::timestamptz))))::int as s,
            (select count(*) from w)::int as first`,
    [siteId, tz, atIso],
  );
  return { ok: false, retryAfterSec: w?.s ?? 1, firstWarning: (w?.first ?? 0) > 0 };
}
