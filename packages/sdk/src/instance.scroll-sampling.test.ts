// Scroll geometry sampling (metrics_version 2, SDK 0.2.0, SCROLL_SAMPLE_MS = 100 ms; approved 2026-11-15).
// The page-start read is unchanged. After it, the first eligible scroll of a page reads the complete tuple
// (scrollY, innerHeight, scrollHeight) and later scrolls read it only when at least SCROLL_SAMPLE_MS passed since
// the last successful read, measured on the input timestamp the handler already took. Leading edge only: no
// timer, trailing or final read. Accepted loss: a peak between two samples and a skipped final position are never
// recorded, however long the visitor stays there.
// Everything else the handler does (live ignore / visibility / focus reads, both clocks, page and section input,
// session touch, revocation check) still runs for every eligible event, in the same order.
// instance.test.ts is kept as it was: its every-event maximum case still passes only because its peak is the first
// scroll. The SDK 0.1.0 behaviour (a read on every eligible scroll) is recorded below as FROZEN_TRACE.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configFromObject } from './config.ts';
import { createInstance, type Instance } from './instance.ts';

const KEY = 'pk_AbCdEfGhIjKlMnOpQrStUvWx';
const SID = '00000000-0000-4000-8000-000000000100';
const API = 'http://api.localhost:5101';
const T0 = 1_763_000_000_000;
const NS = `tm_${SID}_`;
const TUPLE = ['scrollY', 'innerHeight', 'scrollHeight'];

type Ev = { type: string; page: string; path: string; seq: number; props: Record<string, unknown> };
let bodies: { events: Ev[] }[];
let fetchMock: ReturnType<typeof vi.fn>;
/** Performance clock handed to the SDK (input timestamps, durations). */
let mono: number;
/** Wall clock handed to the SDK (event ts, session). */
let wall: number;
/** window.scrollY. Viewport 800, document 4000: y 0 → 20 %, 400 → 30, 1200 → 50, 2000 → 70, 2940 → 93. */
let y: number;
let focus: boolean;
let vis: 'visible' | 'hidden';
/** Every geometry getter call, in order. */
let geo: string[];
/** Runs inside a geometry getter (host getter that throws or calls back into the SDK). */
let onGet: ((name: string) => void) | null;
/** When set: ordered log of every clock, storage, visibility, focus, geometry and timer call. */
let trace: string[] | null;
const created: Instance[] = [];

