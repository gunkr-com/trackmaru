// Section exposure geometry (A-04, metrics.md EXPOSE_RATIO) and per-section time (plan-v2 §5.3, FX-09, FX-14,
// RV1-B03). Pure: the DOM layer passes the monotonic clock, page visibility / hasFocus(), input and per-section
// "geometry met" changes. vis/act/run count only while met ∧ visible ∧ focused (act also needs the input window).
import { describe, expect, it } from 'vitest';
import { CONSTANTS } from '@trackmaru/contracts/constants';
import { MAX_DURATION_MS, MAX_SECTIONS } from './constants.ts';
import { createSectionTime, meets, type SectionSnapshot, type SectionTime } from './section-time.ts';

const IDLE = CONSTANTS.metrics.IDLE_MS;
const S = 1000;
const VH = 800;
/** A section of `height` px whose top is at `top` (viewport coordinates). */
const geo = (top: number, height: number, vh = VH) => meets(top, top + height, vh);

describe('meets(): visible height ≥ 50% of the section OR ≥ 50% of the viewport, inclusive; horizontal ignored', () => {
  it.each([
    // RV1-B03 table (viewport 800)
    ['3500 px, 800 visible', 0, 3500, true],
    ['3500 px, 380 visible (47.5% vh)', 800 - 380, 3500, false],
    ['3500 px, 400 visible (50% vh, boundary)', 800 - 400, 3500, true],
    ['1200 px, 400 visible (ratio .333, 50% vh)', 800 - 400, 1200, true],
    ['1200 px, 390 visible', 800 - 390, 1200, false],
    // FX-09
    ['tall 2000 px, 700 visible (87.5% vh)', 100, 2000, true],
    ['fast 300 px fully visible', 200, 300, true],
    // FX-14
    ['huge 10000 px, 200 visible (25% vh)', 600, 10_000, false],
    ['huge 10000 px, 600 visible (75% vh)', 200, 10_000, true],
    ['400 px fully visible (ratio 1)', 200, 400, true],
    ['200 px, half above the top (ratio .5, boundary)', -100, 200, true],
    ['200 px, 99 visible below', 800 - 99, 200, false],
    ['below the viewport', 900, 300, false],
    ['zero height', 100, 0, false],
  ])('%s', (_n, top, height, want) => {
    expect(geo(top, height)).toBe(want);
  });

  it('FX-14: with a 1600 px viewport 600 visible px of a 10000 px section is 37.5% → not met', () => {
    expect(geo(1000, 10_000, 1600)).toBe(false);
  });
});

describe('createSectionTime()', () => {
  const tracker = (t0 = 0) => createSectionTime(IDLE, t0, true, true);

  it('inventory: a discovered but never-met section reports seen=false, zeros, first_ms=null', () => {
    const s = tracker();
    s.add('pricing');
    expect(s.read(5 * S)).toEqual([{ id: 'pricing', seen: false, vis_ms: 0, act_ms: 0, max_run_ms: 0, first_ms: null }]);
  });

  it('FX-14: met 2000–6000 ms, a size change at 5000 does not break the run → run 4000, vis 4000, first 2000', () => {
    const s = tracker();
    s.add('huge');
    s.set(1000, 'huge', false); // overlapping, not met
    s.set(2000, 'huge', true);
    s.set(5000, 'huge', true); // height 10000 → 400, still met
    s.set(6000, 'huge', false);
    expect(s.read(8000)).toEqual([{ id: 'huge', seen: true, vis_ms: 4000, act_ms: 4000, max_run_ms: 4000, first_ms: 2000 }]);
  });

  it('FX-09: tall met 1500 ms, fast met 400 ms → both seen; runs 1500 / 400 (exposed is decided at query time)', () => {
    const s = tracker();
    s.add('tall');
    s.add('fast');
    s.set(0, 'tall', true);
    s.set(1500, 'tall', false);
    s.set(1500, 'fast', true);
    s.set(1900, 'fast', false);
    expect(s.read(3000).map((x) => [x.id, x.seen, x.max_run_ms, x.first_ms])).toEqual([
      ['tall', true, 1500, 0],
      ['fast', true, 400, 1500],
    ]);
  });

  it('re-entry in the same instance: max_run is the longest run, vis/act add up, first_ms stays', () => {
    const s = tracker();
    s.add('a');
    s.set(1000, 'a', true);
    s.set(1300, 'a', false);
    s.set(2000, 'a', true);
    s.set(4000, 'a', false);
    s.set(5000, 'a', true);
    expect(s.read(5500)).toEqual([{ id: 'a', seen: true, vis_ms: 2800, act_ms: 2800, max_run_ms: 2000, first_ms: 1000 }]);
  });

  it('an open run counts up to the read time', () => {
    const s = tracker();
    s.add('a');
    s.set(1000, 'a', true);
    expect(s.read(3500)[0]).toMatchObject({ vis_ms: 2500, max_run_ms: 2500 });
  });

  it('met while unfocused or hidden: not seen, nothing counted, the run breaks', () => {
    const s = createSectionTime(IDLE, 0, true, false);
    s.add('a');
    s.set(0, 'a', true);
    expect(s.read(2000)[0]).toMatchObject({ seen: false, vis_ms: 0, max_run_ms: 0, first_ms: null });
    s.page(2000, true, true); // focus returns
    s.page(3000, false, false); // hidden
    s.page(9000, true, true);
    expect(s.read(10_000)[0]).toEqual({ id: 'a', seen: true, vis_ms: 2000, act_ms: 2000, max_run_ms: 1000, first_ms: 2000 });
  });

  it('act_ms needs the input window (now ≤ last_input + IDLE); vis_ms does not', () => {
    const s = tracker();
    s.add('a');
    s.set(0, 'a', true);
    s.input(10 * S);
    expect(s.read(100 * S)[0]).toMatchObject({ vis_ms: 100 * S, act_ms: 10 * S + IDLE, max_run_ms: 100 * S });
  });

  it('first_ms is measured from the page instance start', () => {
    const s = tracker(50 * S);
    s.add('a');
    s.set(53 * S, 'a', true);
    expect(s.read(54 * S)[0]!.first_ms).toBe(3 * S);
  });

  it('at most 50 sections (schema maxItems); duplicates are one section; unknown ids in set() are ignored', () => {
    const s = tracker();
    for (let i = 0; i < 60; i++) s.add(`s${i}`);
    s.add('s0');
    s.set(0, 'nope', true);
    const r = s.read(1000);
    expect(r).toHaveLength(CONSTANTS.event.max_sections);
    expect(r.map((x) => x.id)).toEqual(Array.from({ length: 50 }, (_, i) => `s${i}`));
  });

  it('close() freezes everything (pagehide)', () => {
    const s = tracker();
    s.add('a');
    s.set(0, 'a', true);
    s.close(1000);
    s.set(2000, 'a', true);
    s.page(2000, true, true);
    expect(s.read(9000)[0]).toMatchObject({ vis_ms: 1000, max_run_ms: 1000 });
  });

  it('NaN or earlier clock values never decrease totals (same rule as engagement)', () => {
    const s = tracker(10 * S);
    s.add('a');
    s.set(10 * S, 'a', true);
    s.set(Number.NaN, 'a', true);
    s.page(5 * S, true, true);
    expect(s.read(12 * S)[0]).toMatchObject({ vis_ms: 2 * S, max_run_ms: 2 * S });
  });
});

