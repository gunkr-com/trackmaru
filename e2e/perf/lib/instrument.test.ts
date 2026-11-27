/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it } from 'vitest';
import { installPerfInstrument, KINDS, type PerfSnapshot } from './instrument.ts';
import { SDK_MARKER, sdkListen, sdkObserver, sdkRaf, sdkTimeout, sdkUnlisten } from './testing-fake-sdk.ts';

// Fake browser globals: a controllable clock and synchronous dispatch so durations are exact.
function fakeWindow(opts: { longtask?: boolean } = {}) {
  let t = 0;
  const raf: Array<(ts: number) => void> = [];
  const timers: Array<{ fn: (...a: any[]) => void; args: any[] }> = [];
  const observers: any[] = [];
  class EventTarget {
    l = new Map<string, Array<{ fn: any; capture: boolean }>>();
    addEventListener(type: string, fn: any, o?: any) {
      const capture = typeof o === 'boolean' ? o : !!o?.capture;
      const a = this.l.get(type) ?? [];
      if (!a.some((x) => x.fn === fn && x.capture === capture)) a.push({ fn, capture });
      this.l.set(type, a);
    }
    removeEventListener(type: string, fn: any, o?: any) {
      const capture = typeof o === 'boolean' ? o : !!o?.capture;
      this.l.set(type, (this.l.get(type) ?? []).filter((x) => !(x.fn === fn && x.capture === capture)));
    }
    dispatch(type: string, ev: any = {}) {
      for (const { fn } of [...(this.l.get(type) ?? [])]) {
        if (typeof fn === 'function') fn.call(this, ev);
        else fn.handleEvent(ev);
      }
    }
  }
  const mkObs = (name: string) =>
    class {
      cb: any;
      kind = name;
      constructor(cb: any) {
        this.cb = cb;
        observers.push(this);
      }
      observe() {}
      disconnect() {}
      fire(entries: any[] = []) {
        this.cb(entries, this);
      }
    };
  const lt: any[] = [];
  class PerformanceObserver {
    static supportedEntryTypes = opts.longtask ? ['longtask', 'mark'] : ['mark'];
    cb: any;
    constructor(cb: any) {
      this.cb = cb;
      lt.push(this);
    }
    observe() {}
  }
  const w: any = {
    performance: { now: () => t },
    EventTarget,
    IntersectionObserver: mkObs('io'),
    ResizeObserver: mkObs('ro'),
    MutationObserver: mkObs('mo'),
    PerformanceObserver,
    requestAnimationFrame: (cb: any) => raf.push(cb),
    setTimeout: (fn: any, _ms?: number, ...args: any[]) => (typeof fn === 'function' ? timers.push({ fn, args }) : -1),
    setInterval: (fn: any, _ms?: number, ...args: any[]) => timers.push({ fn, args }),
  };
  return {
    w,
    tick: (ms: number) => (t += ms),
    now: () => t,
    flushRaf: () => raf.splice(0).forEach((cb) => cb(t)),
    runTimers: () => timers.splice(0).forEach(({ fn, args }) => fn(...args)),
    observers,
    emitLongTask: (start: number, duration: number) => lt.forEach((o) => o.cb({ getEntries: () => [{ startTime: start, duration }] })),
  };
}

const decode = (s: PerfSnapshot) => {
  const out: Array<{ t0: number; t1: number; kind: string; sdk: boolean }> = [];
  for (let i = 0; i < s.callbacks.length; i += 4) out.push({ t0: s.callbacks[i]!, t1: s.callbacks[i + 1]!, kind: KINDS[s.callbacks[i + 2]!]!, sdk: s.callbacks[i + 3] === 1 });
  return out;
};

let f: ReturnType<typeof fakeWindow>;
let api: ReturnType<typeof installPerfInstrument>;
beforeEach(() => {
  f = fakeWindow();
  api = installPerfInstrument(f.w, { marker: SDK_MARKER });
});

describe('attribution at registration', () => {
  it('a listener registered from the SDK file is timed as SDK; one registered elsewhere as host', () => {
    const el = new f.w.EventTarget();
    sdkListen(el, 'click', () => f.tick(3));
    el.addEventListener('click', () => f.tick(5));
    el.dispatch('click');
    const cbs = decode(api.snapshot());
    expect(cbs.map((c) => [c.kind, c.sdk, c.t1 - c.t0])).toEqual([
      ['event', true, 3],
      ['event', false, 5],
    ]);
    expect(api.snapshot().regs).toMatchObject({ sdk: { event: 1 }, host: { event: 1 } });
  });

  it('anything registered while an SDK callback runs is SDK (depth rule), even from host-file code; it runs later as its own callback', () => {
    const el = new f.w.EventTarget();
    const hostHelper = () => f.w.setTimeout(() => f.tick(7), 0); // host file, but called inside an SDK callback
    sdkListen(el, 'scroll', () => {
      f.tick(1);
      hostHelper();
    });
    el.dispatch('scroll');
    f.runTimers();
    const cbs = decode(api.snapshot());
    expect(cbs.map((c) => [c.kind, c.sdk, c.t1 - c.t0])).toEqual([
      ['event', true, 1],
      ['timeout', true, 7],
    ]);
  });
});

