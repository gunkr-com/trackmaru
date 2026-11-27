// GET …/sources and …/devices (query-api SourcesData / DevicesData): attributed to the ENTRY pageview of each S
// session. Values are stored values (referrer host, UA-reduced slugs, SDK vw bucket); null → "unknown" for devices.
// Ordering / cuts: ADR-015 Q7, Q8, Q12. Stage M2.
import { QUERY } from '@trackmaru/contracts/constants';
import type { Queryable } from '../db/pool.ts';
import type { SiteContext } from '../types.ts';
import { loadCohort } from './cohort.ts';
import { cohortMeta } from './meta.ts';
import type { Params } from './params.ts';
import { sessionVisitors, type QEvent, type Segment } from './sessions.ts';

const entryOf = (s: Segment): QEvent => s.events.find((e) => e.type === 'pageview')!;
const asc = (a: string | null, b: string | null) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1); // null last

function groupBy<K>(sessions: readonly Segment[], key: (entry: QEvent) => K | undefined): Map<K, Segment[]> {
  const out = new Map<K, Segment[]>();
  for (const s of sessions) {
    if (s.orphan) continue;
    const k = key(entryOf(s));
    if (k === undefined) continue;
    out.set(k, [...(out.get(k) ?? []), s]);
  }
  return out;
}

export function sourcesData(sessions: readonly Segment[], limit: number | undefined) {
  const cut = limit ?? QUERY.rows_max;
  const referrers = [...groupBy(sessions, (e) => e.referrer_host ?? null)]
    .map(([host, ss]) => ({ host, sessions: ss.length, visitors: sessionVisitors(ss).size }))
    .sort((a, b) => b.sessions - a.sessions || b.visitors - a.visitors || asc(a.host, b.host))
    .slice(0, cut);
  const utmKey = (e: QEvent) => {
    const q = e.query ?? {};
    const t = [q.utm_source ?? null, q.utm_medium ?? null, q.utm_campaign ?? null] as const;
    return t.every((x) => x === null) ? undefined : JSON.stringify(t);
  };
  const utm = [...groupBy(sessions, utmKey)]
    .map(([k, ss]) => {
      const [source, medium, campaign] = JSON.parse(k) as [string | null, string | null, string | null];
      return { source, medium, campaign, sessions: ss.length };
    })
    .sort((a, b) => b.sessions - a.sessions || asc(a.source, b.source) || asc(a.medium, b.medium) || asc(a.campaign, b.campaign))
    .slice(0, cut);
  return { referrers, utm };
}

function countRows(sessions: readonly Segment[], key: (e: QEvent) => string | null | undefined, cut: number | null) {
  const rows = [...groupBy(sessions, (e) => key(e) ?? 'unknown')]
    .map(([value, ss]) => ({ value, sessions: ss.length }))
    .sort((a, b) => b.sessions - a.sessions || asc(a.value, b.value));
  return cut === null ? rows : rows.slice(0, cut);
}

export function devicesData(sessions: readonly Segment[], top: number | undefined) {
  const n = top ?? QUERY.top_n_default;
  return {
    device_type: countRows(sessions, (e) => e.device_type, null),
    browser: countRows(sessions, (e) => e.browser, n),
    os: countRows(sessions, (e) => e.os, n),
    viewport: countRows(sessions, (e) => e.vw, null),
  };
}

export async function sources(q: Queryable, site: SiteContext, p: Params, now: Date, tzdata: string) {
  const c = await loadCohort(q, site, p);
  return { meta: await cohortMeta(q, site, p, c, now, tzdata), data: sourcesData(c.S, p.limit) };
}

export async function devices(q: Queryable, site: SiteContext, p: Params, now: Date, tzdata: string) {
  const c = await loadCohort(q, site, p);
  return { meta: await cohortMeta(q, site, p, c, now, tzdata), data: devicesData(c.S, p.top) };
}
