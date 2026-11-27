// Active/visible time state machine (plan-v2 §5.3, FX-03, ADR-010 M2-01 inputs from V-04b / V-05).
// Pure: the caller passes a monotonic clock value (the performance clock) and the current visibility / hasFocus().
import { describe, expect, it } from 'vitest';
import { CONSTANTS } from '@trackmaru/contracts/constants';
import { createEngagement, scrollPct } from './engagement.ts';

const IDLE = CONSTANTS.metrics.IDLE_MS;
const S = 1000;
const at = (t0: number, visible = true, focused = true) => createEngagement(IDLE, t0, visible, focused);

describe('active = visible ∧ hasFocus ∧ now ≤ last_input + IDLE; visible = visibilityState visible', () => {
  it('plan-v2 §5.3 example: inputs at 0 and 20s, visible+focused until 100s → active 50s, visible 100s', () => {
    const e = at(0);
    e.input(20 * S);
    expect(e.read(100 * S)).toEqual({ active_ms: 50 * S, visible_ms: 100 * S });
  });

  it('FX-03 tab X: inputs 0·20s, focus leaves at 40s (still visible), hidden at 60s → 40s / 60s', () => {
    const e = at(0);
    e.input(20 * S);
    e.update(40 * S, true, false);
    e.update(60 * S, false, false);
    expect(e.read(60 * S)).toEqual({ active_ms: 40 * S, visible_ms: 60 * S });
    expect(e.read(100 * S)).toEqual({ active_ms: 40 * S, visible_ms: 60 * S });
  });

  it('FX-03 tab Y: pageview 40s focused, inputs 40·45s, hidden 100s → 35s / 60s', () => {
    const e = at(40 * S);
    e.input(45 * S);
    e.update(100 * S, false, false);
    expect(e.read(100 * S)).toEqual({ active_ms: 35 * S, visible_ms: 60 * S });
  });

  it('FX-03 idle tab Z: only the page-start activity, 100s visible+focused → 30s / 100s', () => {
    expect(at(0).read(100 * S)).toEqual({ active_ms: 30 * S, visible_ms: 100 * S });
  });

  it('idle boundary is inclusive: an input exactly at last_input + IDLE keeps the run continuous', () => {
    const e = at(0);
    e.input(IDLE);
    expect(e.read(IDLE + 10 * S)).toEqual({ active_ms: IDLE + 10 * S, visible_ms: IDLE + 10 * S });
  });

  it('input while unfocused counts for idle, but time before focus returns is not active', () => {
    const e = at(0, true, false);
    e.input(5 * S);
    e.update(10 * S, true, true);
    expect(e.read(50 * S)).toEqual({ active_ms: 5 * S + IDLE - 10 * S, visible_ms: 50 * S });
  });

  it('hidden time is neither visible nor active; returning visible resumes until idle', () => {
    const e = at(0);
    e.update(10 * S, false, false);
    e.update(70 * S, true, true);
    e.input(70 * S);
    expect(e.read(80 * S)).toEqual({ active_ms: 20 * S, visible_ms: 20 * S });
  });

  it('result does not depend on when transitions are observed (late idle timer / repeated reads)', () => {
    const a = at(0);
    a.input(20 * S);
    const b = at(0);
    b.input(20 * S);
    b.update(50 * S, true, true); // idle timer fired on time
    b.update(53 * S, true, true); // a delayed duplicate timer (V-04b: queued timeouts run late)
    expect(b.read(100 * S)).toEqual(a.read(100 * S));
    expect(a.read(100 * S)).toEqual(a.read(100 * S));
  });

  it('V-05: a window blur while hasFocus() is still true (focus moved into an iframe) stays active', () => {
    const e = at(0);
    e.update(10 * S, true, true); // blur event, re-read hasFocus() === true
    expect(e.read(25 * S).active_ms).toBe(25 * S);
  });

  it('a clock value earlier than the last transition never decreases totals', () => {
    const e = at(10 * S);
    e.update(20 * S, true, true);
    e.update(15 * S, true, true);
    e.input(12 * S);
    expect(e.read(18 * S)).toEqual({ active_ms: 10 * S, visible_ms: 10 * S });
    expect(e.read(30 * S)).toEqual({ active_ms: 20 * S, visible_ms: 20 * S });
  });
});

describe('close() at pagehide (ADR-010: close the running interval; bfcache restore = new instance)', () => {
  it('freezes totals: later reads, updates and inputs add nothing, even after a long bfcache stay', () => {
    const e = at(0);
    e.input(5 * S);
    e.close(10 * S);
    e.update(5_000 * S, true, true);
    e.input(5_000 * S);
    expect(e.read(5_010 * S)).toEqual({ active_ms: 10 * S, visible_ms: 10 * S });
    expect(e.closed()).toBe(true);
  });

  it('the instance created at pageshow(persisted) starts from the restore time (bfcache stay not counted)', () => {
    const restored = at(5_000 * S);
    expect(restored.read(5_004 * S)).toEqual({ active_ms: 4 * S, visible_ms: 4 * S });
  });
});

describe('snapshot values fit common#/$defs/DurationMs', () => {
  it('integers from fractional monotonic clock values', () => {
    const e = at(0.4);
    const r = e.read(1000.9);
    expect(Number.isInteger(r.active_ms) && Number.isInteger(r.visible_ms)).toBe(true);
    expect(r).toEqual({ active_ms: 1001, visible_ms: 1001 });
  });

  it('capped at 86,400,000 ms', () => {
    const e = at(0);
    e.input(0);
    const r = e.read(90_000_000);
    expect(r.visible_ms).toBe(86_400_000);
    expect(r.active_ms).toBe(IDLE);
  });
});

describe('scrollPct = floor(100 × min(1, (scrollY + innerHeight) / scrollHeight))', () => {
  it.each([
    [0, 800, 2000, 40],
    [1200, 800, 2000, 100],
    [0, 799, 2000, 39],
    [0, 800, 500, 100], // shorter than the viewport → 100 at load
    [0, 800, 0, 100],
    [-50, 800, 2000, 40], // overscroll bounce: negative scrollY is clamped to 0 (top 800px still shown)
    [Number.NaN, 800, 2000, 40],
  ])('scrollY %d, innerHeight %d, scrollHeight %d → %d', (y, h, H, pct) => {
    expect(scrollPct(y, h, H)).toBe(pct);
  });
});

describe('robustness: snapshots always fit the schema (privacy r1 O-E1 / O-E2)', () => {
  it('O-E1: a NaN clock value is ignored instead of poisoning the totals', () => {
    const e = at(0);
    e.update(Number.NaN, true, true);
    e.input(Number.NaN);
    expect(e.read(Number.NaN)).toEqual({ active_ms: 0, visible_ms: 0 });
    expect(e.read(10 * S)).toEqual({ active_ms: 10 * S, visible_ms: 10 * S });
    expect(at(Number.NaN).read(10 * S)).toEqual({ active_ms: 0, visible_ms: 0 });
  });

  it.each([
    [Number.POSITIVE_INFINITY, 800, 2000, 40], // non-finite scrollY counts as 0
    [0, Number.NaN, 2000, 0],
    [0, -100, 2000, 0],
    [0, -100, 50, 0],
  ])('O-E2: scrollY %d, innerHeight %d, scrollHeight %d → %d (always 0..100)', (y, h, H, pct) => {
    expect(scrollPct(y, h, H)).toBe(pct);
  });
});
