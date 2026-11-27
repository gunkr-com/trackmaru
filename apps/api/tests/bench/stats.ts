// Nearest-rank percentiles for the M3-07 measurement record (numbers recorded, never promised).
export function percentile(xs: readonly number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)]!;
}
const r2 = (x: number) => Math.round(x * 100) / 100;
export function summarize(xs: readonly number[]) {
  if (!xs.length) return { n: 0, min: null, p50: null, p95: null, p99: null, max: null, mean: null };
  return {
    n: xs.length, min: r2(Math.min(...xs)), p50: r2(percentile(xs, 50)), p95: r2(percentile(xs, 95)), p99: r2(percentile(xs, 99)),
    max: r2(Math.max(...xs)), mean: r2(xs.reduce((a, b) => a + b, 0) / xs.length),
  };
}