describe('nesting (parent §9-4: depth 0→1 only)', () => {
  it('an SDK callback that synchronously runs another SDK callback is timed once (outer) and the inner is only counted', () => {
    const a = new f.w.EventTarget();
    const b = new f.w.EventTarget();
    sdkListen(b, 'inner', () => f.tick(2));
    sdkListen(a, 'outer', () => {
      f.tick(1);
      b.dispatch('inner');
      f.tick(1);
    });
    a.dispatch('outer');
    const s = api.snapshot();
    const cbs = decode(s).filter((c) => c.sdk);
    expect(cbs).toHaveLength(1);
    expect(cbs[0]!.t1 - cbs[0]!.t0).toBe(4); // includes the inner 2 ms exactly once
    expect(s.nested.sdk).toBe(1);
  });

  it('an SDK callback that throws still closes its interval and resets depth', () => {
    const el = new f.w.EventTarget();
    sdkListen(el, 'x', () => {
      f.tick(2);
      throw new Error('boom');
    });
    expect(() => el.dispatch('x')).toThrow('boom');
    sdkListen(el, 'y', () => f.tick(1));
    el.dispatch('y');
    const cbs = decode(api.snapshot()).filter((c) => c.sdk);
    expect(cbs.map((c) => c.t1 - c.t0)).toEqual([2, 1]);
    expect(api.snapshot().nested.sdk).toBe(0);
  });

  it('host callbacks are timed with the same wrapper (A baseline / wrapper cost), and an SDK callback inside a host callback is still an outer SDK callback', () => {
    const el = new f.w.EventTarget();
    const inner = new f.w.EventTarget();
    sdkListen(inner, 'go', () => f.tick(2));
    el.addEventListener('host', () => {
      f.tick(1);
      inner.dispatch('go');
    });
    el.dispatch('host');
    const cbs = decode(api.snapshot());
    expect(cbs.map((c) => [c.sdk, c.t1 - c.t0])).toEqual([
      [true, 2],
      [false, 3],
    ]);
  });
});

describe('wrapped APIs keep their behaviour', () => {
  it('removeEventListener removes the wrapped listener (per capture flag)', () => {
    const el = new f.w.EventTarget();
    let n = 0;
    const fn = () => n++;
    sdkListen(el, 'c', fn, true);
    sdkListen(el, 'c', fn, false);
    sdkUnlisten(el, 'c', fn, { capture: true });
    el.dispatch('c');
    expect(n).toBe(1);
    sdkUnlisten(el, 'c', fn);
    el.dispatch('c');
    expect(n).toBe(1);
  });

  it('listener objects with handleEvent are supported and keep this', () => {
    const el = new f.w.EventTarget();
    const obj = {
      seen: 0,
      handleEvent() {
        this.seen++;
        f.tick(1);
      },
    };
    sdkListen(el, 'h', obj);
    el.dispatch('h');
    expect(obj.seen).toBe(1);
    expect(decode(api.snapshot())[0]).toMatchObject({ sdk: true, kind: 'event' });
  });

  it('observers: SDK-constructed IO/RO/MO callbacks are timed with their kind and stay instances of the original class', () => {
    const OrigIO = f.observers.constructor; // placeholder to keep the original reference shape
    void OrigIO;
    const io = sdkObserver(f.w.IntersectionObserver, () => f.tick(1));
    const mo = sdkObserver(f.w.MutationObserver, () => f.tick(2));
    const ro = new f.w.ResizeObserver(() => f.tick(4)); // host
    expect(io).toBeInstanceOf(f.w.IntersectionObserver);
    for (const o of f.observers) o.fire([]);
    expect(decode(api.snapshot()).map((c) => [c.kind, c.sdk, c.t1 - c.t0])).toEqual([
      ['io', true, 1],
      ['mo', true, 2],
      ['ro', false, 4],
    ]);
    void mo;
    void ro;
  });

  it('rAF and timers pass arguments; string setTimeout passes through unwrapped', () => {
    let got: unknown[] = [];
    sdkRaf(f.w, (ts: number) => (got = [ts]));
    f.tick(10);
    f.flushRaf();
    expect(got).toEqual([10]);
    sdkTimeout(f.w, (a: number, b: number) => (got = [a, b]), 0, 1, 2);
    f.runTimers();
    expect(got).toEqual([1, 2]);
    expect(f.w.setTimeout('1+1', 0)).toBe(-1);
    expect(decode(api.snapshot()).map((c) => c.kind)).toEqual(['raf', 'timeout']);
  });
});

describe('marks, long tasks, install', () => {
  it('mark(name) records the page clock', () => {
    f.tick(42);
    api.mark('consent');
    expect(api.snapshot().marks).toEqual({ consent: 42 });
  });

  it('long tasks are collected only when supportedEntryTypes lists longtask', () => {
    expect(api.snapshot().longtaskSupported).toBe(false);
    const g = fakeWindow({ longtask: true });
    const a2 = installPerfInstrument(g.w, { marker: SDK_MARKER });
    g.emitLongTask(100, 60);
    expect(a2.snapshot()).toMatchObject({ longtaskSupported: true, longtasks: [100, 60] });
  });

  it('installing twice does not double-wrap', () => {
    const again = installPerfInstrument(f.w, { marker: SDK_MARKER });
    expect(again).toBe(api);
    const el = new f.w.EventTarget();
    sdkListen(el, 'z', () => f.tick(1));
    el.dispatch('z');
    expect(decode(api.snapshot())).toHaveLength(1);
  });
});