// The oracle below preserves the original createSectionTime behavior. The
// production module must give the same read() after every operation, for the call orders instance.ts really uses:
// onInput reads t1, then observe() reads t2 ≥ t1 → page(t2) → input(t1); measure() sets several ids at one t.
// Samples are seeded and fixed; never regenerate expected values from the production module.
function oracleSectionTime(idleMs: number, t0: number, visible: boolean, focused: boolean): SectionTime {
  const list: Sec[] = [];
  let last = t0;
  let lastInput = t0;
  let vis = visible;
  let foc = focused;
  let done = false;

  // Increments over (last, t] for met sections: [elapsed, active part]; none for t ≤ last or NaN.
  const span = (t: number): [number, number] =>
    done || !(t > last) || !(vis && foc) ? [0, 0] : [t - last, Math.max(0, Math.min(t, lastInput + idleMs) - last)];
  const advance = (t: number) => {
    const [d, a] = span(t);
    for (const s of list)
      if (s.met) {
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
        if (s) s.met = met;
      }),
    page: (t, v, f) =>
      step(t, () => {
        vis = v;
        foc = f;
      }),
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

type Op =
  | ['add', string]
  | ['set', number, string, boolean]
  | ['page', number, boolean, boolean]
  | ['input', number]
  | ['onInput', number, number, boolean, boolean] // t1, t2: page(t2, v, f) then input(t1), as instance.ts does
  | ['close', number]
  | ['read', number];

/** Runs `ops` on the production module and the oracle; read() must be identical after every operation. */
function diff(t0: number, v: boolean, f: boolean, ops: Op[], idle = IDLE) {
  const a = createSectionTime(idle, t0, v, f);
  const b = oracleSectionTime(idle, t0, v, f);
  let tr = t0;
  ops.forEach((op, i) => {
    for (const x of [a, b]) {
      if (op[0] === 'add') x.add(op[1]);
      else if (op[0] === 'set') x.set(op[1], op[2], op[3]);
      else if (op[0] === 'page') x.page(op[1], op[2], op[3]);
      else if (op[0] === 'input') x.input(op[1]);
      else if (op[0] === 'onInput') {
        x.page(op[2], op[3], op[4]);
        x.input(op[1]);
      } else if (op[0] === 'close') x.close(op[1]);
    }
    const t = op[0] === 'add' ? tr : op[0] === 'onInput' ? op[2] : op[1];
    if (Number.isFinite(t) && t > tr) tr = t;
    for (const at of [tr, tr + 1, tr + idle + 7.5]) expect(a.read(at), `op ${i} ${JSON.stringify(op)} read ${at}`).toStrictEqual(b.read(at));
  });
}

const lcg = (seed: number) => () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);

/** Seeded op mix: real onInput pairs, idle gaps landing on both sides of the cutoff, same-t set runs, NaN and
 * earlier clocks, hidden / blur transitions, adds beyond the 50 cap, close part-way, integer or fractional t. */
