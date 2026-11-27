// Active / visible time for one page instance (plan-v2 §5.3, ADR-010). Pure: the caller passes a monotonic
// clock (the performance clock) and, at every transition, visibilityState === 'visible' and document.hasFocus()
// re-read at that moment (a window blur is not by itself a transition to inactive: V-05).
// active = visible ∧ focused ∧ now ≤ last_input + IDLE. The idle cut-off is computed from last_input, so the
// result does not depend on when (or how late) an idle timer fires (V-04b: queued timeouts run late after a
// bfcache restore). close() at pagehide freezes the totals; a bfcache restore creates a new instance.
import { MAX_DURATION_MS } from './constants.ts';

export interface EngagementTimes {
  active_ms: number;
  visible_ms: number;
}
export interface Engagement {
  /** User activity (also counted at instance start). */
  input(t: number): void;
  /** Visibility / focus transition, or any other observation point. */
  update(t: number, visible: boolean, focused: boolean): void;
  /** pagehide: close the running interval; later calls add nothing. */
  close(t: number): void;
  closed(): boolean;
  read(t: number): EngagementTimes;
}

export function createEngagement(idleMs: number, t0: number, visible: boolean, focused: boolean): Engagement {
  let last = t0;
  let lastInput = t0;
  let vis = visible;
  let foc = focused;
  let act = 0;
  let shown = 0;
  let done = false;

  // Increments over (last, t]; nothing for t ≤ last or a NaN clock value (privacy r1 O-E1).
  const span = (t: number): [number, number] =>
    done || !(t > last) ? [0, 0] : [vis && foc ? Math.max(0, Math.min(t, lastInput + idleMs) - last) : 0, vis ? t - last : 0];
  const advance = (t: number) => {
    const [a, v] = span(t);
    act += a;
    shown += v;
    if (t > last) last = t;
  };
  const out = (n: number) => Math.min(MAX_DURATION_MS, Math.round(n));

  return {
    input(t) {
      if (done) return;
      advance(t);
      if (t > lastInput) lastInput = t;
    },
    update(t, v, f) {
      if (done) return;
      advance(t);
      vis = v;
      foc = f;
    },
    close(t) {
      if (done) return;
      advance(t);
      done = true;
    },
    closed: () => done,
    read(t) {
      const [a, v] = span(t);
      return { active_ms: out(act + a), visible_ms: out(shown + v) };
    },
  };
}

/** floor(100 × min(1, (scrollY + innerHeight) / scrollHeight)), always 0..100 (privacy r1 O-E2): negative or
 * non-finite scrollY counts as 0, and a NaN or negative result is 0. */
export function scrollPct(scrollY: number, innerHeight: number, scrollHeight: number): number {
  const y = scrollY > 0 && scrollY < Infinity ? scrollY : 0;
  const p = scrollHeight > 0 ? Math.floor(100 * Math.min(1, (y + innerHeight) / scrollHeight)) : 100;
  return p > 0 ? p : 0;
}
