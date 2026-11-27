import { describe, expect, it } from 'vitest';
import {
  attributionCheck,
  decodeCallbacks,
  framePercentile,
  overlapping,
  profileSdkMs,
  sdkIntervals,
  sdkMax,
  sdkSum,
  traceSdk,
} from './analyze.ts';
import type { PerfSnapshot } from './instrument.ts';

// [t0, t1, kind, owner]: kind 0 event, 1 io, 3 mo, 4 raf; owner 1 sdk
const flat = [0, 2, 0, 1, 5, 6, 4, 0, 9, 13, 1, 1, 20, 21, 3, 1];
const snap = (over: Partial<PerfSnapshot> = {}): PerfSnapshot => ({
  v: 1,
  callbacks: flat,
  nested: { sdk: 0, host: 0 },
  regs: { sdk: { event: 1, io: 1, mo: 1 }, host: { raf: 1 } },
  marks: {},
  longtaskSupported: true,
  longtasks: [],
  ...over,
});

describe('decode / ranges', () => {
  it('decodes flat records', () => {
    expect(decodeCallbacks(flat)[2]).toEqual({ t0: 9, t1: 13, kind: 'io', sdk: true });
  });
  it('sdkSum clips SDK callbacks to the range (window-only #1); host callbacks never count', () => {
    const cbs = decodeCallbacks(flat);
    expect(sdkSum(cbs, [0, 100])).toBe(2 + 4 + 1);
    expect(sdkSum(cbs, [10, 20.5])).toBe(3 + 0.5); // io 9–13 → 10–13, mo 20–21 → 20–20.5
  });
  it('sdkMax = longest whole SDK callback that overlaps the range; null when none', () => {
    const cbs = decodeCallbacks(flat);
    expect(sdkMax(cbs, [0, 100])).toBe(4);
    expect(sdkMax(cbs, [12, 14])).toBe(4); // not clipped: the callback took 4 ms
    expect(sdkMax(cbs, [30, 40])).toBeNull();
  });
  it('sdkIntervals lists SDK callback intervals', () => {
    expect(sdkIntervals(decodeCallbacks(flat))).toEqual([
      [0, 2],
      [9, 13],
      [20, 21],
    ]);
  });
});

describe('attributionCheck (harness §3-3)', () => {
  it('A: no SDK registration or callback at all', () => {
    expect(attributionCheck('A', snap()).ok).toBe(false);
    expect(attributionCheck('A', snap({ callbacks: [5, 6, 4, 0], regs: { sdk: {}, host: { raf: 1 } } })).ok).toBe(true);
  });
  it('B (sections off): observers are allowed (success detection stays, ADR-009/r1c §2); collected engagement must carry sections: [] (parent-approved redesign of harness §3-3)', () => {
    expect(attributionCheck('B', snap(), { engagementSections: 0 }).ok).toBe(true); // io/ro/mo registered, sections empty
    expect(attributionCheck('B', snap(), { engagementSections: 3 })).toMatchObject({ ok: false, reason: expect.stringMatching(/sections/) });
    expect(attributionCheck('B', snap(), { engagementSections: null })).toMatchObject({ ok: false, reason: expect.stringMatching(/no engagement/) });
    expect(attributionCheck('B', snap({ regs: { sdk: {}, host: {} } }), { engagementSections: 0 }).ok).toBe(false); // SDK must have run
  });
  it('C: no SDK mo', () => {
    expect(attributionCheck('C', snap()).ok).toBe(false);
    expect(attributionCheck('C', snap({ regs: { sdk: { event: 1, io: 1 }, host: {} } })).ok).toBe(true);
  });
  it('D: SDK must have registered something (otherwise the SDK did not run)', () => {
    expect(attributionCheck('D', snap()).ok).toBe(true);
    expect(attributionCheck('D', snap({ regs: { sdk: {}, host: {} } })).ok).toBe(false);
  });
});

describe('long-task attribution (ADR-016 #3, harness §10-3)', () => {
  it('a long task overlapping any SDK interval is SDK; touching edges count as overlap', () => {
    const lts = [
      [100, 60],
      [300, 50], // ends at 350: does not reach the SDK interval at 355
    ] as const;
    const sdk: Array<[number, number]> = [
      [150, 152],
      [355, 356],
    ];
    expect(overlapping(lts.map(([s, d]) => [s, s + d] as [number, number]), sdk)).toEqual([[100, 160]]);
    expect(overlapping([[300, 355]], [[355, 356]])).toEqual([[300, 355]]);
  });
});

describe('CDP trace (Chromium boot + SDK script intervals)', () => {
  const events = [
    { name: 'tm-perf-sync', cat: 'blink.user_timing', ph: 'R', ts: 5_000_000 },
    { name: 'EvaluateScript', ph: 'X', ts: 5_010_000, dur: 12_000, args: { data: { url: 'http://127.0.0.1:9/s/v1/tm.js' } } },
    { name: 'FunctionCall', ph: 'X', ts: 5_100_000, dur: 3_000, args: { data: { url: 'http://127.0.0.1:9/s/v1/tm.js' } } },
    { name: 'FunctionCall', ph: 'X', ts: 5_200_000, dur: 9_000, args: { data: { url: 'http://127.0.0.1:8/' } } },
  ];
  it('aligns trace time to the page clock via the sync mark and keeps only tm.js frames', () => {
    const r = traceSdk(events, { urlMarker: '/s/v1/tm.js', syncName: 'tm-perf-sync', syncNow: 1000 });
    expect(r.aligned).toBe(true);
    expect(r.intervals).toEqual([
      [1010, 1022],
      [1100, 1103],
    ]);
    expect(r.bootMs).toBe(12);
  });
  it('without the sync mark the trace cannot be aligned → aligned false, no intervals (never "0 SDK")', () => {
    const r = traceSdk(events.slice(1), { urlMarker: '/s/v1/tm.js', syncName: 'tm-perf-sync', syncNow: 1000 });
    expect(r).toEqual({ aligned: false, intervals: [], bootMs: null });
  });
});

describe('CPU profile (Promise / microtask cross-check, harness §9-4)', () => {
  it('sums sample time whose leaf frame is in tm.js', () => {
    const profile = {
      nodes: [
        { id: 1, callFrame: { url: '' } },
        { id: 2, callFrame: { url: 'http://127.0.0.1:9/s/v1/tm.js' } },
        { id: 3, callFrame: { url: 'http://127.0.0.1:8/' } },
      ],
      samples: [1, 2, 2, 3, 2],
      timeDeltas: [0, 1000, 1000, 2000, 500], // µs since previous sample
    };
    // sample i lasts until sample i+1: 2→1 ms, 2→2 ms, (3), 2→ last sample has no duration
    expect(profileSdkMs(profile, '/s/v1/tm.js')).toBe(3);
  });
});

describe('frame percentile (#4)', () => {
  it('p95 of frame intervals inside the range', () => {
    const ts = [0, 16, 32, 48, 64, 100, 116];
    expect(framePercentile(ts, [0, 70], 0.95)).toBe(16);
    expect(framePercentile(ts, [0, 120], 0.95)).toBe(36);
    expect(framePercentile([5], [0, 10], 0.95)).toBeNull();
  });
});