function make(cfg: Record<string, unknown> = {}): Instance {
  const r = configFromObject({ key: KEY, storageId: SID, api: API, ...cfg }, window.location.origin);
  const i = createInstance(r, {
    win: window,
    fetch: fetchMock as unknown as typeof fetch,
    now: () => (trace?.push(`now=${wall - T0}`), wall),
    mono: () => (trace?.push(`mono=${mono}`), mono),
    sdk: '0.2.0',
  });
  created.push(i);
  return i;
}
async function settle() {
  await vi.advanceTimersByTimeAsync(5_000);
}
/** Granted, pageview delivered, first section frame done. The page started at mono 0 with y 0 (20 %). */
async function granted(cfg: Record<string, unknown> = {}): Promise<Instance> {
  const i = make(cfg);
  i.consent('granted');
  await settle();
  return i;
}
const fire = (type: string) => window.dispatchEvent(new Event(type));
/** One scroll event at input time `at` with the window at `to`; returns the geometry getters it called. */
function scroll(at: number, to: number): string[] {
  mono = at;
  y = to;
  const n = geo.length;
  fire('scroll');
  return geo.slice(n);
}
/** Complete geometry reads so far (page-start reads included). */
const reads = () => geo.filter((g) => g === 'scrollY').length;
const sent = () => bodies.flatMap((b) => b.events);
const engagements = () => sent().filter((e) => e.type === 'engagement');
const pcts = () => engagements().map((e) => e.props.scroll_pct);
const keys = () => Object.keys(window.localStorage).filter((k) => k.startsWith(NS));
const geometry = (name: string, value: () => number) => ({
  configurable: true,
  get() {
    geo.push(name);
    trace?.push(`geo:${name}`);
    onGet?.(name);
    return value();
  },
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  mono = 0;
  wall = T0;
  y = 0;
  focus = true;
  vis = 'visible';
  geo = [];
  onGet = null;
  trace = null;
  bodies = [];
  fetchMock = vi.fn((_url: string, init: RequestInit) => {
    trace?.push('fetch');
    bodies.push(JSON.parse(init.body as string) as { events: Ev[] });
    return Promise.resolve(new Response('{"accepted":1,"rejected":[]}', { status: 202 }));
  });
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  Object.defineProperty(navigator, 'globalPrivacyControl', { value: undefined, configurable: true });
  Object.defineProperty(navigator, 'doNotTrack', { value: null, configurable: true });
  Object.defineProperty(document, 'referrer', { value: '', configurable: true });
  Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (trace?.push('vis'), vis) });
  vi.spyOn(document, 'hasFocus').mockImplementation(() => (trace?.push('focus'), focus));
  Object.defineProperty(window, 'scrollY', geometry('scrollY', () => y));
  Object.defineProperty(window, 'innerHeight', geometry('innerHeight', () => 800));
  Object.defineProperty(document.documentElement, 'scrollHeight', geometry('scrollHeight', () => 4000));
  // Frames run on the fake timer, so no section measurement happens inside a synchronous scroll dispatch.
  const w = window as unknown as { requestAnimationFrame: unknown; cancelAnimationFrame: unknown };
  w.requestAnimationFrame = (cb: () => void) => setTimeout(cb, 16);
  w.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
});
afterEach(() => {
  onGet = null;
  trace = null;
  for (const i of created.splice(0)) i.consent('denied'); // detach listeners left on the shared jsdom window
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('sampling rule', () => {
  it('1. the page-start read is unchanged and does not use up the first scroll: a scroll at the same instant reads', async () => {
    const i = make();
    i.consent('granted');
    expect(reads()).toBe(1);
    expect(geo.slice(geo.indexOf('scrollY'), geo.indexOf('scrollY') + 3)).toEqual(TUPLE);
    expect(scroll(0, 2000)).toEqual(TUPLE); // getter order: scrollY, innerHeight, scrollHeight
    fire('pagehide');
    await settle();
    expect(pcts()).toEqual([70]);
  });

  it('2. boundary: 99.999 ms after a sample is skipped, exactly 100 ms reads; the interval runs from the last successful read', async () => {
    await granted();
    expect(scroll(1000, 0)).toEqual(TUPLE);
    expect(scroll(1099.999, 2000)).toEqual([]);
    expect(scroll(1100, 1200)).toEqual(TUPLE);
    expect(scroll(1199.999, 2000)).toEqual([]);
    expect(scroll(1200, 0)).toEqual(TUPLE);
    fire('pagehide');
    await settle();
    expect(pcts()).toEqual([50]); // the two visits to y 2000 (70 %) fell between samples
  });

  it('3. accepted loss, transient peak: scroll t=0 y=0, t=25 y=2000, t=50 y=0, pagehide t=60 → 20 (every-event maximum was 70)', async () => {
    const i = make();
    i.consent('granted');
    expect(scroll(0, 0)).toEqual(TUPLE);
    expect(scroll(25, 2000)).toEqual([]);
    expect(scroll(50, 0)).toEqual([]);
    mono = 60;
    fire('pagehide');
    await settle();
    expect(pcts()).toEqual([20]);
  });

  it('4. accepted loss, stationary final position: no heartbeat, focus, visibility, route or pagehide reads it later', async () => {
    await granted();
    expect(scroll(0, 0)).toEqual(TUPLE);
    expect(scroll(25, 2000)).toEqual([]); // the visitor now stays at y 2000 (70 %) and never scrolls again
    expect(reads()).toBe(2);
    for (let k = 1; k <= 10; k++) {
      mono = k * 60_000 - 1000;
      wall = T0 + mono;
      fire('pointerdown');
      fire('blur');
      fire('focus');
      await vi.advanceTimersByTimeAsync(60_000); // one heartbeat snapshot per minute
    }
    vis = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    vis = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(reads()).toBe(2);
    window.history.pushState(null, '', '/next'); // final snapshot of "/", then the new page's own start read
    expect(reads()).toBe(3);
    fire('pagehide');
    await settle();
    expect(reads()).toBe(3);
    const of = (path: string) => engagements().filter((e) => e.path === path).map((e) => e.props.scroll_pct);
    expect(of('/')).toEqual(Array.from({ length: 12 }, () => 20)); // 10 heartbeats, hidden, final
    expect(of('/next')).toEqual([70]); // only a new page's start read sees the position
  });

  it('5. 300 scrolls at 60 Hz over 5 s: 50 event reads (every-event: 300); the last sampled position is reported', async () => {
    await granted();
    let tuples = 0;
    for (let k = 0; k < 300; k++) {
      const got = scroll((k * 1000) / 60, 10 * k);
      expect(got.length === 0 || got.join() === TUPLE.join()).toBe(true);
      tuples += got.length / 3;
    }
    expect(tuples).toBe(50);
    expect(reads()).toBe(51);
    mono = 5000;
    fire('pagehide');
    await settle();
    expect(pcts()).toEqual([93]); // sampled at k = 294 (y 2940); the every-event maximum was 94 (k = 299)
  });
});

describe('clock anomalies read (fail open)', () => {
  it('6. a backward clock reads and becomes the new reference', async () => {
    await granted();
    expect(scroll(1000, 0)).toEqual(TUPLE);
    expect(scroll(900, 0)).toEqual(TUPLE);
    expect(scroll(950, 0)).toEqual([]);
    expect(scroll(1000, 0)).toEqual(TUPLE);
  });

  it.each([NaN, Infinity, -Infinity])('7. input clock %s reads and leaves no reference: the next finite event reads, then sampling resumes', async (odd) => {
    await granted();
    expect(scroll(1000, 0)).toEqual(TUPLE);
    expect(scroll(odd, 0)).toEqual(TUPLE);
    expect(scroll(1001, 0)).toEqual(TUPLE);
    expect(scroll(1051, 0)).toEqual([]);
    expect(scroll(1101, 0)).toEqual(TUPLE);
  });
});

describe('getter failure and re-entry', () => {
  it.each(TUPLE)('8. a throwing %s getter does not use up the sample slot and never reaches the host', async (name) => {
    await granted();
    expect(scroll(1000, 0)).toEqual(TUPLE);
    onGet = (n) => {
      if (n === name) throw new Error('host getter');
    };
    expect(() => scroll(1100, 2000)).not.toThrow();
    onGet = null;
    expect(scroll(1101, 1200)).toEqual(TUPLE);
    expect(scroll(1150, 2000)).toEqual([]);
    fire('pagehide');
    await settle();
    expect(pcts()).toEqual([50]);
  });

  it('9. ignore(true) from inside a getter, then ignore(false) on the same page: the sample time is kept (no reset)', async () => {
    const i = await granted();
    expect(scroll(1000, 0)).toEqual(TUPLE);
    onGet = (n) => {
      if (n !== 'scrollY') return;
      onGet = null;
      i.ignore(true);
    };
    expect(scroll(1100, 1200)).toEqual(TUPLE);
    i.ignore(false); // the pageview was delivered: the same page continues
    expect(scroll(1150, 2000)).toEqual([]);
    expect(scroll(1200, 0)).toEqual(TUPLE);
    fire('pagehide');
    await settle();
    expect(sent().filter((e) => e.type === 'pageview')).toHaveLength(1);
    expect(pcts()).toEqual([50]);
  });

  it('10. a scroll rejected by the live ignore gate neither reads nor moves the sample time', async () => {
    const i = await granted();
    expect(scroll(1000, 0)).toEqual(TUPLE);
    i.ignore(true);
    expect(scroll(1090, 2000)).toEqual([]);
    i.ignore(false);
    expect(scroll(1100, 1200)).toEqual(TUPLE); // 100 ms after 1000; 1090 did not count
    expect(scroll(1150, 2000)).toEqual([]);
    fire('pagehide');
    await settle();
    expect(pcts()).toEqual([50]);
  });

  it.each([
    ['a route change', true, () => window.history.pushState(null, '', '/next')],
    ['ignore off starting a new page (its pageview never left)', false, (i: Instance) => (i.ignore(true), i.ignore(false))],
  ])('11. %s from inside a getter: the old page’s sample time is not installed in the new page', async (_n, delivered, act) => {
    const i = make();
    i.consent('granted');
    if (delivered) await settle();
    expect(scroll(1000, 0)).toEqual(TUPLE);
    onGet = (n) => {
      if (n !== 'scrollY') return;
      onGet = null;
      act(i);
    };
    const during = scroll(1100, 0);
    expect(during.filter((g) => g === 'scrollY')).toHaveLength(2); // this event's read + the new page's start read
    expect(scroll(1150, 0)).toEqual(TUPLE); // first scroll of the new page
    expect(scroll(1200, 0)).toEqual([]);
    expect(scroll(1250, 0)).toEqual(TUPLE);
  });

  it('12. consent denied from inside a getter: nothing reaches the host, nothing is sent or stored; a later grant starts fresh', async () => {
    const i = await granted();
    expect(scroll(1000, 0)).toEqual(TUPLE);
    onGet = (n) => {
      if (n !== 'scrollY') return;
      onGet = null;
      i.consent('denied');
    };
    expect(() => scroll(1100, 2000)).not.toThrow();
    expect(i.state()).toBe('denied');
    const n = fetchMock.mock.calls.length;
    expect(scroll(1150, 2000)).toEqual([]);
    await settle();
    expect(fetchMock.mock.calls.length).toBe(n);
    expect(keys()).toEqual([]);
    i.consent('granted');
    expect(scroll(1160, 2000)).toEqual(TUPLE);
    expect(scroll(1200, 0)).toEqual([]);
  });
});

describe('a new page instance starts with no sample', () => {
  it.each([
    ['SPA route', true, () => window.history.pushState(null, '', '/next')],
    ['bfcache restore', true, () => window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))],
    ['ignore off starting a new page', false, (i: Instance) => (i.ignore(true), i.ignore(false))],
    ['deny then grant', true, (i: Instance) => (i.consent('denied'), i.consent('granted'))],
  ])('13. %s: its first scroll reads although the old page sampled 20 ms earlier', async (_n, delivered, act) => {
    const i = make();
    i.consent('granted');
    if (delivered) await settle();
    expect(scroll(1000, 0)).toEqual(TUPLE);
    mono = 1010;
    const before = reads();
    act(i);
    expect(reads()).toBe(before + 1); // the new page's start read
    expect(scroll(1020, 0)).toEqual(TUPLE);
    expect(scroll(1060, 0)).toEqual([]);
    expect(scroll(1120, 0)).toEqual(TUPLE);
  });
});