function ops(seed: number, fractional: boolean, n = 300): { v: boolean; f: boolean; ops: Op[] } {
  const r = lcg(seed);
  const ids = Array.from({ length: 53 }, (_, i) => `s${i}`);
  const ms = (max: number) => (fractional ? Math.round(r() * max * 200) / 200 : Math.floor(r() * max)); // 5 µs grid
  let t = 1000;
  let lastInput = t;
  let v = r() < 0.85;
  let f = r() < 0.85;
  const start = { v, f };
  const out: Op[] = [];
  for (const id of ids.slice(0, 3 + Math.floor(r() * 5))) out.push(['add', id]);
  const closeAt = r() < 0.3 ? Math.floor(r() * n) : -1;
  for (let i = 0; i < n; i++) {
    if (i === closeAt) out.push(['close', t]);
    const k = r();
    if (k < 0.08) t = lastInput + IDLE + [-1, 0, 1, -0.005, 0.005][Math.floor(r() * 5)]!; // cutoff neighbourhood
    else if (k < 0.14) t += IDLE + ms(4000);
    else t += ms(400);
    const op = r();
    if (op < 0.4) {
      const t2 = t + (r() < 0.3 ? 0 : ms(4));
      if (r() < 0.08) v = !v;
      if (r() < 0.08) f = !f;
      out.push(['onInput', t, t2, v, f]);
      if (t > lastInput) lastInput = t;
      t = t2;
    } else if (op < 0.55) {
      if (r() < 0.4) v = !v;
      if (r() < 0.4) f = !f;
      out.push(['page', t, v, f]);
    } else if (op < 0.8) {
      for (let j = 1 + Math.floor(r() * 4); j--; ) out.push(['set', t, ids[Math.floor(r() * 9)]!, r() < 0.55]);
    } else if (op < 0.85) out.push(['add', ids[Math.floor(r() * ids.length)]!]);
    else if (op < 0.9) {
      const odd = [Number.NaN, t - 1 - ms(500), t];
      const x = odd[Math.floor(r() * odd.length)]!;
      const w = r();
      out.push(w < 0.33 ? ['page', x, v, f] : w < 0.66 ? ['input', x] : ['set', x, ids[Math.floor(r() * 5)]!, r() < 0.5]);
    } else if (op < 0.95) {
      out.push(['input', t]);
      if (t > lastInput) lastInput = t;
    } else out.push(['read', t]);
  }
  return { ...start, ops: out };
}

describe('A0: production read() equals the frozen f1-m oracle after every operation', () => {
  it('real onInput order after an idle gap: page(t2) settles with the old last input, then input(t1)', () => {
    diff(0, true, true, [['add', 'a'], ['set', 0, 'a', true], ['onInput', 60_000, 60_001, true, true], ['read', 60_002]], 30_000);
  });
  it('idle cutoff on both sides of t1 and t2 (t1 < cutoff ≤ t2, t1 = cutoff, cutoff < t1)', () => {
    for (const [t1, t2] of [
      [29_999, 30_001],
      [30_000, 30_000],
      [30_000, 30_002],
      [30_001, 30_003],
      [29_999.995, 30_000.005],
    ] as const)
      diff(0, true, true, [['add', 'a'], ['set', 0, 'a', true], ['onInput', t1, t2, true, true], ['page', t2 + 5, true, true]], 30_000);
  });
  it('past the idle cutoff a span has a = 0 but d > 0: vis_ms and the run still grow (unchanged page() settles)', () => {
    const ops: Op[] = [['add', 'a'], ['set', 0, 'a', true], ['page', 40_000, true, true], ['page', 50_000, true, true]];
    diff(0, true, true, ops, 30_000);
    const s = createSectionTime(30_000, 0, true, true);
    s.add('a');
    s.set(0, 'a', true);
    s.page(40_000, true, true);
    s.page(50_000, true, true); // (40000, 50000]: elapsed 10000, active 0
    s.set(50_000, 'a', false); // closes the run, so read() adds no open span
    expect(s.read(60_000)[0]).toMatchObject({ seen: true, vis_ms: 50_000, act_ms: 30_000, max_run_ms: 50_000 });
  });
  it('same-t set runs (one measure frame), including unknown ids and repeats', () => {
    diff(0, true, true, [
      ['add', 'a'],
      ['add', 'b'],
      ['set', 100, 'a', true],
      ['set', 100, 'b', true],
      ['set', 100, 'zz', true],
      ['set', 100, 'a', true],
      ['set', 900, 'a', false],
      ['set', 900, 'b', false],
      ['set', 900, 'a', true],
    ]);
  });
  it('NaN and earlier clocks, hidden and blur, unchanged page() calls, close and calls after it', () => {
    diff(1000, true, true, [
      ['add', 'a'],
      ['set', 1000, 'a', true],
      ['page', 1500, true, true],
      ['page', Number.NaN, true, true],
      ['page', 1200, true, true],
      ['input', Number.NaN],
      ['page', 2000, false, true],
      ['page', 2500, false, true],
      ['onInput', 2600, 2601, false, true],
      ['page', 3000, true, false],
      ['page', 3100, true, false],
      ['page', 3500, true, true],
      ['page', 3600, true, true],
      ['close', 4000],
      ['page', 5000, true, true],
      ['set', 5000, 'a', false],
    ]);
  });
  it('seen / first_ms / run / max_run across re-entries with unchanged page() between them', () => {
    diff(0, false, true, [
      ['add', 'a'],
      ['set', 10, 'a', true],
      ['page', 20, false, true],
      ['page', 50, true, true],
      ['page', 60, true, true],
      ['set', 300, 'a', false],
      ['page', 400, true, true],
      ['set', 500, 'a', true],
      ['page', 2000, true, true],
    ]);
  });
  it.each(Array.from({ length: 150 }, (_, i) => i + 1))('seeded mix %i, integer clock', (seed) => {
    const s = ops(seed, false);
    diff(1000, s.v, s.f, s.ops);
  });
  it.each(Array.from({ length: 150 }, (_, i) => i + 1))('seeded mix %i, fractional clock', (seed) => {
    const s = ops(seed, true);
    diff(1000, s.v, s.f, s.ops);
  });
});

// D1 (t2jk GO, direct optimisation): advance() walks a private collection of the met inventory records instead
// of testing every record. Nothing else may change: the frozen oracle above is untouched and read() must stay
// exactly equal after every operation. Only the number of records advance() visits may drop. The counts below are
// algorithm counts, not elapsed time or CPU.
type Make = typeof createSectionTime;
const N = CONSTANTS.event.max_sections; // full inventory (50)
const SPANS = 300;
const STEP = 250; // 300 spans = 75 s, so they cross the idle cutoff: the later spans have a = 0 and d > 0

