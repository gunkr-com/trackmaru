// Page-instance helpers (metrics.md MET-08, 10, 11, 14, 16). Pure: no DB, no time-zone math.
// A page instance is one page_id; the server uses only its highest-seq engagement snapshot (events.schema
// EngagementProps: "Server uses only the highest-seq snapshot per page"), never arrival or event time.
import { CONSTANTS, METRICS } from '@trackmaru/contracts/constants';
import { ratio, type Ratio } from './ratio.ts';

export interface SectionSnap {
  id: string;
  seen: boolean;
  vis_ms: number;
  act_ms: number;
  max_run_ms: number;
  first_ms: number | null;
}

export interface Snapshot {
  event_id: string;
  seq: number;
  t: number;
  active_ms: number;
  visible_ms: number;
  scroll_pct: number;
  final: boolean;
  sections: SectionSnap[];
  /** SDK build of the batch that carried this snapshot row; the scroll sampling of scroll_pct is classified from it. */
  sdk_version: string;
}

// Highest seq; equal seq (two ids) → lowest event_id, so the result never depends on input order.
export function latestSnapshot<S extends Pick<Snapshot, 'seq' | 'event_id'>>(snaps: readonly S[]): S | null {
  let best: S | null = null;
  for (const s of snaps) {
    if (!best || s.seq > best.seq || (s.seq === best.seq && s.event_id < best.event_id)) best = s;
  }
  return best;
}

export const isExposed = (s: Pick<SectionSnap, 'max_run_ms'>): boolean => s.max_run_ms >= METRICS.EXPOSE_MIN_RUN_MS;

// QSEC-DUP01 (query-decisions r3, ADR-015): the schema does not forbid a section id repeating inside one snapshot.
// The FIRST entry of each id (jsonb array order) is the canonical one, used whole — its seen / max_run_ms / vis_ms /
// act_ms are never mixed with another entry's (no max merge, no sum). Every section consumer (MET-13..15 rows,
// MET-20 goal rows, click_without_exposure) reads sections only through this helper.
export function uniqueSections<S extends Pick<SectionSnap, 'id'>>(sections: readonly S[]): S[] {
  const seen = new Set<string>();
  return sections.filter((s) => !seen.has(s.id) && (seen.add(s.id), true));
}

// metrics.md "스크롤 표본 정의" (metrics_version 2). The stored sdk_version is looked up by exact string in the registry;
// own-property lookup, so "constructor" or "__proto__" is unknown. null = not registered (unknown). The value is a
// client claim, not a verified build.
const SCROLL_REGISTRY: Readonly<Record<string, number>> = CONSTANTS.scroll_sampling.by_sdk_version;
/** Scroll sampling id that PageRow.scroll reports (2). */
export const SCROLL_SAMPLING_REPORTED: number = CONSTANTS.scroll_sampling.reported;
export function scrollSampling(sdkVersion: string): number | null {
  return Object.hasOwn(SCROLL_REGISTRY, sdkVersion) ? SCROLL_REGISTRY[sdkVersion]! : null;
}

export type ScrollKey = 'b0_24' | 'b25_49' | 'b50_74' | 'b75_99' | 'b100';
export interface ScrollBuckets extends Record<ScrollKey, number> {
  den: number;
}

export function scrollBucket(pct: number): ScrollKey {
  if (pct >= 100) return 'b100';
  if (pct >= 75) return 'b75_99';
  if (pct >= 50) return 'b50_74';
  if (pct >= 25) return 'b25_49';
  return 'b0_24';
}

// den = page instances with a snapshot (query-api ScrollBuckets.den).
export function scrollBuckets(pcts: readonly number[]): ScrollBuckets {
  const out: ScrollBuckets = { b0_24: 0, b25_49: 0, b50_74: 0, b75_99: 0, b100: 0, den: pcts.length };
  for (const p of pcts) out[scrollBucket(p)]++;
  return out;
}

// MET-11: Σ(max seq − distinct received seqs) / Σ max seq over page instances (pageview seq included).
export function seqGap(seqsPerInstance: readonly (readonly number[])[]): Ratio<'seq_slot'> {
  let missing = 0;
  let slots = 0;
  for (const seqs of seqsPerInstance) {
    if (seqs.length === 0) continue;
    let max = 0; // loop, not Math.max(...seqs): raw per-page lists have no size bound (QCORE-01)
    for (const s of seqs) if (s > max) max = s;
    slots += max;
    missing += max - new Set(seqs).size;
  }
  return ratio(missing, slots, 'seq_slot');
}

// MET-10: instances with ≥ 1 snapshot / instances (P).
export function engagementCoverage(latest: readonly (unknown | null)[]): Ratio<'page_instance'> {
  return ratio(latest.filter((s) => s !== null).length, latest.length, 'page_instance');
}
