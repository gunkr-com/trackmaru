// One SDK instance (tm.js and npm ESM share it). States: pending → granted | denied | blocked_by_signal.
// Nothing is stored or sent unless granted. Every public method and handler swallows its own errors
// (debug logs only). Events: pageview (initial | reload | spa | bfcache), custom (track) and engagement (M2-01:
// cumulative snapshot per page instance; pagehide / route change final=true, hidden final=false, ADR-010).
// Sections (M2-02) ride in the engagement snapshot; click and form events (M2-03) come from capture listeners and
// data-tm-success detection in sections.ts.
import type { Config, ConfigResult } from './config.ts';
import { COLLECT_PATH, HEARTBEAT_MS, HOST_RE, IDLE_MS, MAX_SEQ, POINTERMOVE_THROTTLE_MS, SCROLL_SAMPLE_MS } from './constants.ts';
import { classifyClick, formProps } from './clicks.ts';
import { createEngagement, scrollPct, type Engagement } from './engagement.ts';
import { createSections, type Sections } from './sections.ts';
import { isSlug, sanitizeAttrs, sanitizeLocation } from './sanitize.ts';
import { signalOn } from './signals.ts';
import { namespacePrefix } from './namespace.ts';
import { clearNamespace, openStore, type Store } from './store.ts';
import { createQueue, type Queue } from './transport.ts';
import { uuidv4 } from './uuid.ts';

export type ConsentState = 'pending' | 'granted' | 'denied' | 'blocked_by_signal';
export interface Instance {
  consent(value: unknown): void;
  track(name: unknown, attrs?: unknown, options?: unknown): void;
  ignore(value: unknown): void;
  id(callback: unknown): void;
  scan(): void;
  state(): ConsentState;
}
export interface Env {
  win: Window;
  fetch?: typeof fetch;
  now?: () => number;
  /** Monotonic clock for engagement durations (default: the window performance clock). */
  mono?: () => number;
  sdk?: string;
  flushDelayMs?: number;
}
type Nav = 'initial' | 'reload' | 'spa' | 'bfcache';

const PREFIX = '[trackmaru]';
const INPUTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll', 'pointermove'];

function noop(debug: boolean, reason: string): Instance {
  if (debug) {
    try {
      console.error(`${PREFIX} tracking disabled: invalid or missing ${reason}`);
    } catch {
      /* console unavailable */
    }
  }
  return {
    consent() {},
    track() {},
    ignore() {},
    id(cb) {
      try {
        if (typeof cb === 'function') cb(null);
      } catch {
        /* host callback error stays with the host */
      }
    },
    scan() {},
    state: () => 'pending',
  };
}

function vwBucket(w: number): 'xs' | 'sm' | 'md' | 'lg' | 'xl' {
  return w < 576 ? 'xs' : w < 768 ? 'sm' : w < 992 ? 'md' : w < 1200 ? 'lg' : 'xl';
}

function externalRefHost(referrer: string, ownHost: string): string | null {
  try {
    if (!referrer) return null;
    const u = new URL(referrer);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const h = u.hostname.toLowerCase();
    return h !== ownHost.toLowerCase() && HOST_RE.test(h) ? h : null;
  } catch {
    return null;
  }
}

