// FX-01 replay helpers for the real-API M2 round trip. The real server uses its real clock and corrects event times
// by (received_at − sent_at) (ADR clock rule, window [received − 24h, received + 60s]). So the fixture is replayed
// with the event ts shifted in parallel into the last hours (relative times kept exactly), and each batch is sent
// with sent_at = the real send time. Nothing else in the frozen fixture changes.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { clockSkewBoundMs, collectBody, queryRange, shiftFixture, SYNTHETIC_STAMP, withinSkew, type FxBatch } from './fx-replay.ts';

const require = createRequire(import.meta.url);
const fx01 = JSON.parse(readFileSync(require.resolve('@trackmaru/contracts/fixtures/FX-01.json'), 'utf8')) as { batches: FxBatch[] };
const allTs = (bs: FxBatch[]) => bs.flatMap((b) => b.events.map((e) => e.ts as number));

describe('shiftFixture', () => {
  const now = Date.parse('2026-12-03T17:45:00Z');

  it('moves every event ts by one offset so the latest lands 2 minutes before now; relative times are kept', () => {
    const shifted = shiftFixture(fx01.batches, now);
    const before = allTs(fx01.batches);
    const after = allTs(shifted);
    expect(Math.max(...after)).toBe(now - 120_000);
    const offset = after[0]! - before[0]!;
    after.forEach((t, i) => expect(t - before[i]!).toBe(offset));
  });

  it('all shifted ts are inside the server clock window [now − 24h, now + 60s]', () => {
    for (const t of allTs(shiftFixture(fx01.batches, now))) {
      expect(t).toBeGreaterThanOrEqual(now - 24 * 3_600_000);
      expect(t).toBeLessThanOrEqual(now + 60_000);
    }
  });

  it('keeps batch order, delivery (agent, origin, key) and every other event field; the input is not mutated', () => {
    const copy = JSON.stringify(fx01.batches);
    const shifted = shiftFixture(fx01.batches, now);
    expect(JSON.stringify(fx01.batches)).toBe(copy);
    expect(shifted).toHaveLength(fx01.batches.length);
    shifted.forEach((b, i) => {
      const o = fx01.batches[i]!;
      expect(b.delivery.agent).toBe(o.delivery.agent);
      expect(b.delivery.origin).toBe(o.delivery.origin);
      expect(b.delivery.key).toBe(o.delivery.key);
      b.events.forEach((e, j) => expect({ ...e, ts: 0 }).toEqual({ ...o.events[j], ts: 0 }));
    });
  });
});

describe('collectBody', () => {
  it('is the collect envelope with the real key, the given sent_at and the batch events', () => {
    const b = shiftFixture(fx01.batches, Date.parse('2026-12-03T17:45:00Z'))[0]!;
    const body = JSON.parse(collectBody(b, 'pk_ABCDEFGHIJKLMNOPQRSTUVWX', 1_800_000_000_000)) as Record<string, unknown>;
    expect(body).toEqual({ k: 'pk_ABCDEFGHIJKLMNOPQRSTUVWX', v: 2, sdk: '0.2.0', sent_at: 1_800_000_000_000, events: b.events });
  });
  it('the default stamp is the chosen synthetic cohort (v 2, 0.2.0); an old client is stamped explicitly', () => {
    expect(SYNTHETIC_STAMP).toEqual({ v: 2, sdk: '0.2.0' });
    const b = shiftFixture(fx01.batches, Date.parse('2026-12-03T17:45:00Z'))[0]!;
    const old = JSON.parse(collectBody(b, 'pk_ABCDEFGHIJKLMNOPQRSTUVWX', 1, { v: 1, sdk: '0.1.0' })) as Record<string, unknown>;
    expect([old.v, old.sdk]).toEqual([1, '0.1.0']);
  });
});

describe('clockSkewBoundMs', () => {
  // Each batch is corrected by d_i = received_i − sent_at_i with 0 ≤ d_i ≤ its measured round trip (same host clock),
  // plus 1 ms for whole-ms truncation. A duration that spans two batches can move by at most the largest d_i.
  it('is the largest measured round trip plus 1 ms', () => {
    expect(clockSkewBoundMs([3, 0, 7, 2])).toBe(8);
    expect(clockSkewBoundMs([0])).toBe(1);
  });

  it('refuses a replay with no measured batch (no bound can be claimed)', () => {
    expect(() => clockSkewBoundMs([])).toThrow();
  });

  it('withinSkew accepts |actual − expected| ≤ bound only', () => {
    expect(withinSkew(29_999, 30_000, 1)).toBe(true);
    expect(withinSkew(30_008, 30_000, 8)).toBe(true);
    expect(withinSkew(30_009, 30_000, 8)).toBe(false);
    expect(withinSkew(29_991, 30_000, 8)).toBe(false);
  });
});

describe('queryRange', () => {
  it('is yesterday..today in the site time zone, so a 5-hour replay never falls outside it (even across midnight)', () => {
    // 2026-12-03T06:30Z = 2026-12-02 22:30 in Los Angeles
    expect(queryRange('America/Los_Angeles', Date.parse('2026-12-03T06:30:00Z'))).toEqual({ from: '2026-12-01', to: '2026-12-02' });
    // 2026-12-03T09:10Z = 01:10 in Los Angeles: the replay window (20:08–01:08 local) spans two local days
    expect(queryRange('America/Los_Angeles', Date.parse('2026-12-03T09:10:00Z'))).toEqual({ from: '2026-12-02', to: '2026-12-03' });
    expect(queryRange('UTC', Date.parse('2026-01-01T00:30:00Z'))).toEqual({ from: '2025-12-31', to: '2026-01-01' });
  });
});
