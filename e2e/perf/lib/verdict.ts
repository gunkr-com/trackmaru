// M2-10 verdicts per engine × environment (ADR-016 #1–#5, harness §9/§10). Thresholds are ADR-016 values and must
// not change here. 판정 불가 / 미지원 / 판정 보류 / 미측정 are never merged into PASS.
import { median, pairedDiffs } from './stats.ts';

export type Verdict = 'PASS' | 'FAIL' | '판정 불가' | '미지원' | '판정 보류' | '참고';

export const BUDGET = {
  selfTimeMs: { 1: 50, 4: 200 },
  callbackMaxMs: 50,
  frameP95DeltaMs: 1,
  /** #5 current: single tm.js gzip9 ≤ 8192 (ADR-016 #5 O3, parent decision 2026-11-14). */
  sizeGzipBytes: 8192,
  /** #5 original A-09 value (unfounded assumption): still judged and always reported first, never dropped. */
  sizeGzipBytesLegacy: 6144,
  timerResolutionMs: 0.1,
  bundles: 5,
} as const;

/**
 * Harness parameter (architect, not an ADR-016 value): the Chromium CPU profile is a cross-check for work the
 * wrapper cannot see (Promise reactions, microtasks). If median(profile tm.js ms) − median(wrapped SDK ms) exceeds
 * max(5 ms, 50 % of the wrapped value), #1 is 판정 보류 instead of PASS.
 */
export const PROFILE_GAP = { absMs: 5, rel: 0.5 } as const;

export interface RunMetrics {
  isolated: boolean;
  resolutionMs: number | null;
  shaOk: boolean;
  attribution: { ok: boolean; reason: string };
  /** #1: SDK self time inside the 5 s window. */
  windowSdkMs: number;
  /** #2: longest outer SDK callback, consent → window end; null when none was recorded. */
  maxSdkMs: number | null;
  frameP95: number | null;
  /** #3: sdk = SDK-attributed long tasks (consent → window end); null = no attribution means for this run. */
  longtask: { supported: boolean; total: number; sdk: number | null };
  bootMs: number | null;
  /** Chromium CPU profile tm.js time in the separate D profile run of this bundle; null when not profiled. */
  profileSdkMs: number | null;
  /** Wrapped SDK window sum measured in that same profile run (the gap is taken inside one run). */
  profileWrappedMs: number | null;
}
export interface Bundle {
  A: RunMetrics;
  B: RunMetrics;
  C: RunMetrics;
  D: RunMetrics;
}
export interface EngineInput {
  engine: string;
  env: string;
  cpu: 1 | 4;
  bundles: Bundle[];
}
export interface Item {
  verdict: Verdict;
  value?: number | null;
  values?: Array<number | null>;
  raw?: unknown[];
  note?: string;
}
export interface EngineResult {
  engine: string;
  env: string;
  cpu: 1 | 4;
  items: Record<'1' | '2' | '3' | '4', Item>;
  boot: Array<number | '미측정'>;
  reasons: string[];
}

const MODES = ['A', 'B', 'C', 'D'] as const;

