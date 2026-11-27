// Section DOM layer (plan-v2 §5.3, A-04/A-20, V-13 R1). Narrow interface used by instance.ts; section-time.ts keeps
// the clock rules. Inventory = [data-tm-section] with a slug value (elements sharing a slug are one section).
// IntersectionObserver([0]) only tells which elements overlap the viewport; the A-04 geometry is read with
// getBoundingClientRect for overlapping elements only, at most once per animation frame (scroll, resize,
// ResizeObserver, IO callbacks, visibility/focus changes). Without IO every element is a candidate.
// MutationObserver (data-auto-detect, default on): the callback only re-arms a MUTATION_DEBOUNCE_MS timer (R1),
// then one rescan. [data-tm-success] elements (M2-03) share the IO, rescan and MO: the first overlap with the
// viewport (no area rule) fires onSuccess once per page instance and label, also with data-sections="off".
// Nothing here reads element text, ids, classes or positions beyond the vertical rect.
// Every callback swallows its own errors; observers the host broke fall back to the IO-less path.
// F-1 plan M (architect decision §8): an SPA-route instance (`spa`) does not scan at the route change. Its first scan
// runs at the first animation frame after it (setTimeout 16 without rAF), with measure() in the same callback, so DOM
// replaced before that frame never enters its inventory. Until then MO rescans and schedule() do nothing; a manual
// scan() applies at once. close() and stop() cancel the pending frame. With IO the first "met" comes from the IO
// callback after the first frame; a synchronous scan may get an earlier IO callback, so an SPA instance can meet
// later than it would have (small delay, documented limit; measured first_ms in the f1-m evidence).
import { IDLE_MS, MUTATION_DEBOUNCE_MS } from './constants.ts';
import { isSlug } from './sanitize.ts';
import { createSectionTime, meets, type SectionSnapshot } from './section-time.ts';

export interface Sections {
  page(t: number, visible: boolean, focused: boolean): void;
  input(t: number): void;
  close(t: number): void;
  read(t: number): SectionSnapshot[];
  scan(): void;
  stop(): void;
}
const ATTR = 'data-tm-section';
const SUCCESS = 'data-tm-success';
const SEL = `[${ATTR}],[${SUCCESS}]`;
export interface SectionOptions {
  autoDetect: boolean;
  /** data-sections; false = no section measurement (success detection still runs). */
  sections?: boolean;
  onSuccess?: (el: Element, label: string) => void;
  /** SPA-route page instance: the first scan waits for the first animation frame (F-1 plan M). */
  spa?: boolean;
}
const LISTEN = { capture: true, passive: true };