// Ordered log of SDK 0.1.0 (instance.ts sha256 9a1fa477…, a read on every eligible scroll) for the script in
// case 14, recorded by running this file against that source before the sampler was written. Historical
// reference: never edited to fit a later implementation.
const FROZEN_TRACE: readonly string[] = [
  '# pointerdown@0', 'get:ignore', 'mono=0', 'mono=0', 'vis', 'get:ignore', 'focus', 'setTimeout:16', 'now=0', 'get:sess', 'get:anon', 'set:sess',
  '# scroll@950 sampled', 'get:ignore', 'mono=950', 'geo:scrollY', 'geo:innerHeight', 'geo:scrollHeight', 'mono=950', 'vis', 'get:ignore', 'focus',
  '# scroll@1000 skipped', 'get:ignore', 'mono=1000', 'geo:scrollY', 'geo:innerHeight', 'geo:scrollHeight', 'mono=1000', 'vis', 'get:ignore', 'focus', 'now=1000', 'get:sess', 'get:anon', 'set:sess',
  '# scroll@1050 sampled', 'get:ignore', 'mono=1050', 'geo:scrollY', 'geo:innerHeight', 'geo:scrollHeight', 'mono=1050', 'vis', 'get:ignore', 'focus',
  '# pagehide@1060', 'mono=1060', 'get:anon', 'get:ignore', 'now=1060', 'get:sess', 'get:anon', 'set:sess', 'get:anon', 'setTimeout:1000', 'clearTimeout', 'get:anon', 'now=1060', 'get:anon', 'fetch',
];
const FROZEN_FINAL = { active_ms: 1060, visible_ms: 1060, scroll_pct: 70, final: true, sections: [] as unknown[] };