export function judgeEngine(e: EngineInput): EngineResult {
  const reasons: string[] = [];
  const runs = e.bundles.flatMap((b, i) => MODES.map((m) => ({ i, m, r: b[m] })));
  for (const { i, m, r } of runs) {
    if (!r.isolated) reasons.push(`bundle ${i + 1} ${m}: not crossOriginIsolated`);
    if (!r.shaOk) reasons.push(`bundle ${i + 1} ${m}: tm.js bytes differ from the pinned snapshot`);
    if (!r.attribution.ok) reasons.push(`bundle ${i + 1} ${m}: attribution check failed (${r.attribution.reason})`);
  }
  if (e.bundles.length !== BUDGET.bundles) reasons.push(`bundles ${e.bundles.length}/${BUDGET.bundles}`);
  const invalid = reasons.length > 0;
  const coarse = runs.filter(({ r }) => r.resolutionMs === null || r.resolutionMs > BUDGET.timerResolutionMs);
  const resNote = coarse.length ? `timer resolution > ${BUDGET.timerResolutionMs} ms or unknown in ${coarse.length} run(s)` : '';
  const D = e.bundles.map((b) => b.D);
  const A = e.bundles.map((b) => b.A);
  const na = (note: string): Item => ({ verdict: '판정 불가', note });
  const boot = D.map((r) => (r.bootMs === null ? ('미측정' as const) : r.bootMs));

  // #1
  let i1: Item;
  const sums = D.map((r) => r.windowSdkMs);
  const med1 = median(sums);
  if (invalid) i1 = na(reasons.join('; '));
  else if (resNote) i1 = na(resNote);
  else {
    i1 = { verdict: med1! <= BUDGET.selfTimeMs[e.cpu] ? 'PASS' : 'FAIL', value: med1, values: sums };
    if (e.cpu === 1 && e.engine === 'chromium' && i1.verdict === 'PASS') {
      // Required cross-check (parent): the separate D profile run of every CPU 1× bundle (same 5 s window shape).
      const prof = D.map((r) => r.profileSdkMs);
      if (prof.some((p) => p === null)) i1 = { ...i1, verdict: '판정 보류', note: 'profile missing in a CPU 1× bundle (Promise/microtask cross-check not done): re-measure' };
      else {
        const pMed = median(prof as number[])!;
        const wrapped = median(D.map((r) => r.profileWrappedMs ?? r.windowSdkMs))!;
        const gap = pMed - wrapped;
        if (pMed > BUDGET.selfTimeMs[1]) i1 = { ...i1, verdict: '판정 보류', note: `profile tm.js ${pMed.toFixed(2)} ms exceeds the ${BUDGET.selfTimeMs[1]} ms budget while wrapped callbacks pass: investigate / re-measure` };
        else if (gap > Math.max(PROFILE_GAP.absMs, PROFILE_GAP.rel * wrapped)) i1 = { ...i1, verdict: '판정 보류', note: `profile tm.js exceeds wrapped callbacks by ${gap.toFixed(2)} ms` };
      }
    } else if (e.cpu === 1 && e.engine !== 'chromium' && i1.verdict === 'PASS') {
      i1 = { ...i1, note: 'no CPU profile in this engine: Promise/microtask time not measured (stated limit)' };
    }
  }
  if (e.cpu === 4) {
    const ref: Item = { verdict: '참고', note: 'CPU 4× bundles decide #1 only (ADR-016)' };
    return { engine: e.engine, env: e.env, cpu: e.cpu, items: { '1': i1, '2': ref, '3': ref, '4': ref }, boot, reasons };
  }

  // #2
  let i2: Item;
  const maxes = D.map((r) => r.maxSdkMs);
  if (invalid) i2 = na(reasons.join('; '));
  else if (resNote) i2 = na(resNote);
  else if (maxes.some((x) => x === null)) i2 = na('no SDK callback recorded in a D run');
  else {
    const m = Math.max(...(maxes as number[]));
    i2 = { verdict: m < BUDGET.callbackMaxMs ? 'PASS' : 'FAIL', value: m, values: maxes };
  }

  // #3
  let i3: Item;
  const raw3 = e.bundles.map((b, i) => ({ bundle: i + 1, A_total: b.A.longtask.total, D_total: b.D.longtask.total, D_minus_A: b.D.longtask.total - b.A.longtask.total, D_sdk: b.D.longtask.sdk }));
  if (invalid) i3 = na(reasons.join('; '));
  else if (D.some((r) => !r.longtask.supported)) i3 = { verdict: '미지원', note: 'longtask not in PerformanceObserver.supportedEntryTypes', raw: raw3 };
  else {
    const conservative = D.some((r) => r.longtask.sdk === null);
    const sdk = D.reduce((n, r) => n + (r.longtask.sdk ?? r.longtask.total), 0);
    i3 = { verdict: sdk === 0 ? 'PASS' : 'FAIL', value: sdk, raw: raw3, ...(conservative ? { note: 'conservative: runs without attribution count all D long tasks as SDK' } : {}) };
  }

  // #4
  let i4: Item;
  const dp = D.map((r) => r.frameP95);
  const ap = A.map((r) => r.frameP95);
  if (invalid) i4 = na(reasons.join('; '));
  else if ([...dp, ...ap].some((x) => x === null)) i4 = na('frame p95 missing in a run');
  else {
    const d = pairedDiffs(dp as number[], ap as number[]);
    const m = median(d)!;
    i4 = { verdict: m <= BUDGET.frameP95DeltaMs ? 'PASS' : 'FAIL', value: m, values: d, note: `max ${Math.max(...d).toFixed(2)} ms` };
  }

  return { engine: e.engine, env: e.env, cpu: e.cpu, items: { '1': i1, '2': i2, '3': i3, '4': i4 }, boot, reasons };
}