export function createInstance(result: ConfigResult, env: Env): Instance {
  if (!result.ok) return noop(result.debug, result.reason);
  const cfg: Config = result.config;
  const win = env.win;
  const now = env.now ?? (() => Date.now());
  const mono = env.mono ?? (() => win.performance.now());
  const doFetch = env.fetch ?? ((...a: Parameters<typeof fetch>) => win.fetch(...a));
  const log = (msg: string) => {
    if (cfg.debug) {
      try {
        console.error(`${PREFIX} ${msg}`);
      } catch {
        /* ignore */
      }
    }
  };
  if (cfg.debug) {
    try {
      for (const w of result.warnings) console.warn(`${PREFIX} ${w}`);
    } catch {
      /* console unavailable */
    }
  }
  const safe =
    <A extends unknown[]>(f: (...a: A) => void) =>
    (...a: A): void => {
      try {
        f(...a);
      } catch (e) {
        log(`internal error: ${String(e)}`);
      }
    };

  let state: ConsentState = 'pending';
  let store: Store | null = null;
  let queue: Queue | null = null;
  let listening = false;
  let firstActivation = true;
  let page = '';
  let seq = 0;
  let path = '';
  let eng: Engagement | null = null;
  let sec: Sections | null = null;
  /** Id of this page's pageview while it may still be delivered; null if it was never sent or was dropped. */
  let pvId: string | null = null;
  let maxScroll = 0;
  /** Input time of this page's last successful scroll geometry read; -Infinity = none yet (reset in newPage). */
  let lastScroll = -Infinity;
  let lastMove = -Infinity;
  let lastTouch = -Infinity;
  let lastActive = 0;
  let beat: ReturnType<typeof setTimeout> | undefined;

  const loc = () => win.location;
  const doc = win.document;
  // Time while ignore(true) counts as not visible, and its input / scroll is not activity (privacy r2 P-M2E-01):
  // the page keeps its cumulative totals from before and continues after ignore(false); no new page instance.
  const visible = () => doc.visibilityState === 'visible' && !store?.ignored();
  const observe = () => {
    const t = mono();
    const v = visible();
    const f = focused();
    eng?.update(t, v, f);
    sec?.page(t, v, f);
  };
  const focused = () => {
    try {
      return doc.hasFocus();
    } catch {
      return false;
    }
  };
  const readScroll = () => {
    maxScroll = Math.max(maxScroll, scrollPct(win.scrollY, win.innerHeight, doc.documentElement?.scrollHeight ?? 0));
  };
  const current = () => sanitizeLocation(loc().pathname, loc().search, loc().hash, cfg);

  /** P-M2E-03: re-read the shared store; a withdrawn visitor id closes this tab (store calls close()). */
  const closedNow = (): boolean => {
    if (store?.revoked()) close(); // store also calls close() when its latch flips; close() is idempotent
    return state !== 'granted';
  };

  function emit(type: string, props: Record<string, unknown>, activity: boolean): string | null {
    if (state !== 'granted' || !store || !queue || closedNow()) return null;
    if (store.ignored()) return null; // no event and no seq number while ignored
    if (seq >= MAX_SEQ) return null;
    const ts = now();
    const sess = store.session(ts, activity);
    const q = queue;
    if (!q || closedNow()) return null;
    const id = uuidv4();
    q.push({ id, type, ts, anon: store.anon, idp: store.idp, sess, page, seq: ++seq, path, props });
    return id;
  }

  /** Snapshot of the current page instance; final closes it (pagehide / route change). Engagement is not activity. */
  function snapshot(final: boolean) {
    if (!eng || eng.closed()) return;
    const t = mono();
    if (final) {
      eng.close(t);
      sec?.close(t);
    } else observe();
    const r = eng.read(t);
    lastActive = r.active_ms;
    emit('engagement', { ...r, scroll_pct: maxScroll, final, sections: sec ? sec.read(t) : [] }, false);
  }

  // Heartbeat (A-10): a non-final snapshot only when active time grew since the last snapshot of this page.
  const heartbeat = safe(() => {
    beat = setTimeout(heartbeat, HEARTBEAT_MS);
    if (state === 'granted' && eng && !eng.closed() && eng.read(mono()).active_ms > lastActive) snapshot(false);
  });

  function newPage(nav: Nav) {
    if (closedNow()) return;
    if (nav === 'spa') {
      snapshot(true);
      if (closedNow()) return; // closed while sending the previous page's final snapshot: no new page or observers
    }
    const s = current();
    page = uuidv4();
    seq = 0;
    path = s.path;
    const t0 = mono();
    eng = createEngagement(IDLE_MS, t0, visible(), focused());
    sec?.stop();
    sec = createSections(win, mono, t0, visible(), focused(), {
      sections: cfg.sections,
      autoDetect: cfg.autoDetect,
      spa: nav === 'spa',
      onSuccess: (el, label) => emit('form', formProps(el, 'success', label), true),
    });
    maxScroll = 0;
    lastScroll = -Infinity; // before the page-start read, which never sets it
    lastActive = 0;
    readScroll();
    const ref = nav === 'initial' || nav === 'reload' ? externalRefHost(win.document.referrer, loc().hostname) : null;
    pvId = emit('pageview', { q: s.q, ref, nav, vw: vwBucket(win.innerWidth) }, true);
  }

  const onRoute = safe(() => {
    if (state !== 'granted') return;
    if (current().path !== path) newPage('spa');
  });

  const onInput = safe((e: Event) => {
    if (state !== 'granted' || !eng || store?.ignored()) return;
    const t = mono();
    if (e.type === 'pointermove') {
      if (t - lastMove < POINTERMOVE_THROTTLE_MS) return;
      lastMove = t;
    }
    // Scroll sampling 2 (metrics_version 2): the first eligible scroll of a page reads the geometry, later ones only
    // when SCROLL_SAMPLE_MS passed since the last successful read. A non-finite or backward clock reads. Leading
    // edge only: no timer, trailing or final read, so a skipped position is never read later. Everything below
    // still runs for every event. The time is kept only if the getters left this page granted and current.
    if (e.type === 'scroll' && !(t >= lastScroll && t - lastScroll < SCROLL_SAMPLE_MS)) {
      const p = page;
      readScroll();
      if (p === page && state === 'granted') lastScroll = t;
    }
    observe();
    eng.input(t);
    sec?.input(t);
    if (store && t - lastTouch >= POINTERMOVE_THROTTLE_MS) {
      lastTouch = t;
      store.session(now(), true);
    }
  });
  // A window blur is not a transition to inactive by itself: hasFocus() is re-read (V-05, iframe focus).
  const onFocus = safe(() => {
    if (state === 'granted') observe();
  });

  /** Call after the stored ignore flag changed (this tab or another). The time split happens in observe(). */
  function ignoreChanged(on: boolean) {
    observe();
    if (on) {
      // stop sending: unsent events are dropped (their seq gap is real non-delivery), never flushed later
      if (pvId && queue?.has(pvId)) pvId = null;
      queue?.clear();
    } else if (!pvId) newPage('initial'); // this page's pageview never left: a new page instance (no orphan snapshots)
  }
  // Another tab toggled ignore (P-M2E-02): only this site's ignore key, or a whole-storage clear (key null).
  // Takes effect when the browser delivers the event; not an instant stop across tabs.
  // Another tab changed this site's storage. Only localStorage events of this namespace (or a whole clear) are
  // looked at; the event is a hint and the decision is a read. Revocation is checked before ignore (D-4), for every
  // key of the namespace, since the events of another tab's deny arrive in any order. P-M2E-02 / P-M2E-03.
  const onStorage = safe((e: Event) => {
    const ev = e as StorageEvent;
    if (state !== 'granted' || !store || ev.storageArea !== win.localStorage) return;
    const prefix = namespacePrefix(cfg.storageId);
    if (ev.key !== null && !ev.key.startsWith(prefix)) return;
    if (closedNow()) return;
    if (ev.key === null || ev.key === prefix + 'ignore') ignoreChanged(store.ignored());
  });

  // Capture phase, passive: the host's own handlers and default actions are never changed.
  const onClick = safe((e: Event) => {
    if (state !== 'granted') return;
    const p = classifyClick(e.target, loc().hostname);
    if (p) emit('click', p, true);
  });
  const onSubmit = safe((e: Event) => {
    if (state === 'granted') emit('form', formProps(e.target as Element, 'submit'), true);
  });

  function listen() {
    if (listening) return;
    listening = true;
    doc.addEventListener('click', onClick, { capture: true, passive: true });
    doc.addEventListener('submit', onSubmit, { capture: true, passive: true });
    win.addEventListener('storage', onStorage);
    for (const type of INPUTS) win.addEventListener(type, onInput, { capture: true, passive: true });
    win.addEventListener('focus', onFocus);
    win.addEventListener('blur', onFocus);
    const h = win.history;
    for (const m of ['pushState', 'replaceState'] as const) {
      const orig = h[m];
      h[m] = function (this: History, ...args: Parameters<History['pushState']>) {
        const r = orig.apply(this, args);
        onRoute();
        return r;
      };
    }
    win.addEventListener('popstate', onRoute);
    win.addEventListener('hashchange', onRoute);
    win.addEventListener(
      'pageshow',
      safe((e: Event) => {
        if (state !== 'granted' || !(e as PageTransitionEvent).persisted) return;
        queue?.resetExit();
        newPage('bfcache');
      }),
    );
    win.addEventListener(
      'pagehide',
      safe(() => {
        if (state === 'granted') snapshot(true);
        queue?.exitFlush();
      }),
    );
    win.document.addEventListener(
      'visibilitychange',
      safe(() => {
        if (state !== 'granted') return;
        if (!visible()) {
          snapshot(false);
          queue?.exitFlush();
        } else {
          observe();
          queue?.resetExit();
        }
      }),
    );
  }

  function navType(): Nav {
    try {
      const e = win.performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      return e?.type === 'reload' ? 'reload' : 'initial';
    } catch {
      return 'initial';
    }
  }

  function grant() {
    if (state === 'granted') return;
    if (cfg.respectSignals && signalOn(win.navigator as Navigator & { globalPrivacyControl?: unknown }, win as Window & { doNotTrack?: unknown })) {
      state = 'blocked_by_signal';
      return;
    }
    state = 'granted';
    store = openStore(() => win.localStorage, cfg.storageId, () => close());
    if (closedNow()) return; // the id written at grant was withdrawn at once by another tab: never re-created
    queue = createQueue({
      url: cfg.api + COLLECT_PATH,
      key: cfg.key,
      sdk: env.sdk ?? '0.0.0-dev',
      fetch: doFetch,
      now,
      flushDelayMs: env.flushDelayMs,
      log,
      allow: () => !closedNow(),
    });
    listen();
    if (cfg.heartbeat) beat = setTimeout(heartbeat, HEARTBEAT_MS);
    newPage(firstActivation ? navType() : 'initial');
    firstActivation = false;
  }

  /** Stop everything in this tab without touching storage (shared by deny and close). */
  function shut() {
    state = 'denied';
    eng = null;
    sec?.stop();
    sec = null;
    clearTimeout(beat);
    const q = queue;
    queue = null;
    store = null;
    q?.clear();
  }
  /** P-M2E-03 close-only: another tab withdrew this visitor id. Zero storage calls; only consent('granted') here resumes. */
  function close() {
    if (state === 'granted') shut();
  }

  function deny() {
    shut();
    clearNamespace(() => win.localStorage, cfg.storageId);
  }

  return {
    consent: safe((v: unknown) => {
      if (v === 'granted') grant();
      else if (v === 'denied') deny();
      else log(`consent expects 'granted' or 'denied'`);
    }),
    track: safe((name: unknown, attrs?: unknown, options?: unknown) => {
      if (state !== 'granted') return;
      if (!isSlug(name)) return log('track: name must be a slug');
      const interactive = (options as { interactive?: unknown } | null | undefined)?.interactive !== false;
      emit('custom', interactive ? { name, attrs: sanitizeAttrs(attrs) } : { name, attrs: sanitizeAttrs(attrs), interactive: false }, interactive);
    }),
    ignore: safe((v: unknown) => {
      if (state !== 'granted' || !store || typeof v !== 'boolean' || closedNow()) return;
      observe();
      store.setIgnore(v);
      ignoreChanged(v);
    }),
    id: safe((cb: unknown) => {
      if (typeof cb !== 'function') return;
      const v = !closedNow() && store ? store.anon : null; // never hand out a withdrawn id
      try {
        cb(v);
      } catch {
        /* host callback error stays with the host */
      }
    }),
    scan: safe(() => {
      if (state === 'granted') sec?.scan();
    }),
    state: () => state,
  };
}