/** Test-only instrumentation, no production hook: each inventory record a tracker stores (Array.prototype.push
 * of an object with `id` and `met`, patched only around add() and restored in finally) is swapped for a forwarding
 * Proxy, so every read or write of a record is seen, not just accumulator writes. count(op) = distinct records
 * touched while `op` runs; setup, set(), gate() and read() calls stay outside it. */
function instrument(make: Make, visible = true, focused = true) {
  const touched = new Set<object>();
  let armed = false;
  let records = 0;
  const s = make(IDLE, 0, visible, focused);
  const wrap = (x: unknown): unknown => {
    if (typeof x !== 'object' || x === null || !('id' in x) || !('met' in x)) return x;
    records++;
    return new Proxy(x, {
      get(o, k) {
        if (armed) touched.add(o);
        return Reflect.get(o, k);
      },
      set(o, k, v) {
        if (armed) touched.add(o);
        return Reflect.set(o, k, v);
      },
    });
  };
  const add = (id: string) => {
    const push = Array.prototype.push;
    Array.prototype.push = function (this: unknown[], ...items: unknown[]): number {
      return push.apply(this, items.map(wrap));
    };
    try {
      s.add(id);
    } finally {
      Array.prototype.push = push;
    }
  };
  const count = (op: () => void): number => {
    touched.clear();
    armed = true;
    try {
      op();
    } finally {
      armed = false;
    }
    return touched.size;
  };
  return { s, add, count, records: () => records };
}

/** `n` inventory records, the first `k` met from t = 0: records visited over SPANS observations. */
function visits(make: Make, k: number, observe: (s: SectionTime, i: number) => void, n = N): number {
  const x = instrument(make);
  for (let i = 0; i < n; i++) x.add(`s${i}`);
  expect(x.records()).toBe(n); // every record is instrumented, or the count would be vacuous
  for (let i = 0; i < k; i++) x.s.set(0, `s${i}`, true);
  let total = 0;
  for (let i = 0; i < SPANS; i++) total += x.count(() => observe(x.s, i));
  expect(x.s.read(SPANS * STEP).filter((r) => r.seen)).toHaveLength(k);
  return total;
}
// Operations that run advance() and nothing else (no gate, no find): an unchanged page() and input().
const pageSpan = (s: SectionTime, i: number) => s.page((i + 1) * STEP, true, true);
const inputSpan = (s: SectionTime, i: number) => s.input((i + 1) * STEP);
/** instance.ts order: observe() settles page(t2), then the earlier input(t1) (a zero span). */
const inputPair = (s: SectionTime, i: number) => {
  s.page((i + 1) * STEP, true, true);
  s.input((i + 1) * STEP - 1);
};

describe('D1: advance() visits only the met records (visit counts, not time)', () => {
  const ALL = N * SPANS; // the whole-inventory scan: 50 records × 300 positive spans = 15 000

  it('instrument calibration: the frozen oracle advance() scans the whole inventory on every positive span', () => {
    for (const k of [0, 1, N]) expect(visits(oracleSectionTime, k, inputSpan)).toBe(ALL);
  });
  it.each([
    ['unchanged page()', pageSpan],
    ['input()', inputSpan],
    ['page(t2) then the earlier input(t1)', inputPair],
  ])('inventory 50, 1 met, 300 positive spans by %s: 300 visits (at least 90% fewer than 15 000)', (_n, observe) => {
    const v = visits(createSectionTime, 1, observe);
    expect(v).toBeLessThanOrEqual(ALL / 10);
    expect(v).toBe(SPANS);
  });
  it.each([
    ['unchanged page()', pageSpan],
    ['input()', inputSpan],
    ['page(t2) then the earlier input(t1)', inputPair],
  ])('inventory 50, 0 met, 300 positive spans by %s: 0 visits', (_n, observe) => {
    expect(visits(createSectionTime, 0, observe)).toBe(0);
  });
  it.each([
    ['unchanged page()', pageSpan],
    ['input()', inputSpan],
    ['page(t2) then the earlier input(t1)', inputPair],
  ])('inventory 50, 50 met, 300 positive spans by %s: 15 000 visits, no more than the list scan', (_n, observe) => {
    const v = visits(createSectionTime, N, observe);
    expect(v).toBeLessThanOrEqual(ALL);
    expect(v).toBe(ALL);
  });
  it('zero spans stay at 0 visits with every record met (A0): same / earlier / NaN clock, hidden, unfocused, closed', () => {
    const all = (visible: boolean, focused: boolean) => {
      const x = instrument(createSectionTime, visible, focused);
      for (let i = 0; i < N; i++) x.add(`s${i}`);
      for (let i = 0; i < N; i++) x.s.set(0, `s${i}`, true);
      return x;
    };
    const x = all(true, true);
    expect(x.count(() => x.s.page(1000, true, true))).toBe(N); // a positive span, for contrast
    expect(x.count(() => x.s.page(1000, true, true))).toBe(0);
    expect(x.count(() => x.s.input(1000))).toBe(0);
    expect(x.count(() => x.s.input(500))).toBe(0);
    expect(x.count(() => x.s.page(Number.NaN, true, true))).toBe(0);
    expect(x.count(() => x.s.input(Number.NaN))).toBe(0);
    expect(x.count(() => x.s.input(Number.NEGATIVE_INFINITY))).toBe(0);
    x.s.close(2000);
    expect(x.count(() => x.s.page(3000, true, true))).toBe(0);
    expect(x.count(() => x.s.input(4000))).toBe(0);
    expect(x.count(() => x.s.set(5000, 's0', false))).toBe(0);
    for (const [v, f] of [
      [false, true],
      [true, false],
      [false, false],
    ] as const) {
      const h = all(v, f);
      expect(h.count(() => h.s.page(1000, v, f))).toBe(0);
      expect(h.count(() => h.s.input(2000))).toBe(0);
    }
  });
  it('visits follow set(): repeats, exits and re-entries, unknown ids, late additions, hidden / blur, close', () => {
    const x = instrument(createSectionTime);
    for (let i = 0; i < 40; i++) x.add(`s${i}`);
    let t = 0;
    const span = () => x.count(() => x.s.page((t += 10), true, true));
    expect(span()).toBe(0);
    x.s.set(t, 's3', true);
    x.s.set(t, 's7', true);
    x.s.set(t, 's3', true); // repeat: still one member
    expect(span()).toBe(2);
    x.s.set(t, 's3', false);
    x.s.set(t, 's3', false);
    expect(span()).toBe(1);
    x.s.set(t, 'nope', true); // unknown id: nothing joins
    expect(span()).toBe(1);
    x.add('nope'); // late inventory: not met, whatever was set before it existed
    x.add('late');
    expect(x.records()).toBe(42);
    expect(span()).toBe(1);
    x.s.set(t, 'late', true);
    x.s.set(t, 's3', true); // re-entry, once
    expect(span()).toBe(3);
    x.s.page(t, false, true); // hidden: members stay, spans are zero
    expect(x.count(() => x.s.page((t += 10), false, true))).toBe(0);
    x.s.page(t, true, false); // visible, unfocused
    expect(x.count(() => x.s.input((t += 10)))).toBe(0);
    x.s.page(t, true, true); // focus returns: the same three records count again
    expect(span()).toBe(3);
    x.s.set(t, 's7', false);
    expect(span()).toBe(2);
    expect(x.count(() => x.s.input((t += 10)))).toBe(2);
    x.s.close(t);
    expect(span()).toBe(0);
    expect(x.s.read(t).filter((r) => r.seen).map((r) => r.id)).toEqual(['s3', 's7', 'late']);
  });
});

