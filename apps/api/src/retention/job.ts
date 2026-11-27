// Retention expiry (M3-01, plan §6.6, parent P07). Per site: events whose UTC occurred_at is strictly before
// now − retention_days × 24 h are deleted in batches (each batch its own statement, so an interrupted run resumes
// idempotently); site-local day counters before the cutoff's site-local date go too. No rollups exist, so this covers
// every metric. Retention is not a ledgered deletion and never touches deletion_ledger or the external ledger.
import type { Queryable } from '../db/pool.ts';

const DAY_MS = 86_400_000;
export const retentionCutoff = (now: Date, days: number): Date => new Date(now.getTime() - days * DAY_MS);

export async function runRetention(db: Queryable, now: Date, opts: { batch?: number; maxBatches?: number; siteId?: string } = {}): Promise<{ sites: number; events: number }> {
  const batch = opts.batch ?? 5000;
  let budget = opts.maxBatches ?? Infinity;
  const sites = await db.query<{ site_id: string; timezone: string; retention_days: number }>(
    'select site_id::text as site_id, timezone, retention_days from sites where $1::uuid is null or site_id = $1 order by site_id',
    [opts.siteId ?? null],
  );
  let events = 0;
  for (const s of sites) {
    const cutoff = retentionCutoff(now, s.retention_days);
    for (;;) {
      if (budget-- <= 0) return { sites: sites.length, events };
      const [r] = await db.query<{ n: number }>(
        `with d as (delete from events where ctid in (select ctid from events where site_id = $1 and occurred_at < $2 limit $3) returning 1)
         select count(*)::int as n from d`,
        [s.site_id, cutoff, batch],
      );
      events += r?.n ?? 0;
      if ((r?.n ?? 0) < batch) break;
    }
    for (const t of ['ingest_rejections', 'data_quality_counters', 'site_daily_usage']) {
      await db.query(`delete from ${t} where site_id = $1 and day < ($2::timestamptz at time zone $3)::date`, [s.site_id, cutoff, s.timezone]);
    }
  }
  return { sites: sites.length, events };
}
