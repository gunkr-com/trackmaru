// U-CLOCK (A-11, FX-07(j)). occurred_at = ts + (received − sent), window [received − 24h, received + 60s].
// FX-07(j) expects `clock_adjusted` when ts is far in the past even though sent_at is equally old, so the flag
// is raised when either the raw ts or the corrected value is outside the window (documented in 02_backend_report).
import { describe, expect, it } from 'vitest';
import { occurredAt } from './clock.ts';

const R = Date.parse('2026-11-20T18:00:00Z');
const H = 3_600_000;

describe('occurredAt', () => {
  it('corrects a small client skew without flagging', () => {
    expect(occurredAt(R - 10 * 60_000 + 5_000, R + 5_000, R)).toEqual({ at: R - 10 * 60_000, adjusted: false });
  });
  it('FX-07(j): ts and sent_at both 2020 → received_at, clock_adjusted', () => {
    const t = Date.parse('2020-01-01T00:00:00Z');
    expect(occurredAt(t, t, R)).toEqual({ at: R, adjusted: true });
  });
  it('corrected value outside the window falls back to received_at', () => {
    expect(occurredAt(R - 30 * H, R, R)).toEqual({ at: R, adjusted: true });
    expect(occurredAt(R + 61_000, R, R)).toEqual({ at: R, adjusted: true });
  });
  it('flag union (t1tw approved): raw ts R−48h−10m, sent_at R−48h → corrected R−10m kept, clock_adjusted true', () => {
    expect(occurredAt(R - 48 * H - 10 * 60_000, R - 48 * H, R)).toEqual({ at: R - 10 * 60_000, adjusted: true });
  });
  it('window bounds are inclusive', () => {
    expect(occurredAt(R - 24 * H, R, R)).toEqual({ at: R - 24 * H, adjusted: false });
    expect(occurredAt(R + 60_000, R, R)).toEqual({ at: R + 60_000, adjusted: false });
  });
});
