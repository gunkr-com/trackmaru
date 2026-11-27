// One read-only REPEATABLE READ snapshot per export (ADR-017 E6, AGY review M1): every kind re-reads the site —
// existence, deletion state (deleted_at, as site access does) and timezone — inside the same transaction as its
// data, and uses that SiteContext, never the earlier site-access context.
import type { Db, Queryable } from '../db/pool.ts';
import type { SiteContext } from '../types.ts';

export const SNAPSHOT_SQL = 'set transaction isolation level repeatable read, read only';

// null when the site is gone or marked deleted in this snapshot → the route answers 404 like an unknown site.
export async function snapshotSite(q: Queryable, site: SiteContext): Promise<SiteContext | null> {
  const [r] = await q.query<{ timezone: string }>('select timezone from sites where site_id = $1 and deleted_at is null', [site.siteId]);
  return r ? { ...site, tz: r.timezone } : null;
}

export function inSnapshot<T>(db: Db, fn: (q: Queryable) => Promise<T>): Promise<T> {
  return db.tx(async (q) => {
    await q.query(SNAPSHOT_SQL);
    return fn(q);
  });
}
