// Section exposure (plan-v2 §5.3, A-04, metrics.md MET-14/15). Pure: the DOM layer (sections.ts) passes the
// monotonic clock, page visibility / hasFocus() (re-read at each transition), user input and, per section,
// whether the A-04 geometry is met. vis_ms, act_ms and runs count only while met ∧ visible ∧ focused; act_ms also
// needs now ≤ last_input + IDLE. seen = that condition held at least once. Inventory sections that were never met
// are reported too (seen=false) because they are the MET-14 denominator. Same clock rules as engagement.ts.
import { EXPOSE_RATIO, MAX_DURATION_MS, MAX_SECTIONS } from './constants.ts';

export interface SectionSnapshot {
  id: string;
  seen: boolean;
  vis_ms: number;
  act_ms: number;
  max_run_ms: number;
  first_ms: number | null;
}
export interface SectionTime {
  add(id: string): void;
  set(t: number, id: string, met: boolean): void;
  page(t: number, visible: boolean, focused: boolean): void;
  input(t: number): void;
  close(t: number): void;
  read(t: number): SectionSnapshot[];
}
interface Sec {
  id: string;
  met: boolean;
  seen: boolean;
  vis: number;
  act: number;
  run: number;
  max: number;
  first: number | null;
}

/** A-04: vertical visible height ≥ EXPOSE_RATIO of the section or of the viewport (inclusive); width ignored. */
export function meets(top: number, bottom: number, viewport: number): boolean {
  const h = Math.min(bottom, viewport) - Math.max(top, 0);
  return h > 0 && (h >= EXPOSE_RATIO * (bottom - top) || h >= EXPOSE_RATIO * viewport);
}

export function createSectionTime(idleMs: number, t0: number, visible: boolean, focused: boolean): SectionTime {
  const list: Sec[] = [];
  // D1: exactly the records of `list` whose met is true (geometry only; hidden or unfocused ones stay members).
  const on = new Set<Sec>();
  let last = t0;
  let lastInput = t0;
  let vis = visible;
  let foc = focused;
  let done = false;

  // Increments over (last, t] for met sections: [elapsed, active part]; none for t ≤ last or NaN.
  const span = (t: number): [number, number] =>
    done || !(t > last) || !(vis && foc) ? [0, 0] : [t - last, Math.max(0, Math.min(t, lastInput + idleMs) - last)];
  // A0: a zero span adds nothing, so the per-section loop is skipped; `last` moves exactly as before.
  // D1: the loop walks the met records only; each record gets the same additions in the same order as before.
  const advance = (t: number) => {
    const [d, a] = span(t);
    if (d || a)
      for (const s of on) {
        s.vis += d;
        s.act += a;
        s.run += d;
      }
    if (t > last) last = t;
  };
  // After a state change at `last`: start seen, or break runs that no longer meet the condition.
  const gate = () => {
    for (const s of list)
      if (s.met && vis && foc) {
        if (!s.seen) {
          s.seen = true;
          s.first = last - t0;
        }
      } else {
        s.max = Math.max(s.max, s.run);
        s.run = 0;
      }
  };
  const out = (n: number) => Math.min(MAX_DURATION_MS, Math.round(n));
  const step = (t: number, change: () => void) => {
    if (done) return;
    advance(t);
    change();
    gate();
  };

  return {
    add(id) {
      if (!done && list.length < MAX_SECTIONS && !list.some((s) => s.id === id))
        list.push({ id, met: false, seen: false, vis: 0, act: 0, run: 0, max: 0, first: null });
    },
    set: (t, id, met) =>
      step(t, () => {
        const s = list.find((x) => x.id === id);
        if (s) {
          s.met = met;
          if (met) on.add(s);
          else on.delete(s);
        }
      }),
    // A0: unchanged visibility / focus still settles the clocks at t (same point as before); only gate() is
    // skipped, since met, vis and foc are what they were at the last gate and it would change nothing.
    page(t, v, f) {
      if (v !== vis || f !== foc)
        step(t, () => {
          vis = v;
          foc = f;
        });
      else if (!done) advance(t);
    },
    input(t) {
      if (done) return;
      advance(t);
      if (t > lastInput) lastInput = t;
    },
    close: (t) =>
      step(t, () => {
        done = true;
      }),
    read(t) {
      const [d, a] = span(t);
      return list.map((s) => {
        const run = s.run + (s.met ? d : 0);
        return {
          id: s.id,
          seen: s.seen,
          vis_ms: out(s.vis + (s.met ? d : 0)),
          act_ms: out(s.act + (s.met ? a : 0)),
          max_run_ms: out(Math.max(s.max, run)),
          first_ms: s.first === null ? null : out(s.first),
        };
      });
    },
  };
}