export function createSections(win: Window, mono: () => number, t0: number, visible: boolean, focused: boolean, o: SectionOptions): Sections {
  const track = o.sections !== false;
  const G = win as Window & typeof globalThis;
  const doc = win.document;
  const time = createSectionTime(IDLE_MS, t0, visible, focused);
  const els = new Map<Element, string>();
  const succ = new Map<Element, string>();
  const fired = new Set<string>();
  const over = new Set<Element>();
  const met = new Map<string, boolean>();
  let io: IntersectionObserver | null = null;
  let ro: ResizeObserver | null = null;
  let mo: MutationObserver | null = null;
  let queued = false;
  let stopped = false;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let ready = !o.spa; // false until the SPA instance's first frame
  let unfirst: (() => void) | undefined; // cancels the pending first frame; undefined once it ran or was cancelled
  const cancelFirst = () => {
    const u = unfirst;
    unfirst = undefined;
    try {
      u?.();
    } catch {
      /* the stale callback is a no-op anyway (unfirst cleared) */
    }
  };

  const guard =
    <A extends unknown[]>(f: (...a: A) => void) =>
    (...a: A): void => {
      try {
        if (!stopped) f(...a);
      } catch {
        /* the host page wins */
      }
    };

  const fire = (el: Element) => {
    const label = succ.get(el);
    if (label && !fired.has(label)) {
      fired.add(label);
      o.onSuccess?.(el, label);
    }
  };

  const measure = guard(() => {
    queued = false;
    const t = mono();
    const vh = win.innerHeight;
    if (!io)
      for (const el of succ.keys()) {
        const r = el.getBoundingClientRect();
        if (r.height > 0 && r.bottom > 0 && r.top < vh) fire(el);
      }
    const next = new Map<string, boolean>();
    for (const [el, id] of els) {
      if (next.get(id)) continue;
      let m = false;
      if (io ? over.has(el) : el.isConnected) {
        const r = el.getBoundingClientRect();
        m = meets(r.top, r.bottom, vh);
      }
      next.set(id, m);
    }
    for (const id of met.keys()) if (!next.has(id)) next.set(id, false); // all its elements are gone
    for (const [id, m] of next)
      if ((met.get(id) ?? false) !== m) {
        met.set(id, m);
        time.set(t, id, m);
      }
  });
  const schedule = guard(() => {
    if (queued || !ready) return; // before the first frame: that frame measures
    queued = true;
    if (G.requestAnimationFrame) G.requestAnimationFrame(measure);
    else setTimeout(measure, 16);
  });

  // An observer the host broke (any call throws) is dropped: IO → the IO-less path, RO → scroll/resize only
  // (QA SDK-SEC-01). One element's failure never stops the rest of the scan.
  const call = (which: 'io' | 'ro', f: (x: IntersectionObserver & ResizeObserver) => void) => {
    const x = which === 'io' ? io : ro;
    if (!x) return;
    try {
      f(x as IntersectionObserver & ResizeObserver);
    } catch {
      try {
        x.disconnect();
      } catch {
        /* ignore */
      }
      if (which === 'io') {
        io = null;
        over.clear();
      } else ro = null;
    }
  };
  const drop = (map: Map<Element, string>, el: Element) => {
    map.delete(el);
    if (map === els) {
      over.delete(el);
      call('ro', (x) => x.unobserve(el));
    }
    if (!els.has(el) && !succ.has(el)) call('io', (x) => x.unobserve(el));
  };
  // Reconcile: drop elements that left the document or whose value changed, then add what is marked now.
  const reconcile = guard(() => {
    for (const [el, id] of els) if (!el.isConnected || el.getAttribute(ATTR) !== id) drop(els, el);
    for (const [el, id] of succ) if (!el.isConnected || el.getAttribute(SUCCESS) !== id) drop(succ, el);
    for (const el of doc.querySelectorAll(SEL)) {
      const id = el.getAttribute(ATTR);
      const label = el.getAttribute(SUCCESS);
      if (track && !els.has(el) && isSlug(id)) {
        els.set(el, id);
        time.add(id);
        call('io', (x) => x.observe(el));
        call('ro', (x) => x.observe(el));
      }
      if (!succ.has(el) && isSlug(label)) {
        succ.set(el, label);
        call('io', (x) => x.observe(el));
      }
    }
  });
  const scan = guard(() => {
    reconcile();
    schedule();
  });

  try {
    io = new G.IntersectionObserver(
      guard((entries: IntersectionObserverEntry[]) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            if (els.has(e.target)) over.add(e.target);
            fire(e.target);
          } else over.delete(e.target);
        }
        schedule();
      }),
      { threshold: [0] },
    );
  } catch {
    io = null;
  }
  // RO only watches section elements: with data-sections="off" it would observe nothing, so it is not created.
  if (track)
    try {
      ro = new G.ResizeObserver(schedule);
    } catch {
      ro = null;
    }
  if (o.autoDetect) {
    try {
      mo = new G.MutationObserver(() => {
        clearTimeout(debounce);
        debounce = setTimeout(() => ready && scan(), MUTATION_DEBOUNCE_MS);
      });
      mo.observe(doc.body ?? doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: [ATTR, SUCCESS] });
    } catch {
      mo = null;
    }
  }
  win.addEventListener('scroll', schedule, LISTEN);
  win.addEventListener('resize', schedule, LISTEN);
  if (ready) scan();
  else {
    const frame = guard(() => {
      if (!unfirst) return; // cancelled by close() / stop()
      unfirst = undefined;
      ready = true;
      reconcile();
      measure();
    });
    if (G.requestAnimationFrame) {
      const id = G.requestAnimationFrame(frame);
      unfirst = () => G.cancelAnimationFrame(id);
    } else {
      const id = setTimeout(frame, 16);
      unfirst = () => clearTimeout(id);
    }
  }

  return {
    page(t, v, f) {
      time.page(t, v, f);
      schedule();
    },
    input: (t) => time.input(t),
    close(t) {
      cancelFirst(); // pagehide closes without stop(): a pending SPA first frame never runs after it
      time.close(t);
    },
    read: (t) => (track ? time.read(t) : []),
    scan,
    stop() {
      stopped = true;
      clearTimeout(debounce);
      cancelFirst();
      for (const x of [io, ro, mo])
        try {
          x?.disconnect(); // each observer on its own: one broken by the host never blocks the others
        } catch {
          /* ignore */
        }
      win.removeEventListener('scroll', schedule, LISTEN);
      win.removeEventListener('resize', schedule, LISTEN);
    },
  };
}
