// DOM layer for sections (plan-v2 §5.3, V-13 R1): inventory of [data-tm-section], IntersectionObserver([0]) for
// overlap only, geometry (A-04) for overlapping elements at most once per frame on scroll/resize, ResizeObserver,
// MutationObserver whose callback only re-arms a MUTATION_DEBOUNCE_MS timer, scan(). jsdom has no IO/RO and no
// layout, so a fake IO/RO and stubbed rects drive it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONSTANTS } from '@trackmaru/contracts/constants';
import { createSections, type Sections } from './sections.ts';

const DEBOUNCE = CONSTANTS.metrics.MUTATION_DEBOUNCE_MS;
const VH = 800;
let now: number;
let made: Sections[];
const rects = new Map<Element, { top: number; height: number }>();

class FakeIO {
  static all: FakeIO[] = [];
  observed = new Set<Element>();
  disconnected = false;
  cb: (entries: { target: Element; isIntersecting: boolean }[]) => void;
  opts?: { threshold?: number[] };
  constructor(cb: (entries: { target: Element; isIntersecting: boolean }[]) => void, opts?: { threshold?: number[] }) {
    this.cb = cb;
    this.opts = opts;
    FakeIO.all.push(this);
  }
  observe(el: Element) {
    this.observed.add(el);
  }
  unobserve(el: Element) {
    this.observed.delete(el);
  }
  disconnect() {
    this.disconnected = true;
    this.observed.clear();
  }
}
class FakeRO {
  static all: FakeRO[] = [];
  observed = new Set<Element>();
  cb: () => void;
  constructor(cb: () => void) {
    this.cb = cb;
    FakeRO.all.push(this);
  }
  observe(el: Element) {
    this.observed.add(el);
  }
  unobserve(el: Element) {
    this.observed.delete(el);
  }
  disconnect() {
    this.observed.clear();
  }
}
const io = () => FakeIO.all.at(-1)!;
function section(slug: string, top: number, height: number): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('data-tm-section', slug);
  rects.set(el, { top, height });
  el.getBoundingClientRect = () => {
    const r = rects.get(el)!;
    return { top: r.top, bottom: r.top + r.height, height: r.height, left: 0, right: 100, width: 100, x: 0, y: r.top, toJSON() {} } as DOMRect;
  };
  document.body.appendChild(el);
  return el;
}
const move = (el: Element, top: number, height = rects.get(el)!.height) => rects.set(el, { top, height });
function intersect(el: Element, on: boolean) {
  io().cb([{ target: el, isIntersecting: on }]);
}
async function frame() {
  await vi.advanceTimersByTimeAsync(20);
}
let successes: [string, string][];
function mk(autoDetect = true, sections = true) {
  const s = createSections(window, () => now, now, true, true, {
    autoDetect,
    sections,
    onSuccess: (el, label) => successes.push([label, el.getAttribute('data-tm-success') ?? '']),
  });
  made.push(s);
  return s;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  now = 0;
  made = [];
  successes = [];
  FakeIO.all = [];
  FakeRO.all = [];
  document.body.innerHTML = '';
  Object.defineProperty(window, 'innerHeight', { value: VH, configurable: true });
  (window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = FakeIO;
  (window as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeRO;
  (window as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 16);
});
afterEach(() => {
  for (const s of made) s.stop();
  vi.useRealTimers();
});

describe('inventory', () => {
  it('slug values only; elements sharing a slug are one section; IO threshold [0] observes every element', () => {
    const a = section('pricing', 900, 300);
    section('Not A Slug', 900, 300);
    const a2 = section('pricing', 1300, 300);
    const b = section('faq', 2000, 300);
    const s = mk();
    expect(s.read(0).map((x) => [x.id, x.seen, x.first_ms])).toEqual([
      ['pricing', false, null],
      ['faq', false, null],
    ]);
    expect(io().opts).toEqual({ threshold: [0] });
    expect([...io().observed]).toEqual([a, a2, b]);
  });
});

describe('geometry while overlapping (FX-14 through the DOM)', () => {
  it('IO overlap + scroll (one rAF per frame) + ResizeObserver: run 2000–6000 ms is not broken by the size change', async () => {
    const huge = section('huge', 900, 10_000);
    const s = mk();
    now = 1000;
    move(huge, 600); // 200 px visible
    intersect(huge, true);
    await frame();
    now = 2000;
    move(huge, 200); // 600 px visible
    window.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('scroll')); // same frame: one geometry pass
    await frame();
    now = 5000;
    move(huge, 200, 400); // shrinks to 400 px, fully visible
    FakeRO.all.at(-1)!.cb();
    await frame();
    now = 6000;
    move(huge, 900);
    intersect(huge, false);
    await frame();
    expect(s.read(8000)).toEqual([{ id: 'huge', seen: true, vis_ms: 4000, act_ms: 4000, max_run_ms: 4000, first_ms: 2000 }]);
  });

  it('a section counts as met when any of its elements meets the rule', async () => {
    const a = section('dup', 900, 300);
    const b = section('dup', 100, 300);
    const s = mk();
    intersect(a, false);
    intersect(b, true);
    await frame();
    now = 1500;
    expect(s.read(now)[0]).toMatchObject({ seen: true, max_run_ms: 1500 });
  });

  it('geometry is read only for overlapping elements', async () => {
    const far = section('far', 5000, 300);
    const spy = vi.spyOn(far, 'getBoundingClientRect');
    mk();
    window.dispatchEvent(new Event('scroll'));
    await frame();
    expect(spy).not.toHaveBeenCalled();
  });

  it('without IntersectionObserver every element is a candidate and scroll drives the geometry', async () => {
    delete (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver;
    const el = section('a', 900, 300);
    const s = mk();
    move(el, 100);
    window.dispatchEvent(new Event('scroll'));
    await frame();
    now = 1000;
    expect(s.read(now)[0]).toMatchObject({ seen: true, vis_ms: 1000 });
  });
});

describe('dynamic marking (MutationObserver, V-13 R1) and scan()', () => {
  it('a section inserted later is found after the debounce and observed', async () => {
    const s = mk();
    const late = section('late', 100, 300);
    await vi.advanceTimersByTimeAsync(DEBOUNCE - 50);
    expect(s.read(now)).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(s.read(now).map((x) => x.id)).toEqual(['late']);
    expect(io().observed.has(late)).toBe(true);
  });

  it('a burst of DOM changes re-arms the timer: one rescan after the burst', async () => {
    const s = mk();
    const qsa = vi.spyOn(document, 'querySelectorAll');
    for (let i = 0; i < 5; i++) {
      document.body.appendChild(document.createElement('p'));
      await vi.advanceTimersByTimeAsync(DEBOUNCE / 2);
    }
    expect(qsa).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(DEBOUNCE);
    expect(qsa).toHaveBeenCalledTimes(1);
    expect(s.read(now)).toEqual([]);
  });

  it('autoDetect off (data-auto-detect="off"): no MutationObserver; scan() finds new sections at once', async () => {
    const mo = vi.spyOn(window, 'MutationObserver');
    const s = mk(false);
    expect(mo).not.toHaveBeenCalled();
    section('later', 100, 300);
    await vi.advanceTimersByTimeAsync(DEBOUNCE * 2);
    expect(s.read(now)).toEqual([]);
    s.scan();
    expect(s.read(now).map((x) => x.id)).toEqual(['later']);
  });
});

describe('lifecycle', () => {
  it('stop() disconnects the observers and ignores later events', async () => {
    const el = section('a', 100, 300);
    const s = mk();
    s.stop();
    expect(io().disconnected).toBe(true);
    section('b', 100, 300);
    await vi.advanceTimersByTimeAsync(DEBOUNCE * 2);
    window.dispatchEvent(new Event('scroll'));
    await frame();
    expect(s.read(1000).map((x) => [x.id, x.seen])).toEqual([['a', false]]);
    expect(el.isConnected).toBe(true);
  });

  it('page(), input() and close() reach the time tracker', async () => {
    const el = section('a', 100, 300);
    const s = mk();
    intersect(el, true);
    await frame();
    now = 1000;
    s.page(now, false, false);
    now = 3000;
    s.page(now, true, true);
    s.input(now);
    now = 4000;
    s.close(now);
    expect(s.read(9000)[0]).toMatchObject({ vis_ms: 2000, max_run_ms: 1000 });
  });

  it('a host whose observers throw never sees the error', () => {
    (window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
      constructor() {
        throw new Error('host broke IO');
      }
    };
    section('a', 100, 300);
    expect(() => mk()).not.toThrow();
  });
});

describe('reconcile on rescan: rename, attribute removal, removal, reinsertion (parent WIP observation)', () => {
  async function rescan() {
    await vi.advanceTimersByTimeAsync(DEBOUNCE + 10);
    await frame();
  }

  it('renamed value: the element now counts for the new id; the old id stays in the inventory but is no longer met', async () => {
    const el = section('old', 100, 300);
    const s = mk();
    intersect(el, true);
    await frame();
    now = 1000;
    el.setAttribute('data-tm-section', 'renamed');
    await rescan();
    intersect(el, true); // a real IO re-reports an element when it is observed again
    await frame();
    now = 3000;
    // the clock stays at 1000 while the debounce timer runs, so the rescan happens at t = 1000
    expect(s.read(now).map((x) => [x.id, x.seen, x.vis_ms])).toEqual([
      ['old', true, 1000],
      ['renamed', true, 2000],
    ]);
  });

  it('attribute removed: the element stops counting', async () => {
    const el = section('gone', 100, 300);
    const s = mk();
    intersect(el, true);
    await frame();
    now = 1000;
    el.removeAttribute('data-tm-section');
    await rescan();
    now = 5000;
    expect(s.read(now)[0]).toMatchObject({ id: 'gone', max_run_ms: 1000 });
    expect(io().observed.has(el)).toBe(false);
  });

  it('every element of a met section removed → no longer met (run ends at the rescan)', async () => {
    const el = section('only', 100, 300);
    const s = mk();
    intersect(el, true);
    await frame();
    now = 2000;
    el.remove();
    await rescan();
    now = 9000;
    expect(s.read(now)[0]).toMatchObject({ id: 'only', vis_ms: 2000, max_run_ms: 2000 });
  });

  it('removed and inserted again: observed again and counted again', async () => {
    const el = section('back', 100, 300);
    const s = mk();
    intersect(el, true);
    await frame();
    now = 1000;
    el.remove();
    await rescan();
    expect(io().observed.has(el)).toBe(false);
    now = 2000;
    document.body.appendChild(el);
    await rescan();
    expect(io().observed.has(el)).toBe(true);
    intersect(el, true);
    await frame();
    now = 4000;
    expect(s.read(now)[0]).toMatchObject({ id: 'back', vis_ms: 3000, max_run_ms: 2000 });
  });
});

describe('data-tm-success (plan-v2 §5.3 폼 성공): overlap with the viewport, once per page instance and label', () => {
  function success(label: string, top: number, height: number): HTMLElement {
    const el = section('unused', top, height);
    el.removeAttribute('data-tm-section');
    el.setAttribute('data-tm-success', label);
    return el;
  }
  const rescan = () => vi.advanceTimersByTimeAsync(DEBOUNCE + 10);

  it('fires when the element overlaps (IO), only once per label; another label fires on its own', () => {
    const a = success('inquiry', 100, 50);
    const a2 = success('inquiry', 300, 50);
    const b = success('booking', 400, 50);
    mk();
    intersect(a, true);
    intersect(a, false);
    intersect(a, true);
    intersect(a2, true);
    intersect(b, true);
    expect(successes.map((x) => x[0])).toEqual(['inquiry', 'booking']);
  });

  it('a pre-rendered hidden element that never overlaps never fires; invalid labels are ignored', () => {
    const hidden = success('inquiry', 0, 0);
    const bad = success('Not Slug', 100, 50);
    mk();
    intersect(hidden, false);
    expect(io().observed.has(bad)).toBe(false);
    expect(successes).toEqual([]);
  });

  it('works with data-sections off (sections are not measured, read() is [])', () => {
    section('hero', 0, 300);
    const ok = success('inquiry', 100, 50);
    const s = mk(true, false);
    intersect(ok, true);
    expect(successes.map((x) => x[0])).toEqual(['inquiry']);
    expect(s.read(1000)).toEqual([]);
  });

  it('a success element rendered after an async response is found by the MutationObserver, then fires on overlap', async () => {
    mk();
    const late = success('inquiry', 100, 50);
    await rescan();
    expect(io().observed.has(late)).toBe(true);
    intersect(late, true);
    expect(successes.map((x) => x[0])).toEqual(['inquiry']);
  });

  it('a data-tm-success attribute added to an existing element is picked up (attributeFilter)', async () => {
    const el = section('x', 100, 50);
    el.removeAttribute('data-tm-section');
    mk();
    el.setAttribute('data-tm-success', 'inquiry');
    await rescan();
    expect(io().observed.has(el)).toBe(true);
  });

  it('without IntersectionObserver the geometry pass checks overlap (no area rule)', async () => {
    delete (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver;
    success('inquiry', 790, 50); // 10 px inside the viewport
    success('later', 900, 50); // below
    mk();
    await frame();
    expect(successes.map((x) => x[0])).toEqual(['inquiry']);
  });

  it('auto-detect off: scan() finds success elements', () => {
    mk(false);
    const el = success('inquiry', 100, 50);
    expect(io().observed.has(el)).toBe(false);
    made[0]!.scan();
    expect(io().observed.has(el)).toBe(true);
  });
});

describe('SDK-SEC-01 (QA t1z6): observe() broken by the host → no lost inventory, IO-less fallback', () => {
  it('IO.observe throws: every section stays in the inventory and geometry falls back to the scroll path', async () => {
    (window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class extends FakeIO {
      override observe() {
        throw new Error('host broke IO.observe');
      }
    };
    const a = section('a', 900, 300);
    section('b', 2000, 300);
    const s = mk();
    move(a, 100);
    window.dispatchEvent(new Event('scroll'));
    await frame();
    now = 1000;
    expect(s.read(now).map((x) => [x.id, x.seen, x.vis_ms])).toEqual([
      ['a', true, 1000],
      ['b', false, 0],
    ]);
  });

  it('RO.observe throws: every section stays in the inventory and IO still drives the overlap', async () => {
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class extends FakeRO {
      override observe() {
        throw new Error('host broke RO.observe');
      }
    };
    const a = section('a', 100, 300);
    section('b', 2000, 300);
    const s = mk();
    expect([...io().observed].length).toBe(2);
    intersect(a, true);
    await frame();
    now = 500;
    expect(s.read(now).map((x) => [x.id, x.seen])).toEqual([
      ['a', true],
      ['b', false],
    ]);
  });

  it('only the second observe() throws: still nothing lost', () => {
    let n = 0;
    (window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class extends FakeIO {
      override observe(el: Element) {
        if (++n === 2) throw new Error('second fails');
        super.observe(el);
      }
    };
    section('a', 100, 300);
    section('b', 2000, 300);
    section('c', 3000, 300);
    const s = mk();
    expect(s.read(0).map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('SDK-SEC-01 extension: unobserve / disconnect failures are isolated too', () => {
  it('IO.disconnect throws in stop(): RO and MO are still disconnected and listeners removed', async () => {
    (window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class extends FakeIO {
      override disconnect() {
        throw new Error('host broke IO.disconnect');
      }
    };
    const moDisconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
    const removed = vi.spyOn(window, 'removeEventListener');
    section('a', 100, 300);
    const s = mk();
    expect(() => s.stop()).not.toThrow();
    expect(FakeRO.all.at(-1)!.observed.size).toBe(0);
    expect(moDisconnect).toHaveBeenCalled();
    expect(removed.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(['scroll', 'resize']));
  });

  it('IO.unobserve throws during a rescan: the remaining elements are still reconciled', async () => {
    (window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class extends FakeIO {
      override unobserve() {
        throw new Error('host broke IO.unobserve');
      }
    };
    const a = section('a', 100, 300);
    const b = section('b', 100, 300);
    const s = mk();
    a.remove();
    b.setAttribute('data-tm-section', 'b2');
    s.scan();
    expect(s.read(0).map((x) => x.id)).toEqual(['a', 'b', 'b2']);
  });
});

// O1 follow-up (t1tw approval 2026-11-14, harness §3-3): with data-sections="off" no ResizeObserver is created
// (it would observe nothing). The success IntersectionObserver and the auto-detect MutationObserver stay.
describe('RO residue: data-sections="off" creates no ResizeObserver; success detection unchanged', () => {
  const ok = (label: string, top: number) => {
    const el = section('unused', top, 50);
    el.removeAttribute('data-tm-section');
    el.setAttribute('data-tm-success', label);
    return el;
  };
  let mos: number;
  // jsdom's own MutationObserver, captured at collection time (an earlier test leaves a spy on window).
  const Real = window.MutationObserver;
  const setMO = (v: unknown) => Object.defineProperty(window, 'MutationObserver', { value: v, writable: true, configurable: true });
  beforeEach(() => {
    mos = 0;
    // defineProperty, not assignment: a spy installed by an earlier test may still own the property.
    setMO(
      class extends Real {
        constructor(cb: MutationCallback) {
          super(cb);
          mos++;
        }
      },
    );
  });
  afterEach(() => setMO(Real));

  it('sections off: RO 0, IO 1 observing only success elements, MO 1 with auto-detect / 0 without', () => {
    section('hero', 0, 300);
    const s1 = ok('inquiry', 100);
    mk(true, false);
    expect([FakeRO.all.length, FakeIO.all.length, mos]).toEqual([0, 1, 1]);
    expect([...io().observed]).toEqual([s1]);
    mk(false, false);
    expect([FakeRO.all.length, FakeIO.all.length, mos]).toEqual([0, 2, 1]);
  });

  it('sections on: unchanged — RO 1 observing exactly the section elements (not success elements)', () => {
    const a = section('hero', 0, 300);
    ok('inquiry', 100);
    mk(true, true);
    expect([FakeRO.all.length, FakeIO.all.length, mos]).toEqual([1, 1, 1]);
    expect([...FakeRO.all[0]!.observed]).toEqual([a]);
  });

  it('sections off: success fires once per label, also for an element rendered later (MO) and without IO', async () => {
    const first = ok('inquiry', 100);
    mk(true, false);
    intersect(first, true);
    const late = ok('booking', 200);
    await vi.advanceTimersByTimeAsync(CONSTANTS.metrics.MUTATION_DEBOUNCE_MS + 10);
    expect(io().observed.has(late)).toBe(true);
    intersect(late, true);
    intersect(first, true);
    expect(successes.map((x) => x[0])).toEqual(['inquiry', 'booking']);
    delete (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver;
    successes = [];
    mk(true, false);
    await frame();
    expect(successes.map((x) => x[0]).sort()).toEqual(['booking', 'inquiry']);
    expect(FakeRO.all.length).toBe(0);
  });

  it('sections off, host broke the observers: no throw, success still via the geometry path, stop() is safe', async () => {
    (window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
      constructor() {
        throw new Error('host broke IO');
      }
    };
    setMO(
      class {
        constructor() {
          throw new Error('host broke MO');
        }
      },
    );
    ok('inquiry', 100);
    let s!: Sections;
    expect(() => (s = mk(true, false))).not.toThrow();
    await frame();
    expect(successes.map((x) => x[0])).toEqual(['inquiry']);
    expect(() => s.stop()).not.toThrow();
    expect(FakeRO.all.length).toBe(0);
  });

  it('per page instance (stop + new createSections, as on SPA / bfcache): still no RO with sections off', () => {
    ok('inquiry', 100);
    const a = mk(true, false);
    a.stop();
    mk(true, false);
    expect([FakeRO.all.length, FakeIO.all.length, mos]).toEqual([0, 2, 2]);
    expect(FakeIO.all[0]!.disconnected).toBe(true);
  });
});

// F-1 minimal plan M (t1tw approval 2026-11-14, architect sdk-spa-inventory-f1-decision.md §8): an SPA-route page
// instance does not scan synchronously at the route change. Its first scan runs at the first animation frame after
// the route change, followed by measure() in the same callback; MO rescans wait for that frame; a manual scan() is
// applied at once; stop() cancels the pending frame. Other instances (initial, reload, bfcache, ignore off) still
// scan synchronously. No extra ledger, input signal or time transfer.
describe('F-1 plan M: an SPA instance scans at its first frame', () => {
  let rafQ: Map<number, FrameRequestCallback>;
  let rafCalls: number;
  let rafSeq: number;
  let cancelled: number[];
  const W = window as unknown as { requestAnimationFrame?: unknown; cancelAnimationFrame?: unknown };
  beforeEach(() => {
    rafQ = new Map();
    rafCalls = 0;
    rafSeq = 0;
    cancelled = [];
    W.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafCalls++;
      rafQ.set(++rafSeq, cb);
      return rafSeq;
    };
    W.cancelAnimationFrame = (id: number) => {
      cancelled.push(id);
      rafQ.delete(id);
    };
  });
  afterEach(() => {
    delete W.cancelAnimationFrame;
  });
  /** One animation frame: runs the callbacks queued before it (callbacks queued while it runs wait for the next). */
  const runFrame = () => {
    const q = [...rafQ.values()];
    rafQ.clear();
    for (const cb of q) cb(now);
  };
  function mkSpa(autoDetect = true, sections = true) {
    const s = createSections(window, () => now, now, true, true, {
      autoDetect,
      sections,
      spa: true,
      onSuccess: (el, label) => successes.push([label, el.getAttribute('data-tm-success') ?? '']),
    });
    made.push(s);
    return s;
  }
  const ids = (s: Sections, t = now) => s.read(t).map((x) => x.id);
  /** The previous route's DOM, still in the document when the route changes. */
  const oldRoute = () => [section('hero', 0, 300), section('late_offers', 400, 300)];
  const swap = (old: Element[]) => {
    for (const el of old) el.remove();
    return section('services', 0, 300);
  };

  it('M1 render in the same task as pushState: no id of the previous route in the new instance', () => {
    const old = oldRoute();
    const s = mkSpa();
    swap(old);
    runFrame();
    expect(ids(s)).toEqual(['services']);
    expect([...io().observed].map((el) => el.getAttribute('data-tm-section'))).toEqual(['services']);
  });

  it('M2 render in a microtask: no id of the previous route', async () => {
    const old = oldRoute();
    const s = mkSpa();
    await Promise.resolve().then(() => swap(old));
    runFrame();
    expect(ids(s)).toEqual(['services']);
  });

  it('M3 known limitation M-L1 (not a PASS): a render after the first frame leaves the previous ids in the inventory', async () => {
    const old = oldRoute();
    const s = mkSpa();
    runFrame(); // the old DOM is still there at the first frame
    await vi.advanceTimersByTimeAsync(50);
    swap(old);
    await vi.advanceTimersByTimeAsync(DEBOUNCE + 10); // MO rescan adds the new section, the old ids stay unseen
    expect(ids(s)).toEqual(['hero', 'late_offers', 'services']);
  });

  // M4 proves clock parity only under the SAME IO delivery (fake IO delivered at t=20 in both runs) and, without IO,
  // that the first frame's same-callback measure decides as the sync path's first rAF does. It is not evidence that
  // real browsers deliver IO at the same moment for both; that is measured in the browser (f1-m evidence) and the
  // possible one-frame difference is the next test.
  it.each([
    ['with IO, same delivery', true],
    ['without IO', false],
  ])('M4 commit-first (new DOM already there): clock parity with the synchronous scan (%s)', (_n, withIO) => {
    if (!withIO) delete (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver;
    const run = (spa: boolean) => {
      document.body.innerHTML = '';
      FakeIO.all = [];
      now = 0;
      const el = section('services', 100, 300);
      section('below', 3000, 300);
      const s = spa ? mkSpa() : mk();
      now = 16;
      runFrame();
      now = 20;
      if (withIO) intersect(el, true);
      now = 33;
      runFrame();
      now = 2000;
      const r = s.read(now);
      s.stop();
      return r;
    };
    const sync = run(false);
    expect(sync[0]).toMatchObject({ id: 'services', seen: true, first_ms: withIO ? 33 : 16 });
    expect(run(true)).toEqual(sync);
  });

  // Delivery difference (documented limit, not a PASS of "0 loss"): a sync instance observes at the route change, so a
  // browser may deliver its first IO callback before the first frame; the SPA instance observes inside the first
  // frame, so its first IO callback can only follow that frame. This is ONE example on a fake delivery schedule
  // (one frame later here); it is not a bound on real browsers. Real first_ms numbers: f1-m evidence README.
  it('M4b example on a fake delivery schedule: IO delivered before the first frame (sync only) → SPA meets later (limit)', () => {
    const run = (spa: boolean) => {
      document.body.innerHTML = '';
      FakeIO.all = [];
      now = 0;
      const el = section('services', 100, 300);
      const s = spa ? mkSpa() : mk();
      now = 5;
      if (io().observed.has(el)) intersect(el, true); // early delivery: only possible for an element already observed
      now = 16;
      runFrame();
      now = 20;
      if (!io().observed.has(el) || spa) intersect(el, true); // delivery after the first frame
      now = 33;
      runFrame();
      const r = s.read(2000)[0]!;
      s.stop();
      return r.first_ms;
    };
    expect([run(false), run(true)]).toEqual([16, 33]);
  });

  it('M5 instances ended before their first frame: sections [], frame cancelled, callback a no-op, no observer or timer left', () => {
    oldRoute();
    const a = mkSpa();
    const aFrame = [...rafQ.values()][0]!;
    a.close(5);
    a.stop();
    const b = mkSpa();
    b.stop();
    const c = mkSpa();
    expect(cancelled).toHaveLength(2);
    expect([a.read(5), b.read(5)]).toEqual([[], []]);
    expect(() => aFrame(now)).not.toThrow(); // a host without cancelAnimationFrame: the stale callback does nothing
    expect([a.read(5), b.read(5)]).toEqual([[], []]);
    expect([FakeIO.all[0]!.disconnected, FakeIO.all[0]!.observed.size, FakeIO.all[1]!.disconnected]).toEqual([true, 0, true]);
    c.stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(rafQ.size).toBe(0);
  });

  // t1tw review: pagehide (final snapshot) calls close() without stop(); a pending first frame must not run after it.
  it.each([
    ['with IO', true],
    ['without IO', false],
  ])('M5b close() alone before the first frame cancels it: the frame later scans nothing, observes nothing, fires no success (%s)', (_n, withIO) => {
    if (!withIO) delete (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver;
    oldRoute();
    const ok = section('unused', 100, 50);
    ok.removeAttribute('data-tm-section');
    ok.setAttribute('data-tm-success', 'inquiry');
    const s = mkSpa();
    const pending = [...rafQ.values()][0]!;
    s.close(5);
    expect(rafQ.size).toBe(0);
    pending(now); // even a host without cancelAnimationFrame: the stale callback does nothing
    runFrame();
    expect(s.read(5)).toEqual([]);
    expect(successes).toEqual([]);
    if (withIO) expect(io().observed.size).toBe(0);
  });

  it('M5c close() on a ready instance is unchanged (no frame cancelled, inventory kept)', () => {
    oldRoute();
    const s = mk();
    s.close(5);
    expect(cancelled).toEqual([]);
    expect(ids(s, 5)).toEqual(['hero', 'late_offers']);
  });

  it('M6 a manual scan() before the first frame applies the DOM at once and stays after the first frame', () => {
    oldRoute();
    const s = mkSpa();
    s.scan();
    expect(ids(s)).toEqual(['hero', 'late_offers']);
    runFrame();
    expect(ids(s)).toEqual(['hero', 'late_offers']);
  });

  it('M7 a short-lived section found by an MO rescan after the first frame stays seen:false (unchanged)', async () => {
    const s = mkSpa();
    runFrame();
    const brief = section('brief', 5000, 300);
    await vi.advanceTimersByTimeAsync(DEBOUNCE + 10);
    brief.remove();
    await vi.advanceTimersByTimeAsync(DEBOUNCE + 10);
    expect(s.read(now)).toEqual([{ id: 'brief', seen: false, vis_ms: 0, act_ms: 0, max_run_ms: 0, first_ms: null }]);
  });

  it('M8 a non-SPA instance still scans synchronously (inventory before any frame)', () => {
    oldRoute();
    const s = mk();
    expect(ids(s)).toEqual(['hero', 'late_offers']);
  });

  it('M9 without requestAnimationFrame the setTimeout(16) fallback keeps M1 and M5', async () => {
    delete W.requestAnimationFrame;
    delete W.cancelAnimationFrame;
    const old = oldRoute();
    const s = mkSpa();
    swap(old);
    await vi.advanceTimersByTimeAsync(16);
    expect(ids(s)).toEqual(['services']);
    s.stop();
    section('hero', 0, 300);
    const a = mkSpa();
    a.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(a.read(now)).toEqual([]);
  });

  it('M10 data-sections="off": the previous route success element does not fire; the new one does', () => {
    const okEl = (label: string) => {
      const el = section('unused', 100, 50);
      el.removeAttribute('data-tm-section');
      el.setAttribute('data-tm-success', label);
      return el;
    };
    const old = okEl('inquiry');
    const s = mkSpa(true, false);
    old.remove();
    const fresh = okEl('booking');
    runFrame();
    expect([...io().observed]).toEqual([fresh]);
    intersect(fresh, true);
    expect(successes.map((x) => x[0])).toEqual(['booking']);
    expect(s.read(now)).toEqual([]);
    s.stop();
    const a = mkSpa(true, false);
    a.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('M10 data-auto-detect="off": M1 and M5 hold', () => {
    const old = oldRoute();
    const s = mkSpa(false);
    swap(old);
    runFrame();
    expect(ids(s)).toEqual(['services']);
    const a = mkSpa(false);
    a.stop();
    expect(a.read(now)).toEqual([]);
    expect(rafQ.size).toBe(0);
  });

  it('M11 an MO debounce that expires before the first frame scans nothing; the first frame scans + measures once, no extra frame', async () => {
    const old = oldRoute();
    const s = mkSpa();
    old[0]!.setAttribute('data-tm-section', 'hero2'); // mutation → MO debounce armed
    window.dispatchEvent(new Event('scroll')); // a schedule() before the first frame queues no frame of its own
    await vi.advanceTimersByTimeAsync(DEBOUNCE + 10); // rAF held (background tab): the debounce expires first
    expect(ids(s)).toEqual([]);
    expect(io().observed.size).toBe(0);
    expect(rafCalls).toBe(1);
    const spies = old.map((el) => vi.spyOn(el, 'getBoundingClientRect'));
    runFrame();
    expect(ids(s)).toEqual(['hero2', 'late_offers']);
    expect(rafCalls).toBe(1); // scan inside the first frame queued no second frame
    expect(rafQ.size).toBe(0);
    expect(spies.map((x) => x.mock.calls.length)).toEqual([0, 0]); // the same-callback measure reads geometry only for IO-overlapping elements
  });
});