const FIELDS = ['id', 'seen', 'vis_ms', 'act_ms', 'max_run_ms', 'first_ms'] as const;
/** Exact equality of two read() results: same order and keys, SameValue comparison per field (NaN = NaN, +0 ≠ −0), no epsilon. */
const exact = (a: SectionSnapshot[], b: SectionSnapshot[]): boolean =>
  a.length === b.length &&
  a.every((x, i) => {
    const y = b[i]!;
    return Object.keys(x).length === FIELDS.length && Object.keys(y).length === FIELDS.length && FIELDS.every((k) => Object.is(x[k], y[k]));
  });
const run = (x: SectionTime, op: Op) => {
  if (op[0] === 'add') x.add(op[1]);
  else if (op[0] === 'set') x.set(op[1], op[2], op[3]);
  else if (op[0] === 'page') x.page(op[1], op[2], op[3]);
  else if (op[0] === 'input') x.input(op[1]);
  else if (op[0] === 'onInput') {
    x.page(op[2], op[3], op[4]);
    x.input(op[1]);
  } else if (op[0] === 'close') x.close(op[1]);
};
/** Like diff(), with exact() and more read times after every operation: half-ms offsets on both sides of the
 * rounding and idle boundaries, +Infinity and NaN. Returns the number of compared read() pairs. */
function diffExact(t0: number, v: boolean, f: boolean, ops: Op[], idle: number = IDLE): number {
  const a = createSectionTime(idle, t0, v, f);
  const b = oracleSectionTime(idle, t0, v, f);
  let tr = Number.isFinite(t0) ? t0 : 0;
  let n = 0;
  ops.forEach((op, i) => {
    run(a, op);
    run(b, op);
    const t = op[0] === 'add' ? tr : op[0] === 'onInput' ? op[2] : op[1];
    if (Number.isFinite(t) && t > tr) tr = t;
    const at = [tr, tr + 0.5, tr + 1.5, tr + idle - 0.5, tr + idle, tr + idle + 0.5, tr + idle + 7.5, Number.POSITIVE_INFINITY, Number.NaN];
    for (const x of at) {
      const ra = a.read(x);
      const rb = b.read(x);
      n++;
      if (exact(ra, rb)) continue;
      expect(ra, `op ${i} ${JSON.stringify(op)} read ${x}`).toStrictEqual(rb);
      expect.fail(`op ${i} ${JSON.stringify(op)} read ${x}: not exactly equal`);
    }
  });
  expect(n).toBe(ops.length * 9);
  return n;
}
const adds = (...ids: string[]): Op[] => ids.map((id): Op => ['add', id]);
const INF = Number.POSITIVE_INFINITY;
const NINF = Number.NEGATIVE_INFINITY;
const NAN = Number.NaN;

/** Seeded mix for the met collection: up to 53 ids (3 past the cap) added early or late, sets over the whole
 * inventory and unknown ids with immediate repeats, half-ms or 5 µs clocks, idle-cutoff neighbours, NaN / earlier /
 * ±Infinity clocks (also with a visibility change), hidden / blur, close part-way. */