/** #5: tm.js gzip level 9 is canonical; brotli, stub and ESM are side numbers. Both the original 6144 and the current
 * 8192 limit are judged; the top-level verdict (used by `overall`) is the current one. */
export interface SizeResult {
  verdict: Verdict;
  gzip: number | null;
  brotli: number | null;
  side: Record<string, number>;
  /** Original A-09 limit: over = gzip − limit (> 0 means over). */
  legacy: { limit: number; verdict: Verdict; over: number | null };
  /** Current limit: margin = limit − gzip (< 0 means over). */
  current: { limit: number; verdict: Verdict; margin: number | null };
}
export function judgeSize(size: Record<string, { raw: number; gzip: number; brotli: number }>): SizeResult {
  const tm = size['tm.js'];
  const side: Record<string, number> = {};
  for (const [k, v] of Object.entries(size)) if (k !== 'tm.js') side[k] = v.gzip;
  const L = BUDGET.sizeGzipBytesLegacy;
  const C = BUDGET.sizeGzipBytes;
  if (!tm)
    return { verdict: '판정 불가', gzip: null, brotli: null, side, legacy: { limit: L, verdict: '판정 불가', over: null }, current: { limit: C, verdict: '판정 불가', margin: null } };
  const current = { limit: C, verdict: (tm.gzip <= C ? 'PASS' : 'FAIL') as Verdict, margin: C - tm.gzip };
  const legacy = { limit: L, verdict: (tm.gzip <= L ? 'PASS' : 'FAIL') as Verdict, over: tm.gzip - L };
  return { verdict: current.verdict, gzip: tm.gzip, brotli: tm.brotli, side, legacy, current };
}

/** Report line: the original 6144 verdict comes first, then the current limit with its margin. */
export function sizeSummary(r: SizeResult): string {
  const legacy = r.legacy.over === null ? r.legacy.verdict : `${r.legacy.verdict} (${r.legacy.over > 0 ? '+' : ''}${r.legacy.over} B)`;
  const current = r.current.margin === null ? r.current.verdict : `${r.current.verdict} (margin ${r.current.margin} B)`;
  return `original ${r.legacy.limit} B: ${legacy}; current ${r.current.limit} B: ${current} — tm.js gzip9 ${r.gzip ?? 'n/a'} B, brotli ${r.brotli ?? 'n/a'} B (side: ${JSON.stringify(r.side)})`;
}

/** One support range (engine × env): any FAIL → FAIL; anything else that is not PASS → NOT PASS. */
export function overall(vs: readonly Verdict[]): 'PASS' | 'FAIL' | 'NOT PASS' {
  const decided = vs.filter((v) => v !== '참고');
  if (decided.includes('FAIL')) return 'FAIL';
  return decided.every((v) => v === 'PASS') ? 'PASS' : 'NOT PASS';
}
