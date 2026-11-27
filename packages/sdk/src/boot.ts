// tm.js boot. Config comes from this script element's data-* (the stub copies its attributes and sets data-api).
// When the stub inserted this element it also attached a private connect function: tm.js takes the stub queue
// (first ['consent','granted']) through it and becomes the stub's delegate, so window.trackmaru, references a CMP
// kept and host wrappers all reach the live instance (PR2-01). The instance re-checks the signals (double gate).
// Without a stub the instance owns window.trackmaru and stays pending until consent.
import { configFromAttributes } from './config.ts';
import { createInstance, type Instance } from './instance.ts';

type Tm = ((cmd?: unknown, ...args: unknown[]) => void) & { v?: string; q?: unknown[] };

function dispatch(i: Instance, cmd: unknown, a: unknown[]) {
  if (cmd === 'consent') i.consent(a[0]);
  else if (cmd === 'track') i.track(a[0], a[1], a[2]);
  else if (cmd === 'ignore') i.ignore(a[0]);
  else if (cmd === 'id') i.id(a[0]);
  else if (cmd === 'scan') i.scan();
}

export function bootTm(win: Window, cs: HTMLScriptElement | null, version: string): void {
  try {
    const w = win as Window & { trackmaru?: Tm };
    const connect = cs ? (cs as HTMLScriptElement & { tmc?: unknown }).tmc : undefined;
    if (typeof connect !== 'function' && typeof w.trackmaru?.v === 'string') return; // a second tm.js
    const get = (n: string) => (cs ? cs.getAttribute(n) : null);
    const own = cs && get('src') ? new URL(cs.src).origin : win.location.origin;
    const inst = createInstance(configFromAttributes(get, own), { win, sdk: version });
    const tm: Tm = (cmd?: unknown, ...args: unknown[]) => {
      try {
        dispatch(inst, cmd, args);
      } catch {
        /* never reach the host page */
      }
    };
    let pending: unknown[];
    if (typeof connect === 'function') {
      // Inserted by the stub: become its delegate (PR2-01). window.trackmaru stays the stub function.
      pending = (connect as (h: Tm, v: string) => unknown[])(tm, version);
    } else {
      // tm.js included without the stub: own the global; stays pending until consent is called.
      pending = Array.isArray(w.trackmaru?.q) ? w.trackmaru.q.slice() : [];
      tm.v = version;
      w.trackmaru = tm;
    }
    for (const c of pending) if (Array.isArray(c)) tm(...(c as [unknown, ...unknown[]]));
  } catch {
    /* never reach the host page */
  }
}
