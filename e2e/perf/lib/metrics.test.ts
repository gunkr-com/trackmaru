import { describe, expect, it } from 'vitest';
import type { PerfSnapshot } from './instrument.ts';
import { toRunMetrics, type RawRun } from './metrics.ts';

const snap = (over: Partial<PerfSnapshot> = {}): PerfSnapshot => ({
  v: 1,
  // sdk: boot-time event 10–12, window io 2000–2003, window mo 3000–3001; host raf 2500–2501
  callbacks: [10, 12, 0, 1, 2000, 2003, 1, 1, 2500, 2501, 4, 0, 3000, 3001, 3, 1],
  nested: { sdk: 0, host: 0 },
  regs: { sdk: { event: 1, io: 1, mo: 1 }, host: { raf: 1 } },
  marks: {},
  longtaskSupported: true,
  longtasks: [5, 60, 2001, 55, 4000, 70],
  ...over,
});
const raw = (over: Partial<RawRun> = {}): RawRun => ({
  mode: 'D',
  snapshot: snap(),
  frames: [900, 1000, 1016, 1032, 1050], // 900 is before the window and ignored
  marks: { consent: 0, windowStart: 1000, windowEnd: 6000 },
  resolution: { minStepMs: 0.005, crossOriginIsolated: true },
  servedSha: 'a'.repeat(64),
  expectSha: 'a'.repeat(64),
  trace: { aligned: true, intervals: [[0, 40]], bootMs: 40 },
  profileMs: null,
  engagementSections: 4,
  ...over,
});

describe('toRunMetrics', () => {
  it('#1 window-only SDK sum, #2 max from consent to window end (includes the boot-time callback)', () => {
    const m = toRunMetrics(raw());
    expect(m.windowSdkMs).toBe(3 + 1);
    expect(m.maxSdkMs).toBe(3);
    expect(m.bootMs).toBe(40);
  });

  it('#3 Chromium with an aligned trace: SDK = wrapper ∪ trace tm.js intervals; long tasks outside consent→end ignored', () => {
    const m = toRunMetrics(raw());
    // 5–65 overlaps trace boot 0–40 → SDK; 2001–2056 overlaps io 2000–2003 → SDK; 4000–4070 overlaps nothing
    expect(m.longtask).toEqual({ supported: true, total: 3, sdk: 2 });
    const later = toRunMetrics(raw({ marks: { consent: 100, windowStart: 1000, windowEnd: 3500 } }));
    expect(later.longtask.total).toBe(1); // 5–65 ends before consent, 4000 starts after the window
  });

  it('no aligned trace → sdk null (conservative counting happens in the verdict), never 0', () => {
    expect(toRunMetrics(raw({ trace: null })).longtask.sdk).toBeNull();
    expect(toRunMetrics(raw({ trace: { aligned: false, intervals: [], bootMs: null } })).longtask.sdk).toBeNull();
    expect(toRunMetrics(raw({ trace: null })).bootMs).toBeNull();
  });

  it('mode A: long-task SDK count from wrapper intervals only (there is no tm.js), sha not applicable', () => {
    const a = toRunMetrics(raw({ mode: 'A', snapshot: snap({ callbacks: [2500, 2501, 4, 0], regs: { sdk: {}, host: { raf: 1 } } }), servedSha: null, trace: null }));
    expect(a.longtask.sdk).toBe(0);
    expect(a.shaOk).toBe(true);
    expect(a.attribution.ok).toBe(true);
  });

  it('sha mismatch, not isolated and coarse timers are carried through', () => {
    const m = toRunMetrics(raw({ servedSha: 'b'.repeat(64), resolution: { minStepMs: 1, crossOriginIsolated: false } }));
    expect([m.shaOk, m.isolated, m.resolutionMs]).toEqual([false, false, 1]);
  });

  it('unsupported long tasks → supported false', () => {
    expect(toRunMetrics(raw({ snapshot: snap({ longtaskSupported: false, longtasks: [] }) })).longtask).toEqual({ supported: false, total: 0, sdk: null });
  });

  it('frame p95 inside the window; attribution check per mode', () => {
    const m = toRunMetrics(raw());
    expect(m.frameP95).toBe(18);
    expect(toRunMetrics(raw({ mode: 'B', engagementSections: 0 })).attribution.ok).toBe(true); // observers allowed in B
    expect(toRunMetrics(raw({ mode: 'B', engagementSections: 4 })).attribution.ok).toBe(false); // section data while sections off
  });
});