describe('a skipped scroll still does everything else, in the same order', () => {
  it('14. clocks, storage, visibility, focus and timers equal the SDK 0.1.0 trace; only the skipped event’s three getters are gone', async () => {
    await granted();
    const key = (k: string) => (k.startsWith(NS) ? k.slice(NS.length) : 'other');
    const get = Storage.prototype.getItem;
    const set = Storage.prototype.setItem;
    const remove = Storage.prototype.removeItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
      trace?.push(`get:${key(k)}`);
      return get.call(this, k);
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      trace?.push(`set:${key(k)}`);
      set.call(this, k, v);
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, k: string) {
      trace?.push(`remove:${key(k)}`);
      remove.call(this, k);
    });
    const st = globalThis.setTimeout;
    const ct = globalThis.clearTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((f: () => void, ms?: number) => {
      trace?.push(`setTimeout:${String(ms)}`);
      return st(f, ms);
    }) as unknown as typeof setTimeout);
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((id: ReturnType<typeof setTimeout>) => {
      trace?.push('clearTimeout');
      ct(id);
    }) as unknown as typeof clearTimeout);

    const log: string[] = (trace = []);
    const step = (label: string, at: number, f: () => void) => {
      log.push(`# ${label}`);
      mono = at;
      wall = T0 + at;
      f();
    };
    step('pointerdown@0', 0, () => fire('pointerdown')); // session touch at 0
    step('scroll@950 sampled', 950, () => scroll(950, 1200)); // 50 %
    step('scroll@1000 skipped', 1000, () => scroll(1000, 2000)); // 70 %, not read; session touch due (1000 ms)
    step('scroll@1050 sampled', 1050, () => scroll(1050, 400)); // 30 %
    step('pagehide@1060', 1060, () => fire('pagehide'));
    trace = null;
    await settle();

    const SKIPPED = '# scroll@1000 skipped';
    let at = '';
    const expected = FROZEN_TRACE.filter((e) => {
      if (e.startsWith('# ')) at = e;
      return !(at === SKIPPED && e.startsWith('geo:'));
    });
    expect(FROZEN_TRACE.length - expected.length).toBe(3);
    expect(log).toEqual(expected);
    // The skipped event read the wall clock and wrote the session record, like every other input.
    expect((JSON.parse(window.localStorage.getItem(`${NS}sess`)!) as { last_activity_at: number }).last_activity_at).toBe(T0 + 1000);
    expect(FROZEN_FINAL.scroll_pct).toBe(70);
    expect(engagements().map((e) => e.props)).toEqual([{ ...FROZEN_FINAL, scroll_pct: 50 }]);
  });

  it('15. a skipped scroll is input for page and section active time', async () => {
    const el = document.createElement('div');
    el.setAttribute('data-tm-section', 'hero');
    el.getBoundingClientRect = () => ({ top: 0, bottom: 400, height: 400, left: 0, right: 1, width: 1, x: 0, y: 0, toJSON() {} }) as DOMRect;
    document.body.appendChild(el);
    try {
      const i = make();
      i.consent('granted');
      await vi.advanceTimersByTimeAsync(20);
      expect(scroll(29_000, 0)).toEqual(TUPLE);
      expect(scroll(29_099, 0)).toEqual([]);
      mono = 100_000;
      fire('pagehide');
      await settle();
      const p = engagements()[0]!.props as { active_ms: number; sections: { id: string; act_ms: number }[] };
      expect(p.active_ms).toBe(59_099); // idle cut-off counted from the skipped event, not from 29 000
      expect(p.sections.map((s) => [s.id, s.act_ms])).toEqual([['hero', 59_099]]);
    } finally {
      el.remove();
    }
  });

  it('16. visitor id withdrawn by another tab: a skipped scroll with the session touch due closes this tab; nothing written', async () => {
    const i = await granted();
    mono = 0;
    fire('pointerdown');
    expect(scroll(950, 0)).toEqual(TUPLE);
    window.localStorage.removeItem(`${NS}anon`); // silently, no storage event
    window.localStorage.removeItem(`${NS}sess`);
    expect(scroll(1000, 2000)).toEqual([]);
    expect(i.state()).toBe('denied');
    expect(keys()).toEqual([]);
  });

  it('17. focus lost without an event: a skipped scroll re-reads hasFocus() and active time stops there', async () => {
    await granted();
    expect(scroll(1000, 0)).toEqual(TUPLE);
    focus = false;
    expect(scroll(1050, 0)).toEqual([]);
    mono = 10_000;
    fire('pagehide');
    await settle();
    expect(engagements()[0]!.props).toMatchObject({ active_ms: 1050, visible_ms: 10_000 });
  });

  it('18. ignore set by another tab without an event: the next scroll is rejected by the live gate (not input, no read)', async () => {
    await granted();
    expect(scroll(1000, 0)).toEqual(TUPLE);
    window.localStorage.setItem(`${NS}ignore`, '1');
    expect(scroll(1050, 2000)).toEqual([]);
    window.localStorage.removeItem(`${NS}ignore`);
    mono = 100_000;
    fire('pagehide');
    await settle();
    expect(engagements()[0]!.props).toMatchObject({ active_ms: 31_000, scroll_pct: 20 });
  });
});
