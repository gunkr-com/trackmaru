import { describe, expect, it } from 'vitest';
import { BUDGET, judgeEngine, judgeSize, overall, sizeSummary, type Bundle, type RunMetrics } from './verdict.ts';

const run = (over: Partial<RunMetrics> = {}): RunMetrics => ({
  isolated: true,
  resolutionMs: 0.005,
  shaOk: true,
  attribution: { ok: true, reason: '' },
  windowSdkMs: 10,
  maxSdkMs: 3,
  frameP95: 16.7,
  longtask: { supported: true, total: 0, sdk: 0 },
  bootMs: 4,
  profileSdkMs: 10, // Chromium 1× runs always carry the separate profile run (null = missing → 판정 보류)
  profileWrappedMs: null,
  ...over,
});
const bundle = (d: Partial<RunMetrics> = {}, a: Partial<RunMetrics> = {}): Bundle => ({ A: run({ windowSdkMs: 0, maxSdkMs: null, ...a }), B: run(), C: run(), D: run(d) });
const five = (d: Partial<RunMetrics> = {}, a: Partial<RunMetrics> = {}) => Array.from({ length: 5 }, () => bundle(d, a));
const eng = (bundles: Bundle[], cpu: 1 | 4 = 1, engine = 'chromium') => judgeEngine({ engine, env: 'darwin', cpu, bundles });

describe('ADR-016 #1 self time', () => {
  it('median of D window sums ≤ 50 ms → PASS; > 50 → FAIL', () => {
    expect(eng(five({ windowSdkMs: 50 })).items['1'].verdict).toBe('PASS');
    expect(eng(five({ windowSdkMs: 50.01 })).items['1'].verdict).toBe('FAIL');
  });
  it('CPU 4× uses 200 ms; items 2–4 are report-only there', () => {
    const r = eng(five({ windowSdkMs: 180 }), 4);
    expect(r.items['1'].verdict).toBe('PASS');
    expect(r.items['2'].verdict).toBe('참고');
  });
  it('timer resolution coarser than 0.1 ms in any run → #1 and #2 판정 불가', () => {
    const b = five();
    b[2]!.A.resolutionMs = 1;
    const r = eng(b);
    expect([r.items['1'].verdict, r.items['2'].verdict]).toEqual(['판정 불가', '판정 불가']);
    expect(r.items['4'].verdict).toBe('PASS');
  });
  it('profile shows much more tm.js time than the wrapped callbacks (Promise/microtask) → 판정 보류, never PASS', () => {
    expect(eng(five({ windowSdkMs: 10, profileSdkMs: 30 })).items['1'].verdict).toBe('판정 보류');
    expect(eng(five({ windowSdkMs: 10, profileSdkMs: 14 })).items['1'].verdict).toBe('PASS');
  });
  it('parent hole: wrapper within budget but profile over budget (49 / 70) → 판정 보류, never PASS (gap 21 < 24.5 alone would pass)', () => {
    const r = eng(five({ windowSdkMs: 49, profileSdkMs: 70 })).items['1'];
    expect(r.verdict).toBe('판정 보류');
    expect(r.note).toMatch(/profile .*budget/);
  });
  it('Chromium 1× without the profile run (null in any bundle) → 판정 보류, not a silent PASS', () => {
    const b = five();
    b[3]!.D.profileSdkMs = null;
    expect(eng(b).items['1']).toMatchObject({ verdict: '판정 보류', note: expect.stringMatching(/profile missing/) });
  });
  it('non-Chromium engines have no profile: PASS stays possible but the microtask limit is stated', () => {
    const r = eng(five({ windowSdkMs: 20, profileSdkMs: null }), 1, 'webkit').items['1'];
    expect(r.verdict).toBe('PASS');
    expect(r.note).toMatch(/microtask/);
  });
  it('CPU 4× keeps #1 at 200 ms without a required profile (reference scope unchanged)', () => {
    expect(eng(five({ windowSdkMs: 150, profileSdkMs: null }), 4).items['1'].verdict).toBe('PASS');
  });
  it('the profile gap is taken inside the profile run when its wrapped sum is given (profiling never runs in the measured D run)', () => {
    expect(eng(five({ windowSdkMs: 10, profileSdkMs: 30, profileWrappedMs: 28 })).items['1'].verdict).toBe('PASS');
    expect(eng(five({ windowSdkMs: 10, profileSdkMs: 30, profileWrappedMs: 12 })).items['1'].verdict).toBe('판정 보류');
  });
});

