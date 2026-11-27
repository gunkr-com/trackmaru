// M2-10 in-page instrument (ADR-016, harness §3/§9/§10). Installed with Playwright addInitScript BEFORE any page
// script, so it must be self-contained: no imports and no references outside the function body.
//
// Rules
// - Wraps EventTarget add/removeEventListener, Intersection/Resize/MutationObserver callbacks, requestAnimationFrame,
//   setTimeout, setInterval. Promise reactions / microtasks are NOT wrapped (stated measurement limit).
// - Owner is fixed at registration: SDK if an SDK callback is running (depth > 0) or the stack contains `marker`
//   ('/s/v1/tm.js' in the real harness); otherwise host.
// - Time is taken only on the depth 0→1 transition of each owner (outermost callback). Nested callbacks of the same
//   owner are only counted (`nested`). A callback scheduled from inside another one runs later as its own callback.
// - Host callbacks get the same wrapper (mode A baseline, wrapper cost); the wrapper cost is never subtracted.
// - Raw data only: [t0, t1, kindIndex, owner(1 = sdk)] per outer callback. Ranges, sums and maxima are computed in
//   Node (analyze.ts), so window-only (#1) and consent→window-end (#2/#3) use the same records.
/* eslint-disable @typescript-eslint/no-explicit-any */

export const KINDS = ['event', 'io', 'ro', 'mo', 'raf', 'timeout', 'interval'] as const;
export type Kind = (typeof KINDS)[number];

export interface PerfSnapshot {
  v: 1;
  callbacks: number[];
  nested: { sdk: number; host: number };
  regs: { sdk: Partial<Record<Kind, number>>; host: Partial<Record<Kind, number>> };
  marks: Record<string, number>;
  longtaskSupported: boolean;
  longtasks: number[]; // flat [startTime, duration, ...]
}

export interface PerfApi {
  mark(name: string): void;
  snapshot(): PerfSnapshot;
}

export function installPerfInstrument(w: any, cfg: { marker: string }): PerfApi {
  if (w.__tmPerf) return w.__tmPerf as PerfApi;
  const kinds = ['event', 'io', 'ro', 'mo', 'raf', 'timeout', 'interval'];
  const now = (): number => w.performance.now();
  const callbacks: number[] = [];
  const depth = [0, 0]; // [host, sdk]
  const nested = { sdk: 0, host: 0 };
  const regs: { sdk: Record<string, number>; host: Record<string, number> } = { sdk: {}, host: {} };
  const marks: Record<string, number> = {};
  const longtasks: number[] = [];

  const ownerNow = (): number => (depth[1]! > 0 || String(new Error().stack).includes(cfg.marker) ? 1 : 0);
  const register = (kind: number): number => {
    const owner = ownerNow();
    const r = owner === 1 ? regs.sdk : regs.host;
    const k = kinds[kind]!;
    r[k] = (r[k] ?? 0) + 1;
    return owner;
  };
  const wrap = (kind: number, owner: number, fn: (...a: any[]) => any) =>
    function (this: any, ...args: any[]) {
      if (depth[owner]! > 0) {
        depth[owner]!++;
        if (owner === 1) nested.sdk++;
        else nested.host++;
        try {
          return fn.apply(this, args);
        } finally {
          depth[owner]!--;
        }
      }
      depth[owner] = 1;
      const t0 = now();
      try {
        return fn.apply(this, args);
      } finally {
        callbacks.push(t0, now(), kind, owner);
        depth[owner] = 0;
      }
    };

  // EventTarget: keep original ↔ wrapper per (type, capture) so removeEventListener keeps working.
  const ET = w.EventTarget.prototype;
  const origAdd = ET.addEventListener;
  const origRemove = ET.removeEventListener;
  const table = new WeakMap<object, Map<string, any>>();
  const keyOf = (type: string, o: any) => `${type}|${typeof o === 'boolean' ? o : !!(o && o.capture)}`;
  ET.addEventListener = function (this: any, type: string, listener: any, options?: any) {
    if (!listener || (typeof listener !== 'function' && typeof listener.handleEvent !== 'function')) return origAdd.call(this, type, listener, options);
    const key = keyOf(type, options);
    let m = table.get(listener);
    if (!m) table.set(listener, (m = new Map()));
    let wrapped = m.get(key);
    if (!wrapped) {
      const owner = register(0);
      const call = typeof listener === 'function' ? listener : function (this: any, ev: any) { return listener.handleEvent(ev); };
      wrapped = wrap(0, owner, call);
      m.set(key, wrapped);
    }
    return origAdd.call(this, type, wrapped, options);
  };
  ET.removeEventListener = function (this: any, type: string, listener: any, options?: any) {
    const wrapped = listener && table.get(listener)?.get(keyOf(type, options));
    return origRemove.call(this, type, wrapped ?? listener, options);
  };

  const wrapObserver = (name: string, kind: number) => {
    const Orig = w[name];
    if (typeof Orig !== 'function') return;
    w[name] = class extends Orig {
      constructor(cb: any, ...rest: any[]) {
        super(typeof cb === 'function' ? wrap(kind, register(kind), cb) : cb, ...rest);
      }
    };
  };
  wrapObserver('IntersectionObserver', 1);
  wrapObserver('ResizeObserver', 2);
  wrapObserver('MutationObserver', 3);

  const origRaf = w.requestAnimationFrame;
  if (typeof origRaf === 'function') w.requestAnimationFrame = (cb: any) => origRaf.call(w, typeof cb === 'function' ? wrap(4, register(4), cb) : cb);
  const wrapTimer = (name: string, kind: number) => {
    const orig = w[name];
    if (typeof orig !== 'function') return;
    w[name] = (fn: any, ms?: number, ...args: any[]) => (typeof fn === 'function' ? orig.call(w, wrap(kind, register(kind), fn), ms, ...args) : orig.call(w, fn, ms, ...args));
  };
  wrapTimer('setTimeout', 5);
  wrapTimer('setInterval', 6);

  const PO = w.PerformanceObserver;
  const longtaskSupported = !!(PO && Array.isArray(PO.supportedEntryTypes) && PO.supportedEntryTypes.includes('longtask'));
  if (longtaskSupported) {
    try {
      new PO((list: any) => {
        for (const e of list.getEntries()) longtasks.push(e.startTime, e.duration);
      }).observe({ type: 'longtask', buffered: true });
    } catch {
      /* recorded as supported but observe failed: no entries */
    }
  }

  const api: PerfApi = {
    mark(name) {
      marks[name] = now();
    },
    snapshot() {
      return {
        v: 1,
        callbacks: callbacks.slice(),
        nested: { ...nested },
        regs: { sdk: { ...regs.sdk }, host: { ...regs.host } },
        marks: { ...marks },
        longtaskSupported,
        longtasks: longtasks.slice(),
      };
    },
  };
  w.__tmPerf = api;
  return api;
}