function mix(seed: number, n = 200): { v: boolean; f: boolean; ops: Op[] } {
  const r = lcg(seed + 7919);
  const int = (k: number) => Math.floor(r() * k);
  const pool = [...Array.from({ length: 53 }, (_, i) => `s${i}`), 'nope'];
  const grid = seed % 2 ? 2 : 200; // half-ms or 5 µs
  const ms = (max: number) => Math.round(r() * max * grid) / grid;
  const dense = [0.1, 0.5, 0.9][seed % 3]!;
  let t = 1000;
  let lastInput = t;
  let v = r() < 0.85;
  let f = r() < 0.85;
  const start = { v, f };
  const out: Op[] = adds(...pool.slice(0, int(52)));
  const closeAt = r() < 0.3 ? int(n) : -1;
  const infAt = r() < 0.2 ? n - 1 - int(n / 5) : -1;
  for (let i = 0; i < n; i++) {
    if (i === closeAt) out.push(['close', t]);
    const k = r();
    if (k < 0.1) t = lastInput + IDLE + [-0.5, 0, 0.5, -0.005, 0.005][int(5)]!; // cutoff neighbourhood
    else if (k < 0.15) t += IDLE + ms(3000);
    else t += ms(300);
    const op = r();
    if (i === infAt) {
      const w = int(3);
      out.push(w === 0 ? ['page', INF, v, f] : w === 1 ? ['input', INF] : ['set', INF, pool[int(54)]!, r() < dense]);
    } else if (op < 0.3) {
      const t2 = t + (r() < 0.3 ? 0 : ms(4));
      if (r() < 0.08) v = !v;
      if (r() < 0.08) f = !f;
      out.push(['onInput', t, t2, v, f]);
      if (t > lastInput) lastInput = t;
      t = t2;
    } else if (op < 0.42) {
      if (r() < 0.35) v = !v;
      if (r() < 0.35) f = !f;
      out.push(['page', t, v, f]);
    } else if (op < 0.75) {
      for (let j = 1 + int(6); j--; ) {
        const id = pool[int(54)]!;
        const m = r() < dense;
        out.push(['set', t, id, m]);
        if (r() < 0.2) out.push(['set', t, id, m]);
      }
    } else if (op < 0.83) out.push(['add', pool[int(53)]!]);
    else if (op < 0.9) {
      const odd = [NAN, t - 0.5, t - 1 - ms(500), NINF][int(4)]!;
      const w = int(3);
      if (w === 0 && r() < 0.3) v = !v;
      out.push(w === 0 ? ['page', odd, v, f] : w === 1 ? ['input', odd] : ['set', odd, pool[int(54)]!, r() < dense]);
    } else if (op < 0.95) {
      out.push(['input', t]);
      if (t > lastInput) lastInput = t;
    } else out.push(['read', t]);
  }
  return { ...start, ops: out };
}

