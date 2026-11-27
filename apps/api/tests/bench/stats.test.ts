// M3-07 bench helpers (run by hand: `npx vitest run tests/bench/stats.test.ts --dir tests/bench`; not in the gates).
import { describe, expect, it } from 'vitest';
import { percentile, summarize } from './stats.ts';

describe('bench stats', () => {
  it('nearest-rank percentiles on sorted copies', () => {
    const xs = Array.from({ length: 100 }, (_, i) => 100 - i); // 100..1
    expect(percentile(xs, 50)).toBe(50);
    expect(percentile(xs, 95)).toBe(95);
    expect(percentile(xs, 99)).toBe(99);
    expect(percentile(xs, 100)).toBe(100);
    expect(percentile([7], 95)).toBe(7);
    expect(xs[0]).toBe(100); // input untouched
  });
  it('summarize: count, min, p50, p95, p99, max, mean (ms, 2 decimals)', () => {
    expect(summarize([1, 2, 3, 4])).toEqual({ n: 4, min: 1, p50: 2, p95: 4, p99: 4, max: 4, mean: 2.5 });
    expect(summarize([])).toEqual({ n: 0, min: null, p50: null, p95: null, p99: null, max: null, mean: null });
  });
});
