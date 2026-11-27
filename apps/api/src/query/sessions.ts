// Server session reconstruction (metrics.md MET-01) and the M1 session basis (MET-02, 04, 05, 07).
// Works on epoch milliseconds only; every calendar date comes from PostgreSQL (`local_date`).
import { METRICS } from '@trackmaru/contracts/constants';
import { ratio, type Ratio } from './ratio.ts';

export interface QEvent {
  session_id: string;
  event_id: string;
  t: number;
  type: string;
  interactive: string | null; // props->>'interactive' for custom events
  anon_id: string;
  local_date: string; // site-local date computed by PostgreSQL
  page_id: string;
  idp: string; // id_persistence: 'persistent' | 'memory'
  path: string;
  // pageview attributes used for entry-pageview attribution (sources / devices); null on other event types
  referrer_host?: string | null;
  query?: Record<string, string> | null;
  device_type?: string | null;
  browser?: string | null;
  os?: string | null;
  vw?: string | null;
  props?: Record<string, unknown> | null; // click / form / custom props (goal rules); null otherwise
}

export interface Segment {
  session_id: string;
  start: number;
  events: QEvent[];
  orphan: boolean;
}

const cmp = (a: QEvent, b: QEvent) =>
  a.session_id < b.session_id ? -1 : a.session_id > b.session_id ? 1 : a.t - b.t || (a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0);

// Split on gap > SESSION_SPLIT_MS or on exceeding MAX_SESSION_MS from the START OF THE CURRENT SEGMENT.
// The caller must pass a session's events from a true reset point (first event or a gap) onward.
export function segmentSessions(events: readonly QEvent[]): Segment[] {
  const sorted = [...events].sort(cmp);
  const out: Segment[] = [];
  let cur: Segment | undefined;
  let prev: QEvent | undefined;
  for (const e of sorted) {
    const newSession = !cur || !prev || prev.session_id !== e.session_id;
    if (newSession || e.t - prev!.t > METRICS.SESSION_SPLIT_MS || e.t - cur!.start > METRICS.MAX_SESSION_MS) {
      cur = { session_id: e.session_id, start: e.t, events: [], orphan: true };
      out.push(cur);
    }
    cur!.events.push(e);
    if (e.type === 'pageview') cur!.orphan = false;
    prev = e;
  }
  return out;
}

export const isInteractive = (e: QEvent) =>
  e.type === 'pageview' || e.type === 'click' || e.type === 'form' || (e.type === 'custom' && e.interactive !== 'false');

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

export interface SessionBasisM1 {
  sessions: number;
  visitors: number;
  bounce: Ratio<'session'>;
  single_page: Ratio<'session'>;
  session_span_ms_median: number | null;
}

export function sessionBasis(segments: readonly Segment[]): SessionBasisM1 {
  const sessions = segments.filter((s) => !s.orphan);
  let bounce = 0;
  let single = 0;
  const spans: number[] = [];
  for (const s of sessions) {
    const inter = s.events.filter(isInteractive);
    const pv = inter.filter((e) => e.type === 'pageview').length;
    if (pv === 1) single++;
    if (pv === 1 && inter.length === 1) bounce++;
    spans.push(inter.length ? inter[inter.length - 1]!.t - inter[0]!.t : 0);
  }
  return {
    sessions: sessions.length,
    visitors: sessionVisitors(sessions).size,
    bounce: ratio(bounce, sessions.length, 'session'),
    single_page: ratio(single, sessions.length, 'session'),
    session_span_ms_median: median(spans),
  };
}

// MET-02: distinct anon_id over ALL events of the non-orphan segments given (S). Collect does not tie anon to sess,
// so one sess may carry several anon ids; each is a visitor (QCORE-02). Every visitor count and memory_id use this set.
export function sessionVisitors(segments: readonly Segment[]): Set<string> {
  const out = new Set<string>();
  for (const s of segments) if (!s.orphan) for (const e of s.events) out.add(e.anon_id);
  return out;
}

// MET-09: Σ latest-snapshot active_ms over the page instances whose PAGEVIEW is in this segment (wherever the
// snapshot event itself landed). An instance without a pageview (FX-06 /ghost) never contributes. null if none has one.
export function sessionActiveMs(seg: Segment, activeByPage: ReadonlyMap<string, number>): number | null {
  let sum: number | null = null;
  for (const page of new Set(seg.events.filter((e) => e.type === 'pageview').map((e) => e.page_id))) {
    const a = activeByPage.get(page);
    if (a !== undefined) sum = (sum ?? 0) + a;
  }
  return sum;
}

export interface SessionBasisM2 extends SessionBasisM1 {
  engaged: Ratio<'session'>;
  session_active_ms_median: number | null;
  memory_id: Ratio<'visitor'>;
}

// MET-06 engaged, MET-09 median active, memory_id (query-api SessionBasis.memory_id $comment) on top of M1.
export function sessionBasisM2(segments: readonly Segment[], activeByPage: ReadonlyMap<string, number>): SessionBasisM2 {
  const m1 = sessionBasis(segments);
  const sessions = segments.filter((s) => !s.orphan);
  let engaged = 0;
  const actives: number[] = [];
  const visitors = sessionVisitors(sessions);
  const memory = new Set<string>();
  for (const s of sessions) {
    const inter = s.events.filter(isInteractive);
    const pv = inter.filter((e) => e.type === 'pageview').length;
    const active = sessionActiveMs(s, activeByPage);
    if (active !== null) actives.push(active);
    if (pv >= 2 || inter.length > pv || (active ?? 0) >= METRICS.ENGAGED_ACTIVE_MS) engaged++;
    for (const e of s.events) if (e.idp === 'memory') memory.add(e.anon_id); // ⊆ visitors by construction
  }
  return {
    ...m1,
    engaged: ratio(engaged, sessions.length, 'session'),
    session_active_ms_median: median(actives),
    memory_id: ratio(memory.size, visitors.size, 'visitor'),
  };
}
