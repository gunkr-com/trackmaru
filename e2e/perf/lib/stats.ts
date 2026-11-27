// M2-10 statistics (ADR-016). Pure functions; null means "no value", never 0.

/** Median; even count → mean of the two middle values. */
export function median(xs: readonly number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Nearest-rank percentile: sorted[ceil(p·n) − 1], p in (0, 1]. */
export function nearestRank(xs: readonly number[], p: number): number | null {
  if (!(p > 0 && p <= 1)) throw new Error(`percentile out of range: ${p}`);
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.ceil(p * s.length) - 1]!;
}

/** Successive differences (e.g. frame intervals from rAF timestamps). */
export function diffs(ts: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < ts.length; i++) out.push(ts[i]! - ts[i - 1]!);
  return out;
}

/** d[i] − a[i] for paired bundles (same bundle, same engine). */
export function pairedDiffs(d: readonly number[], a: readonly number[]): number[] {
  if (d.length !== a.length) throw new Error(`unpaired: ${d.length} vs ${a.length}`);
  return d.map((x, i) => x - a[i]!);
}

/** Smallest strictly positive step between consecutive clock readings; null when the clock never moved. */
export function minPositiveStep(readings: readonly number[]): number | null {
  let min = Infinity;
  for (let i = 1; i < readings.length; i++) {
    const d = readings[i]! - readings[i - 1]!;
    if (d > 0 && d < min) min = d;
  }
  return min === Infinity ? null : min;
}