describe('#2 max callback (consent → window end)', () => {
  it('max over bundles < 50 → PASS; = 50 → FAIL; null → 판정 불가; boot time reported separately', () => {
    expect(eng(five({ maxSdkMs: 49.9 })).items['2'].verdict).toBe('PASS');
    expect(eng(five({ maxSdkMs: 50 })).items['2'].verdict).toBe('FAIL');
    expect(eng(five({ maxSdkMs: null })).items['2'].verdict).toBe('판정 불가');
    expect(eng(five({ bootMs: 7 })).boot).toEqual([7, 7, 7, 7, 7]);
    expect(eng(five({ bootMs: null })).boot).toEqual(['미측정', '미측정', '미측정', '미측정', '미측정']);
  });
});

describe('#3 long tasks', () => {
  it('unsupported → 미지원 (never 0)', () => {
    expect(eng(five({ longtask: { supported: false, total: 0, sdk: null } })).items['3'].verdict).toBe('미지원');
  });
  it('SDK-attributed long tasks 0 in every bundle → PASS; any → FAIL; D−A counts kept as raw only', () => {
    expect(eng(five({ longtask: { supported: true, total: 2, sdk: 0 } }, { longtask: { supported: true, total: 1, sdk: 0 } })).items['3'].verdict).toBe('PASS');
    const b = five();
    b[4]!.D.longtask = { supported: true, total: 1, sdk: 1 };
    const r = eng(b);
    expect(r.items['3'].verdict).toBe('FAIL');
    expect(r.items['3'].raw).toHaveLength(5);
  });
  it('no attribution means (sdk null) → all D long tasks count as SDK (conservative)', () => {
    const r = eng(five({ longtask: { supported: true, total: 1, sdk: null } }));
    expect(r.items['3'].verdict).toBe('FAIL');
    expect(r.items['3'].note).toMatch(/conservative/);
    expect(eng(five({ longtask: { supported: true, total: 0, sdk: null } })).items['3'].verdict).toBe('PASS');
  });
});

describe('#4 frame p95 (paired D − A per bundle, median of 5, max reported)', () => {
  it('median diff ≤ 1 ms → PASS; > 1 → FAIL; missing value → 판정 불가', () => {
    expect(eng(five({ frameP95: 17.7 }, { frameP95: 16.7 })).items['4'].verdict).toBe('PASS');
    expect(eng(five({ frameP95: 17.8 }, { frameP95: 16.7 })).items['4'].verdict).toBe('FAIL');
    expect(eng(five({ frameP95: null })).items['4'].verdict).toBe('판정 불가');
  });
});

describe('run validity', () => {
  it('not cross-origin isolated, wrong tm.js bytes or failed attribution → items 1–4 판정 불가 with the reason', () => {
    for (const bad of [{ isolated: false }, { shaOk: false }, { attribution: { ok: false, reason: 'B: SDK io/ro/mo registrations 1/0/0' } }] as Partial<RunMetrics>[]) {
      const b = five();
      Object.assign(b[1]!.B, bad);
      const r = eng(b);
      expect(['1', '2', '3', '4'].map((k) => r.items[k as '1'].verdict)).toEqual(['판정 불가', '판정 불가', '판정 불가', '판정 불가']);
      expect(r.reasons.length).toBeGreaterThan(0);
    }
  });
  it('fewer than 5 bundles → 판정 불가', () => {
    expect(eng(five().slice(0, 4)).items['1'].verdict).toBe('판정 불가');
  });
});

