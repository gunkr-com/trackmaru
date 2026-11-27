// M2-10: one run's raw page/trace data → RunMetrics for the verdict (ADR-016 #1–#4, harness §10).
import { attributionCheck, decodeCallbacks, framePercentile, longTaskIntervals, overlapping, sdkIntervals, sdkMax, sdkSum, type Mode } from './analyze.ts';
import type { PerfSnapshot } from './instrument.ts';
import type { RunMetrics } from './verdict.ts';

export interface RawRun {
  mode: Mode;
  snapshot: PerfSnapshot;
  /** Host rAF timestamps from the load driver (page clock). */
  frames: number[];
  /** Page-clock marks: consent call, start and end of the 5 s load window. */
  marks: { consent: number; windowStart: number; windowEnd: number };
  resolution: { minStepMs: number | null; crossOriginIsolated: boolean };
  /** sha256 of the tm.js bytes the server sent (null in mode A: no tm.js). */
  servedSha: string | null;
  /** Pinned snapshot sha256; null only in smoke runs. */
  expectSha: string | null;
  /** Chromium CDP trace already aligned to the page clock; null when no trace was taken. */
  trace: { aligned: boolean; intervals: Array<[number, number]>; bootMs: number | null } | null;
  /** Chromium CPU profile tm.js time inside the window; null when not profiled. */
  profileMs: number | null;
  /** Sum of `sections` lengths over engagements collected after the window (page-exit flush); null = none collected. */
  engagementSections: number | null;
}

export function toRunMetrics(r: RawRun): RunMetrics {
  const cbs = decodeCallbacks(r.snapshot.callbacks);
  const { consent, windowStart, windowEnd } = r.marks;
  const lts = longTaskIntervals(r.snapshot.longtasks).filter(([a, b]) => a <= windowEnd && b >= consent);
  const wrapper = sdkIntervals(cbs);
  let sdk: number | null = null;
  if (r.snapshot.longtaskSupported) {
    if (r.mode === 'A') sdk = overlapping(lts, wrapper).length;
    else if (r.trace?.aligned) sdk = overlapping(lts, [...wrapper, ...r.trace.intervals]).length;
  }
  return {
    isolated: r.resolution.crossOriginIsolated,
    resolutionMs: r.resolution.minStepMs,
    shaOk: r.mode === 'A' || r.expectSha === null || r.servedSha === r.expectSha,
    attribution: attributionCheck(r.mode, r.snapshot, { engagementSections: r.engagementSections }),
    windowSdkMs: sdkSum(cbs, [windowStart, windowEnd]),
    maxSdkMs: sdkMax(cbs, [consent, windowEnd]),
    frameP95: framePercentile(r.frames, [windowStart, windowEnd], 0.95),
    longtask: r.snapshot.longtaskSupported ? { supported: true, total: lts.length, sdk } : { supported: false, total: 0, sdk: null },
    bootMs: r.trace?.aligned ? r.trace.bootMs : null,
    profileSdkMs: r.profileMs,
    profileWrappedMs: null,
  };
}
