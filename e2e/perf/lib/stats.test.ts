import { describe, expect, it } from 'vitest';
import { diffs, median, minPositiveStep, nearestRank, pairedDiffs } from './stats.ts';

describe('median', () => {
  it('odd count → middle value, unsorted input', () => {
    expect(median([5, 1, 3])).toBe(3);
  });
  it('even count → mean of the two middle values (no rounding: perf ms are floats)', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
  it('empty → null (never 0)', () => {
    expect(median([])).toBeNull();
  });
  it('does not mutate the input', () => {
    const xs = [3, 1, 2];
    median(xs);
    expect(xs).toEqual([3, 1, 2]);
  });
});

describe('nearestRank (p95 = sorted[ceil(0.95 n) − 1])', () => {
  it('20 values → 19th smallest', () => {
    const xs = Array.from({ length: 20 }, (_, i) => 20 - i); // 20..1
    expect(nearestRank(xs, 0.95)).toBe(19);
  });
  it('1 value → that value; empty → null', () => {
    expect(nearestRank([7], 0.95)).toBe(7);
    expect(nearestRank([], 0.95)).toBeNull();
  });
  it('p = 1 → max, p = 0.5 on 4 values → 2nd smallest', () => {
    expect(nearestRank([1, 9, 4, 2], 1)).toBe(9);
    expect(nearestRank([1, 9, 4, 2], 0.5)).toBe(2);
  });
  it('rejects p outside (0, 1]', () => {
    expect(() => nearestRank([1], 0)).toThrow();
    expect(() => nearestRank([1], 1.5)).toThrow();
  });
});

describe('diffs / pairedDiffs', () => {
  it('diffs = successive differences (frame intervals from rAF timestamps)', () => {
    expect(diffs([0, 16.7, 33.4, 50]).map((x) => Math.round(x * 10) / 10)).toEqual([16.7, 16.7, 16.6]);
    expect(diffs([5])).toEqual([]);
  });
  it('pairedDiffs = d[i] − a[i], same length required', () => {
    expect(pairedDiffs([17, 18, 16.5], [16.7, 16.7, 16.7]).map((x) => Math.round(x * 10) / 10)).toEqual([0.3, 1.3, -0.2]);
    expect(() => pairedDiffs([1, 2], [1])).toThrow();
  });
});

describe('minPositiveStep (timer resolution)', () => {
  it('smallest strictly positive step between consecutive readings', () => {
    expect(minPositiveStep([0, 0, 0.1, 0.1, 0.105, 0.2])).toBeCloseTo(0.005, 10);
  });
  it('no positive step → null (resolution unknown, not 0)', () => {
    expect(minPositiveStep([1, 1, 1])).toBeNull();
  });
});