describe('D1: production read() equals the frozen f1-m oracle exactly after every operation', () => {
  it('hand-computed half-ms trace: the exact rows after every operation, for production and the oracle', () => {
    const a = (seen: boolean, vis_ms: number, act_ms: number, max_run_ms: number, first_ms: number | null): SectionSnapshot => ({ id: 'a', seen, vis_ms, act_ms, max_run_ms, first_ms });
    const b = (seen: boolean, vis_ms: number, act_ms: number, max_run_ms: number, first_ms: number | null): SectionSnapshot => ({ id: 'b', seen, vis_ms, act_ms, max_run_ms, first_ms });
    // idle 1000, t0 0, visible and focused. [operation, read time, rows]
    const steps: [(s: SectionTime) => void, number, SectionSnapshot[]][] = [
      [(s) => (s.add('a'), s.add('b')), 0, [a(false, 0, 0, 0, null), b(false, 0, 0, 0, null)]],
      [(s) => s.set(0.5, 'a', true), 0.5, [a(true, 0, 0, 0, 1), b(false, 0, 0, 0, null)]], // first 0.5 → 1
      [() => {}, 1, [a(true, 1, 1, 1, 1), b(false, 0, 0, 0, null)]], // open 0.5 → 1
      [(s) => s.set(2, 'b', true), 2, [a(true, 2, 2, 2, 1), b(true, 0, 0, 0, 2)]], // a 1.5 → 2
      [(s) => s.set(2, 'a', true), 2.5, [a(true, 2, 2, 2, 1), b(true, 1, 1, 1, 2)]], // repeat: a 2.0, b 0.5
      // (2, 1000.5]: elapsed 998.5, active 998 (cutoff 1000) → a 1000 / 999.5, b 998.5 / 998
      [(s) => s.page(1000.5, true, true), 1000.5, [a(true, 1000, 1000, 1000, 1), b(true, 999, 998, 999, 2)]],
      // (1000.5, 1001]: elapsed 0.5, active 0 → a 1000.5 / 999.5 and its run 1000.5 ends
      [(s) => s.set(1001, 'a', false), 1001, [a(true, 1001, 1000, 1001, 1), b(true, 999, 998, 999, 2)]],
      [(s) => s.page(1002, false, true), 1500, [a(true, 1001, 1000, 1001, 1), b(true, 1000, 998, 1000, 2)]], // hidden
      [(s) => s.input(1500), 1500, [a(true, 1001, 1000, 1001, 1), b(true, 1000, 998, 1000, 2)]],
      [(s) => s.page(1600, true, true), 1600.5, [a(true, 1001, 1000, 1001, 1), b(true, 1001, 999, 1000, 2)]], // b 1000.5 / 998.5
      [(s) => s.set(1601, 'a', true), 1601, [a(true, 1001, 1000, 1001, 1), b(true, 1001, 999, 1000, 2)]], // re-entry
      [() => {}, 1602.5, [a(true, 1002, 1001, 1001, 1), b(true, 1003, 1001, 1000, 2)]], // a 1002 / 1001, b 1002.5 / 1000.5
      [(s) => s.close(1603), 9999, [a(true, 1003, 1002, 1001, 1), b(true, 1003, 1001, 1000, 2)]], // a 1002.5 / 1001.5
      [(s) => (s.set(2000, 'b', false), s.page(2100, false, false), s.input(2200), s.add('c')), 9999, [a(true, 1003, 1002, 1001, 1), b(true, 1003, 1001, 1000, 2)]],
    ];
    for (const make of [createSectionTime, oracleSectionTime]) {
      const s = make(1000, 0, true, true);
      steps.forEach(([op, at, want], i) => {
        op(s);
        expect(s.read(at), `step ${i}`).toStrictEqual(want);
      });
    }
  });
  it('half-ms clocks: joins, exits and spans land on .5 rounding boundaries', () => {
    diffExact(0, true, true, [
      ...adds('a', 'b', 'c'),
      ['set', 0.5, 'a', true],
      ['set', 1, 'b', true],
      ['page', 1.5, true, true],
      ['set', 2.5, 'a', false],
      ['set', 2.5, 'c', true],
      ['page', 3.5, true, true],
      ['input', 4.5],
      ['set', 5, 'a', true],
      ['page', 6.5, true, true],
      ['set', 7.5, 'b', false],
      ['read', 8.5],
      ['set', 8.5, 'b', true],
      ['page', 9, true, true],
    ], 30_000);
  });
  it('idle cutoff at half-ms and 5 µs on both sides, with members that left and rejoined before it', () => {
    for (const [t1, t2] of [
      [29_999.5, 30_000.5],
      [30_000, 30_000.5],
      [30_000.5, 30_001],
      [30_000.5, 30_000.5],
      [29_999.995, 30_000.005],
    ] as const)
      diffExact(0, true, true, [
        ...adds('a', 'b', 'c'),
        ['set', 0, 'a', true],
        ['set', 0, 'b', true],
        ['set', 10.5, 'b', false],
        ['set', 20.5, 'c', true],
        ['set', 25, 'b', true],
        ['onInput', t1, t2, true, true],
        ['page', t2 + 0.5, true, true],
        ['set', t1 + 30_000 - 0.5, 'a', false],
        ['page', t1 + 30_000, true, true],
        ['set', t1 + 30_000 + 0.5, 'a', true],
        ['page', t1 + 60_000.5, true, true],
      ], 30_000);
  });
  // Several met records with different histories; exits and re-entries change the collection order (c, b, a)
  // while read() keeps the inventory order. 0.1 steps accumulate inexact binary fractions.
  const reorder: Op[] = [
    ...adds('a', 'b', 'c', 'd', 'e'),
    ['set', 0.1, 'a', true],
    ['set', 0.3, 'b', true],
    ['set', 0.6, 'c', true],
    ['page', 1, true, true],
    ['set', 1.1, 'b', false],
    ['page', 1.7, true, true],
    ['set', 1.8, 'a', false],
    ['set', 1.9, 'b', true],
    ['page', 2.6, true, true],
    ['set', 2.7, 'a', true],
    ['page', 3.3, true, true],
    ['set', 3.3, 'c', false],
    ['set', 3.3, 'c', true],
    ['page', 4.1, true, true],
    ['set', 4.2, 'd', true],
    ['set', 4.2, 'e', true],
    ['set', 4.2, 'd', false],
    ['page', 5.05, true, true],
    ['input', 5.5],
    ['page', 6.15, true, true],
    ['onInput', 40_000.3, 40_000.7, true, true],
    ['set', 40_001.1, 'a', false],
    ['page', 40_002.2, true, true],
  ];
  it('exit / re-entry order with different histories and inexact fractions', () => {
    diffExact(0, true, true, reorder, 30_000);
  });
  it.each([0, -5, 1.5, INF, NAN])('the same trace with idle = %s', (idle) => {
    diffExact(0, true, true, reorder, idle);
  });
  it.each([NINF, INF, NAN, -0])('the same trace with t0 = %s', (t0) => {
    diffExact(t0, true, true, reorder, 30_000);
  });
  it('set repeats, unknown ids, an unknown id added later, duplicate adds', () => {
    diffExact(0, true, true, [
      ['add', 'a'],
      ['set', 1, 'zz', true], // unknown: still advances and gates
      ['set', 2, 'a', true],
      ['set', 3, 'a', true],
      ['set', 4, 'a', true],
      ['page', 5, true, true],
      ['set', 6, 'zz', false],
      ['set', 6.5, 'zz', true],
      ['add', 'zz'], // late: no history, not met
      ['page', 7, true, true],
      ['set', 8, 'zz', true],
      ['set', 8, 'zz', true],
      ['add', 'zz'],
      ['add', 'a'],
      ['set', 9, 'a', false],
      ['set', 9, 'a', false],
      ['set', 9.5, 'a', false],
      ['page', 10, true, true],
      ['set', 11, 'a', true],
      ['page', 12.5, true, true],
    ]);
  });
  it('the 50 cap: ids past it stay unknown, also when added again later', () => {
    diffExact(0, true, true, [
      ...adds(...Array.from({ length: 53 }, (_, i) => `s${i}`)),
      ['set', 1, 's49', true],
      ['set', 1, 's50', true],
      ['set', 1, 's52', true],
      ['page', 2, true, true],
      ['add', 's50'],
      ['set', 3, 's50', true],
      ['set', 3, 's0', true],
      ['page', 4.5, true, true],
      ['set', 5, 's49', false],
      ['page', 6, true, true],
    ]);
  });
  it.each([0, 1, N])('inventory 50 with %i met: spans, real onInput pairs, exits and re-entries, close', (k) => {
    const ops: Op[] = adds(...Array.from({ length: N }, (_, i) => `s${i}`));
    for (let i = 0; i < k; i++) ops.push(['set', 0, `s${i}`, true]);
    for (let i = 1; i <= 60; i++) {
      const t = i * 700.5;
      ops.push(['page', t, true, true]);
      if (i % 7 === 0) ops.push(['onInput', t + 1, t + 1.5, true, true]);
      if (i % 11 === 0) ops.push(['set', t + 2, `s${i % N}`, i % 2 === 0]);
      if (i % 13 === 0) ops.push(['set', t + 2.5, `s${(i * 3) % N}`, true]);
    }
    ops.push(['close', 43_000], ['page', 44_000, true, true], ['set', 45_000, 's0', false]);
    diffExact(0, true, true, ops);
  });
  it('late additions never receive earlier time, before or after they are met', () => {
    diffExact(0, true, true, [
      ['add', 'a'],
      ['set', 0, 'a', true],
      ['page', 100.5, true, true],
      ['add', 'b'],
      ['page', 200, true, true],
      ['set', 300.5, 'b', true],
      ['add', 'c'],
      ['page', 400, true, true],
      ['set', 400, 'c', true],
      ['set', 400, 'a', false],
      ['add', 'd'],
      ['page', 500.5, true, true],
      ['close', 600],
      ['add', 'e'],
      ['set', 700, 'e', true],
    ]);
  });
  it('hidden / focus: met while hidden or blurred stays a member and counts again when focus returns', () => {
    diffExact(0, false, false, [
      ...adds('a', 'b'),
      ['set', 1, 'a', true],
      ['set', 2, 'b', true],
      ['page', 3, true, false],
      ['page', 4, false, true],
      ['page', 5.5, true, true],
      ['page', 6.5, true, true],
      ['set', 7, 'b', false],
      ['page', 8, false, true],
      ['set', 9, 'b', true],
      ['set', 9.5, 'a', false],
      ['page', 10.5, true, true],
      ['page', 11, true, false],
      ['set', 12, 'a', true],
      ['page', 13, true, true],
      ['onInput', 13.5, 14, false, false],
      ['onInput', 15, 15.5, true, true],
      ['page', 16.5, true, true],
    ]);
  });
  it('NaN, earlier and ±Infinity clocks on every operation, and finite / equal / infinite clocks after Infinity', () => {
    diffExact(1000, true, true, [
      ...adds('a', 'b'),
      ['set', 1000, 'a', true],
      ['set', NAN, 'b', true],
      ['page', 1100, true, true],
      ['set', 900, 'a', false],
      ['page', 1200, true, true],
      ['set', NINF, 'a', true],
      ['page', 1300, true, true],
      ['input', NINF],
      ['input', NAN],
      ['page', NAN, false, true],
      ['page', 1400, false, true],
      ['page', NINF, true, true],
      ['page', 1500, true, true],
      ['set', INF, 'b', false],
      ['page', 1600, true, true],
      ['set', 1700, 'b', true],
      ['page', INF, true, true],
      ['input', INF],
      ['set', INF, 'a', false],
      ['page', 1800, false, false],
      ['page', INF, true, true],
      ['close', INF],
      ['set', 1, 'a', true],
    ]);
    diffExact(0, true, true, [['add', 'a'], ['set', 0, 'a', true], ['page', 10, true, true], ['input', INF], ['page', 20, true, true], ['set', 30, 'a', false], ['read', 40]]);
    diffExact(0, true, true, [...adds('a', 'b'), ['set', 0, 'a', true], ['page', INF, true, true], ['set', 5, 'b', true], ['page', INF, true, true], ['close', 7]]);
  });
  it('non-finite poison: t0 = −Infinity with a NaN clock gives an infinite span whose active part is NaN', () => {
    for (const idle of [30_000, INF]) {
      const ops: Op[] = [
        ...adds('a', 'b', 'c'),
        ['set', NAN, 'a', true],
        ['set', NAN, 'b', true],
        ['page', 10, true, true],
        ['set', 20, 'b', false],
        ['page', 30, true, true],
        ['input', 40],
        ['set', 50, 'b', true],
        ['set', 50.5, 'c', true],
        ['page', 60, true, true],
        ['close', 70],
      ];
      diffExact(NINF, true, true, ops, idle);
      // The poison really appears (the oracle is the reference here; never the production module).
      const o = oracleSectionTime(idle, NINF, true, true);
      for (const op of ops.slice(0, 6)) run(o, op);
      expect(o.read(10)[0]).toStrictEqual({ id: 'a', seen: true, vis_ms: MAX_DURATION_MS, act_ms: NAN, max_run_ms: MAX_DURATION_MS, first_ms: NAN });
    }
  });
  it('close: at a later, equal, earlier, NaN or infinite clock, twice, before any set, and calls after it', () => {
    diffExact(0, true, true, [
      ...adds('a', 'b'),
      ['set', 0, 'a', true],
      ['page', 5.5, true, true],
      ['close', 10.5],
      ['set', 11, 'b', true],
      ['set', 11, 'a', false],
      ['add', 'c'],
      ['page', 12, false, false],
      ['input', 13],
      ['close', 20],
      ['page', NAN, true, true],
      ['read', 30],
    ]);
    for (const t of [5, 2, NAN, INF, NINF])
      diffExact(0, true, true, [...adds('a', 'b'), ['set', 0, 'a', true], ['set', 1.5, 'b', true], ['page', 5, true, true], ['close', t], ['page', 10, true, true], ['set', 11, 'a', false]]);
    diffExact(0, true, true, [['add', 'a'], ['close', 1], ['set', 2, 'a', true], ['page', 3, true, true]]);
  });
  it.each(Array.from({ length: 120 }, (_, i) => i + 1))('seeded met-collection mix %i', (seed) => {
    const s = mix(seed);
    expect(diffExact(1000, s.v, s.f, s.ops)).toBeGreaterThan(200 * 9);
  });
});
