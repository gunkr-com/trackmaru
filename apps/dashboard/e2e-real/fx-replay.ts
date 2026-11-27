// FX-01 replay for the real-API M2 round trip (see fx-replay.test.ts). The frozen fixture is only read; event ts are
// shifted by one offset (relative times kept) and batches are sent with the real send time as sent_at, because the
// real server corrects event time by (received_at − sent_at) within [received − 24h, received + 60s].

export type FxEvent = Record<string, unknown> & { ts: number };
export type FxBatch = {
  delivery: { sent_at: number; received_at: number; agent: string; key: string; origin?: string | null; peer?: string };
  events: FxEvent[];
  expect_status?: number;
};

/** Latest event lands this long before `now` (well inside the +60 s / −24 h window, and in the past). */
const LEAD_MS = 120_000;

export function shiftFixture(batches: readonly FxBatch[], now: number): FxBatch[] {
  const latest = Math.max(...batches.flatMap((b) => b.events.map((e) => e.ts)));
  const offset = now - LEAD_MS - latest;
  return batches.map((b) => ({ ...b, delivery: { ...b.delivery }, events: b.events.map((e) => ({ ...e, ts: e.ts + offset })) }));
}

/** Envelope stamp of a replayed batch: contract major (`v`) and SDK build (`sdk`). */
export type Stamp = { v: number; sdk: string };
// The fixture has no envelope. Replays are stamped as the current SDK (v 2, 0.2.0): a CHOSEN SYNTHETIC cohort, so
// the hand-written FX values land in the reported scroll sampling 2. They were not produced by the new sampler.
export const SYNTHETIC_STAMP: Stamp = { v: 2, sdk: '0.2.0' };

export function collectBody(b: FxBatch, key: string, sentAt: number, stamp: Stamp = SYNTHETIC_STAMP): string {
  return JSON.stringify({ k: key, v: stamp.v, sdk: stamp.sdk, sent_at: sentAt, events: b.events });
}

/**
 * Upper bound of the per-batch clock correction drift. Each batch is corrected by d_i = received_i − sent_at_i, and
 * with one host clock 0 ≤ d_i ≤ the measured round trip of that batch; +1 ms covers whole-ms truncation. A duration
 * whose events come from different batches can therefore differ from the fixture by at most this much.
 */
export function clockSkewBoundMs(roundTripsMs: readonly number[]): number {
  if (roundTripsMs.length === 0) throw new Error('no measured batch: no skew bound');
  return Math.max(...roundTripsMs) + 1;
}

export function withinSkew(actual: number, expected: number, boundMs: number): boolean {
  return Math.abs(actual - expected) <= boundMs;
}

const localDate =(timeZone: string, ms: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

/** Yesterday..today in the site time zone: the replay (≈ 5 h ending 2 min ago) always falls inside it. */
export function queryRange(timeZone: string, now: number): { from: string; to: string } {
  const to = localDate(timeZone, now);
  const d = new Date(`${to}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return { from: d.toISOString().slice(0, 10), to };
}
