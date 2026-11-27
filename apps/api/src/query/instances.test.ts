// Page-instance helpers (metrics.md MET-08, 10, 11, 14, 16): pure, no DB, no time-zone math.
import { describe, expect, it } from 'vitest';
import { engagementCoverage, isExposed, latestSnapshot, scrollBucket, scrollBuckets, seqGap, uniqueSections, type Snapshot, scrollSampling } from './instances.ts';

const snap = (event_id: string, seq: number, t: number, active_ms: number, extra: Partial<Snapshot> = {}): Snapshot => ({
  event_id, seq, t, active_ms, visible_ms: active_ms, scroll_pct: 0, final: false, sections: [], sdk_version: '0.2.0', ...extra,
});
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('latestSnapshot (MET-08: highest seq only)', () => {
  it('FX-06 P7: seq 4 wins over seq 2 whatever the arrival order', () => {
    const s2 = snap(id(303), 2, 2_000, 5_000);
    const s4 = snap(id(304), 4, 3_000, 9_000);
    expect(latestSnapshot([s4, s2])!.active_ms).toBe(9_000);
    expect(latestSnapshot([s2, s4])!.active_ms).toBe(9_000);
  });
  it('a higher seq with an EARLIER occurred_at still wins (no max-occurred_at shortcut)', () => {
    const s5 = snap(id(5), 5, 1_000, 7_000); // clock adjusted / skewed: earlier time, later seq
    const s4 = snap(id(4), 4, 9_000, 3_000);
    expect(latestSnapshot([s4, s5])!.seq).toBe(5);
    expect(latestSnapshot([s5, s4])!.seq).toBe(5);
  });
  it('equal seq with different ids: deterministic (lowest event_id), independent of input order', () => {
    const a = snap(id(11), 3, 1_000, 100);
    const b = snap(id(12), 3, 1_000, 200);
    expect(latestSnapshot([a, b])!.event_id).toBe(id(11));
    expect(latestSnapshot([b, a])!.event_id).toBe(id(11));
  });
  it('no snapshot → null (not 0)', () => {
    expect(latestSnapshot([])).toBeNull();
  });
});

describe('uniqueSections (QSEC-DUP01, query-decisions r3): first entry per id, array order kept, fields never mixed', () => {
  const s = (id: string, run: number, vis: number) => ({ id, seen: run > 0, vis_ms: vis, act_ms: vis, max_run_ms: run, first_ms: run > 0 ? 0 : null });
  it('keeps the first entry of each id whole, in snapshot order', () => {
    const a1 = s('a', 0, 10);
    const b = s('b', 5000, 50);
    const a2 = s('a', 2000, 900);
    expect(uniqueSections([a1, b, a2])).toEqual([a1, b]);
    expect(uniqueSections([a2, b, a1])).toEqual([a2, b]);
  });
  it('no duplicates → unchanged; empty → empty', () => {
    const list = [s('x', 1, 1), s('y', 2, 2)];
    expect(uniqueSections(list)).toEqual(list);
    expect(uniqueSections([])).toEqual([]);
  });
});

describe('isExposed (MET-14, EXPOSE_MIN_RUN_MS = 1000, inclusive)', () => {
  it('999 is not exposed, 1000 is', () => {
    expect(isExposed({ max_run_ms: 999 })).toBe(false);
    expect(isExposed({ max_run_ms: 1000 })).toBe(true);
  });
});

describe('scroll buckets (MET-16)', () => {
  it('boundaries 0/24 | 25/49 | 50/74 | 75/99 | 100', () => {
    expect([0, 24, 25, 49, 50, 74, 75, 99, 100].map(scrollBucket)).toEqual([
      'b0_24', 'b0_24', 'b25_49', 'b25_49', 'b50_74', 'b50_74', 'b75_99', 'b75_99', 'b100',
    ]);
  });
  it('FX-01 "/" distribution: 60, 25, 100 → b25_49 1, b50_74 1, b100 1, den 3', () => {
    expect(scrollBuckets([60, 25, 100])).toEqual({ b0_24: 0, b25_49: 1, b50_74: 1, b75_99: 0, b100: 1, den: 3 });
  });
  it('no snapshots → all zero, den 0', () => {
    expect(scrollBuckets([])).toEqual({ b0_24: 0, b25_49: 0, b50_74: 0, b75_99: 0, b100: 0, den: 0 });
  });
});

describe('seqGap (MET-11)', () => {
  it('FX-06: P6 seqs {1}, P7 seqs {1,2,4} → 1/5', () => {
    expect(seqGap([[1], [1, 4, 2]])).toEqual({ num: 1, den: 5, den_type: 'seq_slot', low_sample: true, rate: 0.2 });
  });
  it('counts DISTINCT seqs: the same seq under two event ids is one received slot', () => {
    expect(seqGap([[1, 2, 2, 3]])).toEqual({ num: 0, den: 3, den_type: 'seq_slot', low_sample: true, rate: 0 });
  });
  it('no instances → 0/0, rate null', () => {
    expect(seqGap([]).rate).toBeNull();
  });
  it('QCORE-01: very large per-page seq lists do not overflow the call stack', () => {
    expect(seqGap([Array.from({ length: 200_000 }, (_, i) => i + 1)])).toMatchObject({ num: 0, den: 200_000 });
    expect(seqGap([Array.from({ length: 200_000 }, (_, i) => (i % 3) + 1)])).toMatchObject({ num: 0, den: 3 });
  });
});

describe('engagementCoverage (MET-10)', () => {
  it('FX-06: one of two instances has a snapshot → 1/2', () => {
    expect(engagementCoverage([null, snap(id(304), 4, 0, 9_000)])).toEqual({ num: 1, den: 2, den_type: 'page_instance', low_sample: true, rate: 0.5 });
  });
  it('FX-06 /six alone → 0/1 rate 0 (not null)', () => {
    expect(engagementCoverage([null]).rate).toBe(0);
  });
});

describe('scrollSampling (metrics_version 2, constants scroll_sampling.by_sdk_version)', () => {
  it('registered builds map by exact string', () => {
    expect(scrollSampling('0.1.0')).toBe(1);
    expect(scrollSampling('0.2.0')).toBe(2);
  });
  it.each(['0.0.0-dev', '0.2.0-rc1', '0.2', '0.2.00', ' 0.2.0', '0.2.0 ', '9.9.9', '', 'constructor', '__proto__', 'toString', 'hasOwnProperty'])(
    '%j is unknown (no range, prefix or inherited-property match)',
    (v) => {
      expect(scrollSampling(v)).toBeNull();
    },
  );
});
