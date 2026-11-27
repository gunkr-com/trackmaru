// Inline consent stub (sdk-api.md §1). Built to dist/stub.min.js; operators copy it verbatim (CSP hash).
// Before consent: no request, no storage. On grant: check signals first, then insert the SDK script once
// (async, referrerPolicy no-referrer). The loader stays inside this closure: window.trackmaru only queues.
// tm.js connects through the inserted element (tmc): it takes the queue (first entry ['consent','granted']) and
// becomes the delegate of window.trackmaru, which is never replaced.
import { clearNamespace } from './namespace.ts';
import { signalOn } from './signals.ts';
import { ORIGIN_RE, PUBLIC_KEY_RE, SCRIPT_PATH, STORAGE_ID_RE } from './stub-constants.ts';

type Cmd = [string, ...unknown[]];
type Tm = ((cmd?: unknown, ...args: unknown[]) => void) & { q: Cmd[]; v?: string };

export function installStub(win: Window, cs: HTMLScriptElement | null): void {
  try {
    const w = win as Window & { trackmaru?: unknown; doNotTrack?: unknown };
    if (!cs || w.trackmaru) return;
    const get = (n: string) => cs.getAttribute(n);
    const key = get('data-key');
    const sid = get('data-storage-id');
    const apiAttr = get('data-api');
    const api = apiAttr ?? (get('src') ? new URL(cs.src).origin : win.location.origin);
    const ok = !!key && PUBLIC_KEY_RE.test(key) && !!sid && STORAGE_ID_RE.test(sid) && ORIGIN_RE.test(api);
    if (!ok && get('data-debug') === 'on') console.error('[trackmaru] disabled: bad data-key/data-storage-id/data-api');
    const respect = get('data-respect-signals') !== 'false';
    const q: Cmd[] = [];
    let state = 0; // 0 pending, 1 granted, 2 denied, 3 blocked_by_signal
    let inserted = false;
    let delegate: ((...a: unknown[]) => void) | null = null;

    const answerNull = (cb: unknown) => {
      try {
        if (typeof cb === 'function') cb(null);
      } catch {
        /* host callback */
      }
    };
    const tm = ((cmd?: unknown, ...args: unknown[]) => {
      try {
        // PR2-01: once tm.js has connected, every call (from window.trackmaru, a reference a CMP kept, or a host
        // wrapper around either) goes to the live SDK. No global lookup, so wrappers cannot create a cycle.
        if (delegate) return void delegate(cmd, ...args);
        if (!ok) return cmd === 'id' && answerNull(args[0]);
        if (cmd === 'consent' && args[0] === 'granted') {
          if (respect && signalOn(win.navigator as Navigator & { globalPrivacyControl?: unknown }, w)) {
            state = 3;
            return;
          }
          state = 1;
          q.push(['consent', 'granted']);
          if (!inserted) {
            inserted = true;
            const doc = win.document;
            const s = doc.createElement('script');
            for (const a of cs.attributes) if (a.name.startsWith('data-')) s.setAttribute(a.name, a.value);
            s.setAttribute('data-api', api);
            s.async = true;
            s.setAttribute('referrerpolicy', 'no-referrer'); // before src; attribute form works in every engine
            // Private handoff for tm.js (it reads document.currentScript === s). Not a loader: it only takes the
            // queue and routes later commands to the SDK; window.trackmaru keeps its identity.
            (s as HTMLScriptElement & { tmc?: unknown }).tmc = (h: unknown, v: unknown): Cmd[] => {
              if (delegate || typeof h !== 'function') return [];
              delegate = h as (...a: unknown[]) => void;
              tm.v = String(v);
              return q.splice(0);
            };
            s.src = api + SCRIPT_PATH;
            (doc.head || doc.documentElement).appendChild(s);
          }
        } else if (cmd === 'consent' && args[0] === 'denied') {
          state = 2;
          q.length = 0;
          clearNamespace(() => win.localStorage, sid!);
        } else if (state === 1 && typeof cmd === 'string') {
          q.push([cmd, ...args]);
        } else if (cmd === 'id') {
          answerNull(args[0]);
        }
      } catch {
        /* never reach the host page */
      }
    }) as Tm;
    tm.q = q;
    w.trackmaru = tm;
  } catch {
    /* never reach the host page */
  }
}
