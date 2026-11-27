// M2-10 analysis of raw in-page records (ADR-016, harness §3/§9/§10). Pure functions.
import { KINDS, type Kind, type PerfSnapshot } from './instrument.ts';
import { diffs, nearestRank } from './stats.ts';

export type Range = readonly [number, number];
export interface Cb {
  t0: number;
  t1: number;
  kind: Kind;
  sdk: boolean;
}
export type Mode = 'A' | 'B' | 'C' | 'D';

export function decodeCallbacks(flat: readonly number[]): Cb[] {
  const out: Cb[] = [];
  for (let i = 0; i + 3 < flat.length; i += 4) out.push({ t0: flat[i]!, t1: flat[i + 1]!, kind: KINDS[flat[i + 2]!]!, sdk: flat[i + 3] === 1 });
  return out;
}

const clip = (c: Cb, [s, e]: Range) => Math.max(0, Math.min(c.t1, e) - Math.max(c.t0, s));
const touches = (a0: number, a1: number, b0: number, b1: number) => a0 <= b1 && b0 <= a1;

/** #1: SDK self time inside the range (outer callbacks, clipped to the range). */
export function sdkSum(cbs: readonly Cb[], r: Range): number {
  let s = 0;
  for (const c of cbs) if (c.sdk) s += clip(c, r);
  return s;
}

/** #2: longest whole outer SDK callback that overlaps the range; null when there is none. */
export function sdkMax(cbs: readonly Cb[], [s, e]: Range): number | null {
  let m: number | null = null;
  for (const c of cbs) if (c.sdk && touches(c.t0, c.t1, s, e)) m = Math.max(m ?? 0, c.t1 - c.t0);
  return m;
}

export function sdkIntervals(cbs: readonly Cb[]): Array<[number, number]> {
  return cbs.filter((c) => c.sdk).map((c) => [c.t0, c.t1]);
}

/** Per-kind SDK sums in the range (report only). */
export function sdkByKind(cbs: readonly Cb[], r: Range): Partial<Record<Kind, number>> {
  const out: Partial<Record<Kind, number>> = {};
  for (const c of cbs) if (c.sdk) out[c.kind] = (out[c.kind] ?? 0) + clip(c, r);
  return out;
}

/**
 * Harness §3-3 (parent-approved redesign for B): A no SDK at all; B (data-sections=off) the SDK ran and every collected
 * engagement carried `sections: []` — observers are allowed because success detection stays on with sections off
 * (ADR-009, r1c §2), so C−B is a feature-difference reference, not pure IO cost; C no SDK mo; D the SDK ran.
 */
export function attributionCheck(mode: Mode, s: PerfSnapshot, extra: { engagementSections?: number | null } = {}): { ok: boolean; reason: string } {
  const sdkRegs = s.regs.sdk;
  const n = (k: Kind) => sdkRegs[k] ?? 0;
  const total = Object.values(sdkRegs).reduce<number>((a, b) => a + (b ?? 0), 0);
  const sdkCallbacks = decodeCallbacks(s.callbacks).filter((c) => c.sdk).length;
  if (mode === 'A') return total === 0 && sdkCallbacks === 0 ? { ok: true, reason: '' } : { ok: false, reason: `A: ${total} SDK registrations, ${sdkCallbacks} SDK callbacks` };
  if (mode === 'B') {
    if (total === 0) return { ok: false, reason: 'B: no SDK registration (SDK did not run)' };
    const es = extra.engagementSections ?? null;
    if (es === null) return { ok: false, reason: 'B: no engagement collected (cannot verify sections off)' };
    return es === 0 ? { ok: true, reason: '' } : { ok: false, reason: `B: engagement carried ${es} sections while data-sections=off` };
  }
  if (mode === 'C') return n('mo') === 0 ? { ok: true, reason: '' } : { ok: false, reason: `C: SDK mo registrations ${n('mo')}` };
  return total > 0 ? { ok: true, reason: '' } : { ok: false, reason: 'D: no SDK registration (SDK did not run)' };
}

/** Long tasks (as [start, end]) that overlap any SDK interval; touching edges count. */
export function overlapping(lts: ReadonlyArray<readonly [number, number]>, sdk: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  return lts.filter(([a, b]) => sdk.some(([c, d]) => touches(a, b, c, d))).map(([a, b]) => [a, b]);
}

export function longTaskIntervals(flat: readonly number[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i + 1 < flat.length; i += 2) out.push([flat[i]!, flat[i]! + flat[i + 1]!]);
  return out;
}

interface TraceEvent {
  name?: string;
  ph?: string;
  ts?: number;
  dur?: number;
  args?: { data?: { url?: string } };
}

/**
 * Chromium trace: tm.js EvaluateScript / FunctionCall frames on the page clock (high-resolution time).
 * Alignment uses a user-timing mark (syncName) taken at a known page-clock value (syncNow). Without it the trace
 * cannot be aligned and yields no intervals (callers must then use the conservative rule, never "0 SDK").
 */
export function traceSdk(events: readonly TraceEvent[], o: { urlMarker: string; syncName: string; syncNow: number }): { aligned: boolean; intervals: Array<[number, number]>; bootMs: number | null } {
  const sync = events.find((e) => e.name === o.syncName && typeof e.ts === 'number');
  if (!sync) return { aligned: false, intervals: [], bootMs: null };
  const offset = sync.ts! / 1000 - o.syncNow;
  const intervals: Array<[number, number]> = [];
  let boot = 0;
  for (const e of events) {
    if (e.ph !== 'X' || typeof e.ts !== 'number' || typeof e.dur !== 'number') continue;
    if (e.name !== 'EvaluateScript' && e.name !== 'FunctionCall') continue;
    if (!(e.args?.data?.url ?? '').includes(o.urlMarker)) continue;
    const t0 = e.ts / 1000 - offset;
    intervals.push([t0, t0 + e.dur / 1000]);
    if (e.name === 'EvaluateScript') boot += e.dur / 1000;
  }
  return { aligned: true, intervals, bootMs: boot };
}

interface CpuProfile {
  nodes: ReadonlyArray<{ id: number; callFrame: { url: string } }>;
  samples: readonly number[];
  timeDeltas: readonly number[];
}

/** Sampled time (ms) whose leaf frame is in tm.js. Sample i lasts until sample i+1 (timeDeltas[i+1]). */
export function profileSdkMs(p: CpuProfile, urlMarker: string): number {
  const sdkNodes = new Set(p.nodes.filter((n) => n.callFrame.url.includes(urlMarker)).map((n) => n.id));
  let us = 0;
  for (let i = 0; i + 1 < p.samples.length; i++) if (sdkNodes.has(p.samples[i]!)) us += p.timeDeltas[i + 1] ?? 0;
  return us / 1000;
}

/** Percentile of frame intervals whose timestamps both fall inside the range. */
export function framePercentile(ts: readonly number[], [s, e]: Range, p: number): number | null {
  return nearestRank(diffs(ts.filter((t) => t >= s && t <= e)), p);
}