describe('#5 size (ADR-016 #5 O3: current 8192, original 6144 always recorded first) and overall', () => {
  const tm = (gzip: number, brotli = 1) => ({ 'tm.js': { raw: 1, gzip, brotli } });
  it('thresholds: current 8192, legacy 6144; #1–#4 values unchanged', () => {
    expect(BUDGET.sizeGzipBytes).toBe(8192);
    expect(BUDGET.sizeGzipBytesLegacy).toBe(6144);
    expect([BUDGET.selfTimeMs[1], BUDGET.selfTimeMs[4], BUDGET.callbackMaxMs, BUDGET.frameP95DeltaMs, BUDGET.timerResolutionMs, BUDGET.bundles]).toEqual([50, 200, 50, 1, 0.1, 5]);
  });
  it('current boundary: 8192 → PASS (margin 0), 8193 → FAIL (margin −1); the top-level verdict is the current one', () => {
    expect(judgeSize(tm(8192))).toMatchObject({ verdict: 'PASS', current: { limit: 8192, verdict: 'PASS', margin: 0 } });
    expect(judgeSize(tm(8193))).toMatchObject({ verdict: 'FAIL', current: { limit: 8192, verdict: 'FAIL', margin: -1 } });
  });
  it('original boundary kept: 6144 → legacy PASS (over 0), 6145 → legacy FAIL (over 1)', () => {
    expect(judgeSize(tm(6144)).legacy).toEqual({ limit: 6144, verdict: 'PASS', over: 0 });
    expect(judgeSize(tm(6145)).legacy).toEqual({ limit: 6144, verdict: 'FAIL', over: 1 });
  });
  it('final f1-m bytes 8016: legacy FAIL +1872 and current PASS with margin 176, both recorded', () => {
    const r = judgeSize({ 'tm.js': { raw: 18683, gzip: 8016, brotli: 7363 }, 'stub.min.js': { raw: 1777, gzip: 998, brotli: 872 }, 'index.js': { raw: 18250, gzip: 7821, brotli: 7169 } });
    expect(r).toMatchObject({ verdict: 'PASS', gzip: 8016, brotli: 7363, legacy: { limit: 6144, verdict: 'FAIL', over: 1872 }, current: { limit: 8192, verdict: 'PASS', margin: 176 } });
    expect(r.side).toEqual({ 'stub.min.js': 998, 'index.js': 7821 }); // brotli/stub/ESM stay side numbers
  });
  it('no tm.js → 판정 불가 for both, nothing invented', () => {
    expect(judgeSize({})).toMatchObject({ verdict: '판정 불가', gzip: null, legacy: { limit: 6144, verdict: '판정 불가', over: null }, current: { limit: 8192, verdict: '판정 불가', margin: null } });
  });
  it('summary line: original 6144 verdict first, then the current 8192 verdict and margin', () => {
    const line = sizeSummary(judgeSize(tm(8016, 7363)));
    expect(line).toContain('original 6144 B: FAIL (+1872 B)');
    expect(line).toContain('current 8192 B: PASS (margin 176 B)');
    expect(line.indexOf('original 6144')).toBeLessThan(line.indexOf('current 8192'));
    expect(sizeSummary(judgeSize(tm(8193)))).toContain('current 8192 B: FAIL (margin -1 B)');
    expect(sizeSummary(judgeSize({}))).toContain('original 6144 B: 판정 불가');
  });
  it('overall per support range: any FAIL → FAIL; anything not PASS → NOT PASS; only all-PASS is PASS', () => {
    expect(overall(['PASS', 'PASS'])).toBe('PASS');
    expect(overall(['PASS', '미지원'])).toBe('NOT PASS');
    expect(overall(['PASS', '판정 불가', 'FAIL'])).toBe('FAIL');
    expect(overall(['참고', 'PASS'])).toBe('PASS'); // report-only rows do not decide
  });
});
