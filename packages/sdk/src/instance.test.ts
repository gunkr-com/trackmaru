// SDK instance (shared by tm.js and the npm ESM): consent state machine, ids, pageviews, commands, exit wiring.
// Every collect body is validated against the frozen contract schemas (IngestBatch envelope + Event).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import common from '@trackmaru/contracts/schemas/common.schema.json' with { type: 'json' };
import events from '@trackmaru/contracts/schemas/events.schema.json' with { type: 'json' };
import ingest from '@trackmaru/contracts/schemas/ingest-api.schema.json' with { type: 'json' };
import { configFromObject } from './config.ts';
import { createInstance, type Instance } from './instance.ts';

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats.default(ajv);
ajv.addSchema(common).addSchema(events).addSchema(ingest);
const validBatch = ajv.getSchema('urn:trackmaru:contracts:v1:ingest-api.schema.json#/$defs/IngestBatch')!;
const validEvent = ajv.getSchema('urn:trackmaru:contracts:v1:events.schema.json#/$defs/Event')!;

const KEY = 'pk_AbCdEfGhIjKlMnOpQrStUvWx';
const KEY_B = 'pk_ZyXwVuTsRqPoNmLkJiHgFeDc';
const SID = '00000000-0000-4000-8000-000000000100';
const OTHER = '00000000-0000-4000-8000-000000000200';
const API = 'http://api.localhost:5101';
const T0 = 1_763_000_000_000;

type Ev = { id: string; type: string; ts: number; anon: string; idp: string; sess: string; page: string; seq: number; path: string; props: Record<string, unknown> };
type Body = { k: string; v: number; sdk: string; sent_at: number; events: Ev[] };
let bodies: Body[];
let rawBodies: string[];
let schemaErrors: string[]; // asserted in afterEach: an expect() inside fetch would be swallowed by the transport
let fetchMock: ReturnType<typeof vi.fn>;
let now: number;
const created: Instance[] = [];
const keep = (i: Instance) => (created.push(i), i);

function make(cfg: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): Instance {
  const r = configFromObject({ key: KEY, storageId: SID, api: API, ...cfg }, window.location.origin);
  return keep(createInstance(r, { win: window, fetch: fetchMock as unknown as typeof fetch, now: () => now, sdk: '0.1.0', ...extra }));
}
const sent = () => bodies.flatMap((b) => b.events);
const pageviews = () => sent().filter((e) => e.type === 'pageview');
async function settle() {
  await vi.advanceTimersByTimeAsync(5_000);
}
function setVisibility(v: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}
function pageshow(persisted: boolean) {
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  now = T0;
  bodies = [];
  rawBodies = [];
  schemaErrors = [];
  fetchMock = vi.fn((_url: string, init: RequestInit) => {
    rawBodies.push(init.body as string);
    const b = JSON.parse(init.body as string) as Body;
    if (!validBatch(b)) schemaErrors.push(JSON.stringify(validBatch.errors));
    for (const e of b.events) if (!validEvent(e)) schemaErrors.push(JSON.stringify(validEvent.errors));
    bodies.push(b);
    return Promise.resolve(new Response('{"accepted":1,"rejected":[]}', { status: 202 }));
  });
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  Object.defineProperty(navigator, 'globalPrivacyControl', { value: undefined, configurable: true });
  Object.defineProperty(navigator, 'doNotTrack', { value: null, configurable: true });
  Object.defineProperty(document, 'referrer', { value: '', configurable: true });
  Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true });
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});
afterEach(() => {
  expect(schemaErrors).toEqual([]);
  for (const i of created.splice(0)) i.consent('denied'); // detach listeners left on the shared jsdom window
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('pending (before consent)', () => {
  it('no network, no storage, id → null, commands dropped (C-01, C-02)', async () => {
    const i = make();
    const ids: unknown[] = [];
    i.track('signup');
    i.ignore(true);
    i.id((v: unknown) => ids.push(v));
    window.history.pushState(null, '', '/a');
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(ids).toEqual([null]);
    expect(i.state()).toBe('pending');
  });
});

describe('consent granted', () => {
  it('one pageview at grant time with the contract shape; storage only tm_<sid>_anon/_sess', async () => {
    window.history.replaceState(null, '', '/u/jane.doe@example.com/orders/123456789012?email=a@example.com&utm_source=x&token=abc#access_token=zzz');
    const i = make();
    now = T0 + 10_000;
    i.consent('granted');
    await settle();
    expect(i.state()).toBe('granted');
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.k).toBe(KEY);
    const [pv] = pageviews();
    expect(pv).toMatchObject({ type: 'pageview', ts: T0 + 10_000, idp: 'persistent', seq: 1, path: '/u/[email]/orders/[num]', props: { q: { utm_source: 'x' }, ref: null, nav: 'initial', vw: 'lg' } });
    expect(Object.keys(window.localStorage).sort()).toEqual([`tm_${SID}_anon`, `tm_${SID}_sess`]);
    expect(pv!.anon).toBe(window.localStorage.getItem(`tm_${SID}_anon`));
  });

  it('N-03: the storage id never appears in a collect body; no site_id field', async () => {
    const i = make();
    i.consent('granted');
    i.track('x');
    await settle();
    for (const raw of rawBodies) {
      expect(raw).not.toContain(SID);
      expect(raw).not.toContain('site_id');
    }
  });

  it('a second granted is ignored (no second pageview)', async () => {
    const i = make();
    i.consent('granted');
    i.consent('granted');
    await settle();
    expect(pageviews()).toHaveLength(1);
  });

  it('external referrer → host only; same host or non-http → null', async () => {
    Object.defineProperty(document, 'referrer', { value: 'https://News.Example/a/b?email=x@y.example', configurable: true });
    make().consent('granted');
    await settle();
    expect(pageviews()[0]!.props.ref).toBe('news.example');
  });

  it('internal referrer → null', async () => {
    Object.defineProperty(document, 'referrer', { value: `${window.location.origin}/prev`, configurable: true });
    make().consent('granted');
    await settle();
    expect(pageviews()[0]!.props.ref).toBeNull();
  });

  it('viewport buckets <576 xs, <768 sm, <992 md, <1200 lg, else xl', async () => {
    const got: unknown[] = [];
    for (const w of [320, 575, 576, 767, 768, 991, 992, 1199, 1200, 2000]) {
      Object.defineProperty(window, 'innerWidth', { value: w, configurable: true });
      bodies = [];
      window.localStorage.clear();
      const i = make();
      i.consent('granted');
      await settle();
      got.push(pageviews()[0]!.props.vw);
      i.consent('denied');
    }
    expect(got).toEqual(['xs', 'xs', 'sm', 'sm', 'md', 'md', 'lg', 'lg', 'xl', 'xl']);
  });

  it("navigation type 'reload' → nav reload", async () => {
    vi.spyOn(window.performance, 'getEntriesByType').mockReturnValue([{ type: 'reload' } as unknown as PerformanceEntry]);
    make().consent('granted');
    await settle();
    expect(pageviews()[0]!.props.nav).toBe('reload');
  });
});

describe('FX-04 SPA pageviews (unit level; browser run is B-FX04-1)', () => {
  it('pushState / replaceState / hash / popstate', async () => {
    const i = make();
    i.consent('granted');
    window.history.pushState(null, '', '/a');
    window.history.pushState(null, '', '/b');
    window.history.replaceState(null, '', '/b?utm_source=x'); // same path: none
    window.location.hash = '#top'; // hash routing off: none
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    window.history.replaceState(null, '', '/a');
    window.dispatchEvent(new PopStateEvent('popstate')); // path /a
    await settle();
    expect(pageviews().map((p) => [p.path, p.props.nav])).toEqual([['/', 'initial'], ['/a', 'spa'], ['/b', 'spa'], ['/a', 'spa']]);
    const pages = new Set(pageviews().map((p) => p.page));
    expect(pages.size).toBe(4);
    expect(pageviews().every((p) => p.seq === 1)).toBe(true);
    expect(new Set(pageviews().map((p) => p.sess)).size).toBe(1);
    expect(pageviews()[1]!.props.ref).toBeNull();
  });

  it('hash routing on: #/x is a route, fragment query never collected, #top is not', async () => {
    window.history.replaceState(null, '', '/?utm_source=z');
    const i = make({ hashRouting: true });
    i.consent('granted');
    window.location.hash = '#/x?token=t&utm_source=y';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    window.location.hash = '#top';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await settle();
    expect(pageviews().map((p) => [p.path, p.props.q])).toEqual([['/', { utm_source: 'z' }], ['/x', { utm_source: 'z' }], ['/', { utm_source: 'z' }]]);
  });

  it('bfcache restore (pageshow.persisted) → nav bfcache, new page instance; non-persisted pageshow → nothing', async () => {
    window.history.replaceState(null, '', '/a');
    const i = make();
    i.consent('granted');
    pageshow(false);
    setVisibility('hidden');
    window.dispatchEvent(new Event('pagehide'));
    pageshow(true);
    await settle();
    const pv = pageviews();
    expect(pv.map((p) => [p.path, p.props.nav])).toEqual([['/a', 'initial'], ['/a', 'bfcache']]);
    expect(pv[0]!.page).not.toBe(pv[1]!.page);
    expect(pv[1]!.seq).toBe(1);
  });

  it('never registers an unload listener (V-04a)', () => {
    const spy = vi.spyOn(window, 'addEventListener');
    make().consent('granted');
    expect(spy.mock.calls.map((c) => c[0])).not.toContain('unload');
    expect(spy.mock.calls.map((c) => c[0])).not.toContain('beforeunload');
  });
});

describe('exit wiring', () => {
  it('pagehide flushes immediately (no debounce)', async () => {
    const i = make();
    i.consent('granted');
    expect(fetchMock).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pagehide'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('visibilitychange hidden flushes immediately', () => {
    const i = make();
    i.consent('granted');
    setVisibility('hidden');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('consent denied / blocked', () => {
  it("deny after grant: queue dropped, only this site's tm_<sid>_* removed, nothing sent afterwards (C-04, N-04)", async () => {
    window.localStorage.setItem(`tm_${OTHER}_anon`, 'other-site');
    const i = make();
    i.consent('granted');
    i.consent('denied');
    window.history.pushState(null, '', '/after');
    i.track('x');
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(Object.keys(window.localStorage)).toEqual([`tm_${OTHER}_anon`]);
    const ids: unknown[] = [];
    i.id((v: unknown) => ids.push(v));
    expect(ids).toEqual([null]);
    expect(i.state()).toBe('denied');
  });

  it('grant again after deny → new visitor id and a new initial pageview', async () => {
    const i = make();
    i.consent('granted');
    await settle();
    const first = pageviews()[0]!.anon;
    i.consent('denied');
    i.consent('granted');
    await settle();
    expect(pageviews()).toHaveLength(2);
    expect(pageviews()[1]!.anon).not.toBe(first);
  });

  it('GPC true + respectSignals → blocked_by_signal: no network, no storage, id null', async () => {
    Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true });
    const i = make();
    i.consent('granted');
    const ids: unknown[] = [];
    i.id((v: unknown) => ids.push(v));
    await settle();
    expect(i.state()).toBe('blocked_by_signal');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(ids).toEqual([null]);
  });

  it("DNT '1' + respectSignals → blocked; DNT 'unspecified' → collects", async () => {
    Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
    const a = make();
    a.consent('granted');
    expect(a.state()).toBe('blocked_by_signal');
    Object.defineProperty(navigator, 'doNotTrack', { value: 'unspecified', configurable: true });
    const b = make();
    b.consent('granted');
    await settle();
    expect(b.state()).toBe('granted');
    expect(pageviews()).toHaveLength(1);
  });

  it('respectSignals false → signals ignored', async () => {
    Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true });
    const i = make({ respectSignals: false });
    i.consent('granted');
    await settle();
    expect(i.state()).toBe('granted');
    expect(pageviews()).toHaveLength(1);
  });

  it('blocked → denied is allowed and clears nothing else', () => {
    Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true });
    const i = make();
    i.consent('granted');
    i.consent('denied');
    expect(i.state()).toBe('denied');
  });
});

describe('id / ignore / track', () => {
  it('id after grant → stored anon id (N-07)', () => {
    const i = make();
    i.consent('granted');
    const ids: unknown[] = [];
    i.id((v: unknown) => ids.push(v));
    expect(ids).toEqual([window.localStorage.getItem(`tm_${SID}_anon`)]);
  });

  it('storage blocked after grant → memory id equals the event anon, idp memory (T-STO-02)', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const i = make();
    i.consent('granted');
    const ids: unknown[] = [];
    i.id((v: unknown) => ids.push(v));
    await settle();
    const pv = pageviews()[0]!;
    expect(pv.idp).toBe('memory');
    expect(ids).toEqual([pv.anon]);
  });

  it('ignore(true) stores tm_<sid>_ignore and stops sending; ignore(false) resumes', async () => {
    const i = make();
    i.consent('granted');
    await settle();
    i.ignore(true);
    expect(window.localStorage.getItem(`tm_${SID}_ignore`)).toBe('1');
    window.history.pushState(null, '', '/x');
    await settle();
    expect(pageviews()).toHaveLength(1);
    i.ignore(false);
    window.history.pushState(null, '', '/y');
    await settle();
    // /x was entered while ignored, so its pageview never left: ignore(false) starts it as a new page (M2-01, architect)
    expect(pageviews().map((p) => [p.path, p.props.nav])).toEqual([['/', 'initial'], ['/x', 'initial'], ['/y', 'spa']]);
  });

  it('ignore flag stored by an earlier page suppresses the grant pageview', async () => {
    window.localStorage.setItem(`tm_${SID}_ignore`, '1');
    make().consent('granted');
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('track: slug name, sanitized attrs, interactive:false only when asked; bad names dropped', async () => {
    const i = make();
    i.consent('granted');
    i.track('plan_selected', { plan: 'basic', email: 'a.b', note: 'call me', seats: 3 });
    i.track('bg_sync', {}, { interactive: false });
    i.track('Bad Name', { plan: 'x' });
    i.track('123456789');
    i.track(null);
    await settle();
    const custom = sent().filter((e) => e.type === 'custom');
    expect(custom.map((c) => c.props)).toEqual([
      { name: 'plan_selected', attrs: { plan: 'basic', seats: 3 } },
      { name: 'bg_sync', attrs: {}, interactive: false },
    ]);
    expect(custom.map((c) => c.seq)).toEqual([2, 3]);
  });

  it('scan is accepted and harmless in M1 (section discovery arrives with M2-02)', () => {
    const i = make();
    i.consent('granted');
    expect(() => i.scan()).not.toThrow();
  });
});

describe('debug console', () => {
  it('ignored data-query-allow entries are warned only with debug', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    make({ queryAllow: ['lang', 'session_id'] });
    expect(warn).not.toHaveBeenCalled();
    make({ queryAllow: ['lang', 'session_id'], debug: true });
    expect(warn).toHaveBeenCalledWith('[trackmaru] data-query-allow entry ignored: session_id');
  });
});

describe('key rotation (N-02)', () => {
  it('new key, same storage id → same anon, one namespace, k = new key', async () => {
    const a = make();
    a.consent('granted');
    await settle();
    const anonA = pageviews()[0]!.anon;
    a.consent('denied'); // stand-in for a page reload: detach instance A (storage is restored below)
    window.localStorage.setItem(`tm_${SID}_anon`, anonA);
    bodies = [];
    const b = make({ key: KEY_B });
    b.consent('granted');
    await settle();
    expect(bodies[0]!.k).toBe(KEY_B);
    expect(pageviews()[0]!.anon).toBe(anonA);
    expect(Object.keys(window.localStorage).filter((k) => k.endsWith('_anon'))).toEqual([`tm_${SID}_anon`]);
  });
});

describe('disabled installs (C-05, T-CFG-02)', () => {
  const bad: unknown[] = [{}, { key: KEY }, { storageId: SID }, null, 'x', { key: KEY, storageId: SID, api: 'http://a.example/' }];
  it('never throw, never send, never store; id → null; console only with debug', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const input of bad) {
      const i = keep(createInstance(configFromObject(input, window.location.origin), { win: window, fetch: fetchMock as unknown as typeof fetch, now: () => now }));
      const ids: unknown[] = [];
      expect(() => {
        i.consent('granted');
        i.track('x', { a: 1 });
        i.ignore(true);
        i.id((v: unknown) => ids.push(v));
        i.scan();
        i.consent('denied');
      }).not.toThrow();
      expect(ids).toEqual([null]);
    }
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(err).not.toHaveBeenCalled();
    createInstance(configFromObject({ key: KEY, debug: true }, window.location.origin), { win: window, fetch: fetchMock as unknown as typeof fetch });
    expect(err).toHaveBeenCalled();
  });
});

describe('error isolation (T-ISO-01, C-06)', () => {
  it('bad arguments never throw', () => {
    const i = make();
    expect(() => {
      i.consent(42 as never);
      i.consent('granted');
      i.track(null);
      i.track('x', 'notobject' as never, 5 as never);
      i.id('x' as never);
      i.id((() => { throw new Error('host callback'); }) as never);
      i.ignore('x' as never);
    }).not.toThrow();
  });

  it('fetch throwing synchronously or rejecting never reaches the host', async () => {
    const throwing = vi.fn(() => { throw new TypeError('blocked'); });
    const i = keep(createInstance(configFromObject({ key: KEY, storageId: SID, api: API }, window.location.origin), { win: window, fetch: throwing as unknown as typeof fetch, now: () => now }));
    expect(() => i.consent('granted')).not.toThrow();
    expect(() => window.dispatchEvent(new Event('pagehide'))).not.toThrow();
    await settle();
  });

  it('a throwing history.pushState of the host still behaves like the host expects', () => {
    const i = make();
    i.consent('granted');
    expect(() => window.history.pushState(null, '', '/ok')).not.toThrow();
    expect(window.location.pathname).toBe('/ok');
  });
});

describe('M2-01 engagement wiring (ADR-010: pagehide final=true, hidden final=false; query uses the highest seq)', () => {
  let focus: boolean | 'throw';
  const S = 1000;
  const mk = (cfg: Record<string, unknown> = {}) => make(cfg, { mono: () => now });
  const engagements = () => sent().filter((e) => e.type === 'engagement');
  const fire = (type: string) => window.dispatchEvent(new Event(type));
  const at = (ms: number) => (now = T0 + ms);
  beforeEach(() => {
    focus = true;
    vi.spyOn(document, 'hasFocus').mockImplementation(() => {
      if (focus === 'throw') throw new Error('host broke hasFocus');
      return focus;
    });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    Object.defineProperty(document.documentElement, 'scrollHeight', { value: 4000, configurable: true });
  });

  it('SPA route change: one final snapshot of the previous page (its page/path/seq) before the new pageview', async () => {
    const i = mk();
    i.consent('granted');
    at(5 * S);
    fire('pointerdown');
    at(20 * S);
    window.history.pushState(null, '', '/next');
    await settle();
    const seqTypes = sent().map((e) => [e.type, e.path, e.seq]);
    expect(seqTypes).toEqual([['pageview', '/', 1], ['engagement', '/', 2], ['pageview', '/next', 1]]);
    const [eg] = engagements();
    expect(eg!.page).toBe(pageviews()[0]!.page);
    expect(eg!.props).toEqual({ active_ms: 20 * S, visible_ms: 20 * S, scroll_pct: 20, final: true, sections: [] });
  });

  it('pagehide → final=true once; the visibilitychange(hidden) that follows adds no snapshot', async () => {
    const i = mk();
    i.consent('granted');
    at(10 * S);
    fire('pagehide');
    setVisibility('hidden');
    await settle();
    expect(engagements().map((e) => e.props)).toEqual([{ active_ms: 10 * S, visible_ms: 10 * S, scroll_pct: 20, final: true, sections: [] }]);
  });

  it('tab switch: hidden → final=false lower bound; hidden time not counted; later pagehide → final=true, higher seq', async () => {
    const i = mk();
    i.consent('granted');
    at(10 * S);
    setVisibility('hidden');
    at(70 * S);
    setVisibility('visible');
    fire('pointerdown');
    at(80 * S);
    fire('pagehide');
    await settle();
    const eg = engagements();
    expect(eg.map((e) => [e.seq, e.props.final, e.props.active_ms, e.props.visible_ms])).toEqual([
      [2, false, 10 * S, 10 * S],
      [3, true, 20 * S, 20 * S],
    ]);
  });

  it('V-04b bfcache: pagehide closes the page; the stay in bfcache is not counted; the restored page starts at pageshow', async () => {
    const i = mk();
    i.consent('granted');
    at(10 * S);
    fire('pagehide');
    setVisibility('hidden');
    at(5_000 * S); // the monotonic clock kept running during the bfcache stay
    setVisibility('visible');
    pageshow(true);
    at(5_004 * S);
    fire('pagehide');
    await settle();
    const eg = engagements();
    expect(eg.map((e) => [e.props.final, e.props.active_ms, e.props.visible_ms])).toEqual([
      [true, 10 * S, 10 * S],
      [true, 4 * S, 4 * S],
    ]);
    expect(eg[0]!.page).not.toBe(eg[1]!.page);
    expect(eg[1]!.page).toBe(pageviews()[1]!.page);
  });

  it('V-05: window blur while hasFocus() stays true (focus moved into an iframe) keeps active', async () => {
    const a = mk();
    a.consent('granted');
    at(10 * S);
    fire('blur');
    at(25 * S);
    fire('pagehide');
    await settle();
    expect(engagements()[0]!.props).toMatchObject({ active_ms: 25 * S, visible_ms: 25 * S });
  });

  it('blur with hasFocus() false: visible continues, active stops (FX-03 tab X)', async () => {
    const i = mk();
    i.consent('granted');
    at(10 * S);
    focus = false;
    fire('blur');
    at(25 * S);
    fire('pagehide');
    await settle();
    expect(engagements()[0]!.props).toMatchObject({ active_ms: 10 * S, visible_ms: 25 * S });
  });

  it('FX-03 idle: no input after the page start → active 30s of 100s visible', async () => {
    const i = mk();
    i.consent('granted');
    at(100 * S);
    fire('pagehide');
    await settle();
    expect(engagements()[0]!.props).toMatchObject({ active_ms: 30 * S, visible_ms: 100 * S });
  });

  it('pointermove counts at most once per POINTERMOVE_THROTTLE_MS', async () => {
    const i = mk();
    i.consent('granted');
    at(29 * S);
    fire('pointermove');
    at(29 * S + 900);
    fire('pointermove'); // within 1 s of the last counted move: ignored
    at(100 * S);
    fire('pagehide');
    await settle();
    expect(engagements()[0]!.props.active_ms).toBe(59 * S);
  });

  it.each(['keydown', 'wheel', 'touchstart', 'scroll'])('%s counts as input', async (type) => {
    const i = mk();
    i.consent('granted');
    at(29 * S);
    fire(type);
    at(100 * S);
    fire('pagehide');
    await settle();
    expect(engagements()[0]!.props.active_ms).toBe(59 * S);
  });

  it('scroll_pct is the page maximum of floor(100 × (scrollY + innerHeight) / scrollHeight)', async () => {
    const i = mk();
    i.consent('granted');
    Object.defineProperty(window, 'scrollY', { value: 2000, configurable: true });
    fire('scroll');
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    fire('scroll');
    fire('pagehide');
    await settle();
    expect(engagements()[0]!.props.scroll_pct).toBe(70);
  });

  it('a page shorter than the viewport reports 100 without scrolling', async () => {
    Object.defineProperty(document.documentElement, 'scrollHeight', { value: 500, configurable: true });
    const i = mk();
    i.consent('granted');
    fire('pagehide');
    await settle();
    expect(engagements()[0]!.props.scroll_pct).toBe(100);
  });

  it('user input extends the session; engagement snapshots do not', async () => {
    const i = mk();
    i.consent('granted');
    at(20 * 60 * S);
    fire('pointerdown');
    expect(JSON.parse(window.localStorage.getItem(`tm_${SID}_sess`)!).last_activity_at).toBe(T0 + 20 * 60 * S);
    at(45 * 60 * S);
    fire('pagehide');
    await settle();
    expect(engagements()[0]!.sess).toBe(pageviews()[0]!.sess);
    expect(JSON.parse(window.localStorage.getItem(`tm_${SID}_sess`)!).last_activity_at).toBe(T0 + 20 * 60 * S);
  });

  it('nothing before consent, after deny, or while ignored', async () => {
    const p = mk();
    fire('pointerdown');
    fire('pagehide');
    p.consent('denied');
    const g = mk();
    g.consent('granted');
    g.ignore(true);
    fire('pagehide');
    await settle();
    expect(engagements()).toEqual([]);
  });

  it('a throwing document.hasFocus() never reaches the host (treated as not focused)', async () => {
    const i = mk();
    i.consent('granted');
    focus = 'throw';
    at(10 * S);
    expect(() => fire('blur')).not.toThrow();
    at(20 * S);
    expect(() => fire('pagehide')).not.toThrow();
    await settle();
    expect(engagements()[0]!.props).toMatchObject({ active_ms: 10 * S, visible_ms: 20 * S });
  });
});

describe('M2-01 heartbeat (A-10: every HEARTBEAT_MS, only when active time grew since the last snapshot)', () => {
  const S = 1000;
  const HB = 60 * S;
  const mk = (cfg: Record<string, unknown> = {}) => make(cfg, { mono: () => now });
  const engagements = () => sent().filter((e) => e.type === 'engagement');
  const fire = (type: string) => window.dispatchEvent(new Event(type));
  async function tick(ms: number) {
    now += ms;
    await vi.advanceTimersByTimeAsync(ms);
  }
  beforeEach(() => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  it('sends final=false snapshots while active grows, then stops when idle', async () => {
    const i = mk();
    i.consent('granted');
    await tick(10 * S);
    fire('pointerdown');
    await tick(30 * S);
    fire('pointerdown'); // t = 40 s → active until 70 s
    await tick(20 * S); // t = 60 s heartbeat
    await tick(HB); // t = 120 s heartbeat
    await tick(HB); // t = 180 s: no growth → nothing
    await settle();
    expect(engagements().map((e) => [e.props.final, e.props.active_ms, e.seq])).toEqual([
      [false, 60 * S, 2],
      [false, 70 * S, 3],
    ]);
    expect(engagements().every((e) => e.page === pageviews()[0]!.page)).toBe(true);
  });

  it('data-heartbeat off → no heartbeat snapshots (exit snapshots still sent)', async () => {
    const i = mk({ heartbeat: false });
    i.consent('granted');
    await tick(HB);
    await tick(HB);
    fire('pagehide');
    await settle();
    expect(engagements().map((e) => e.props.final)).toEqual([true]);
  });

  it('a hidden snapshot counts as the last snapshot; no heartbeat while hidden or after pagehide', async () => {
    const i = mk();
    i.consent('granted');
    await tick(20 * S);
    setVisibility('hidden');
    await tick(HB);
    await tick(HB);
    setVisibility('visible');
    fire('pagehide');
    await tick(HB);
    await settle();
    expect(engagements().map((e) => [e.props.final, e.props.active_ms])).toEqual([
      [false, 20 * S],
      [true, 20 * S],
    ]);
  });

  it('a new page instance (SPA) gets its own heartbeat baseline', async () => {
    const i = mk();
    i.consent('granted');
    await tick(50 * S);
    window.history.pushState(null, '', '/b');
    await tick(10 * S); // t = 60 s heartbeat: /b active 10 s
    await settle();
    expect(engagements().map((e) => [e.path, e.props.final, e.props.active_ms])).toEqual([
      ['/', true, 30 * S],
      ['/b', false, 10 * S],
    ]);
  });

  it('deny stops the heartbeat', async () => {
    const i = mk();
    i.consent('granted');
    i.consent('denied');
    await tick(HB);
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('M2-01 ignore and engagement (privacy r2 P-M2E-01)', () => {
  const S = 1000;
  const mk = () => make({}, { mono: () => now });
  const engagements = () => sent().filter((e) => e.type === 'engagement');
  const fire = (type: string) => window.dispatchEvent(new Event(type));
  const at = (ms: number) => (now = T0 + ms);
  beforeEach(() => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  it('time and input while ignored never reach a later snapshot of the same page (no new pageview)', async () => {
    const i = mk();
    i.consent('granted');
    await settle(); // the pageview was delivered: the same page continues after ignore(false)
    at(2 * S);
    i.ignore(true);
    at(50 * S);
    fire('pointerdown'); // ignored: not activity
    at(112 * S);
    i.ignore(false);
    at(113 * S);
    fire('pagehide');
    await settle();
    expect(pageviews()).toHaveLength(1);
    expect(engagements().map((e) => [e.page, e.props.active_ms, e.props.visible_ms])).toEqual([[pageviews()[0]!.page, 2 * S, 3 * S]]);
  });

  it('scrolling while ignored is not added to scroll_pct later', async () => {
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    Object.defineProperty(document.documentElement, 'scrollHeight', { value: 4000, configurable: true });
    const i = mk();
    i.consent('granted');
    await settle();
    i.ignore(true);
    Object.defineProperty(window, 'scrollY', { value: 3200, configurable: true });
    fire('scroll');
    Object.defineProperty(window, 'scrollY', { value: 400, configurable: true });
    i.ignore(false);
    fire('pagehide');
    await settle();
    expect(engagements()[0]!.props.scroll_pct).toBe(20);
  });

  it('snapshots of one page stay cumulative (non-decreasing) across ignore', async () => {
    const i = mk();
    i.consent('granted');
    at(10 * S);
    setVisibility('hidden'); // snapshot 10 s
    setVisibility('visible');
    i.ignore(true);
    at(40 * S);
    i.ignore(false);
    fire('pointerdown');
    at(45 * S);
    fire('pagehide');
    await settle();
    expect(engagements().map((e) => [e.props.final, e.props.active_ms, e.props.visible_ms])).toEqual([
      [false, 10 * S, 10 * S],
      [true, 15 * S, 15 * S],
    ]);
  });
});

describe('M2-01 ignore edges agreed with architect (no seq gaps while ignored; dropped queue; orphan-free pages)', () => {
  const S = 1000;
  const mk = () => make({}, { mono: () => now });
  const fire = (type: string) => window.dispatchEvent(new Event(type));
  const at = (ms: number) => (now = T0 + ms);
  beforeEach(() => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  it('(1) events while ignored are not created and use no seq numbers', async () => {
    const i = mk();
    i.consent('granted');
    await settle();
    i.ignore(true);
    i.track('while_ignored');
    i.ignore(false);
    i.track('after');
    await settle();
    expect(sent().map((e) => [e.type, e.seq])).toEqual([['pageview', 1], ['custom', 2]]);
  });

  it('(2)+(4) ignore(true) drops unsent events; if that dropped this page’s pageview, ignore(false) starts a new page with a pageview', async () => {
    const i = mk();
    i.consent('granted'); // pageview queued, not yet flushed
    i.track('queued');
    i.ignore(true);
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    i.ignore(false);
    await settle();
    expect(sent().map((e) => [e.type, e.seq, e.props.nav])).toEqual([['pageview', 1, 'initial']]);
  });

  it('(4) page loaded while already ignored: ignore(false) starts a new page instance with a pageview; its snapshots belong to it', async () => {
    window.localStorage.setItem(`tm_${SID}_ignore`, '1');
    const i = mk();
    i.consent('granted');
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    at(10 * S);
    i.ignore(false);
    at(15 * S);
    fire('pagehide');
    await settle();
    const pv = pageviews();
    expect(pv).toHaveLength(1);
    expect(sent().map((e) => [e.type, e.page, e.seq])).toEqual([['pageview', pv[0]!.page, 1], ['engagement', pv[0]!.page, 2]]);
    expect(sent()[1]!.props).toMatchObject({ visible_ms: 5 * S, final: true });
  });

  it('(4) pageview already sent: ignore(false) continues the same page (no new pageview)', async () => {
    const i = mk();
    i.consent('granted');
    await settle();
    i.ignore(true);
    i.ignore(false);
    fire('pagehide');
    await settle();
    expect(sent().map((e) => [e.type, e.page])).toEqual([['pageview', pageviews()[0]!.page], ['engagement', pageviews()[0]!.page]]);
  });

  it('(5) pagehide while ignored sends nothing', async () => {
    const i = mk();
    i.consent('granted');
    await settle();
    const calls = fetchMock.mock.calls.length;
    i.ignore(true);
    fire('pagehide');
    await settle();
    expect(fetchMock.mock.calls.length).toBe(calls);
  });
});

describe('M2-02 sections in engagement snapshots', () => {
  const S = 1000;
  const mk = (cfg: Record<string, unknown> = {}) => make(cfg, { mono: () => now });
  const engagements = () => sent().filter((e) => e.type === 'engagement');
  const fire = (type: string) => window.dispatchEvent(new Event(type));
  const at = (ms: number) => (now = T0 + ms);
  const els: HTMLElement[] = [];
  function section(slug: string, top: number, height: number) {
    const el = document.createElement('div');
    el.setAttribute('data-tm-section', slug);
    el.getBoundingClientRect = () => ({ top, bottom: top + height, height, left: 0, right: 1, width: 1, x: 0, y: top, toJSON() {} }) as DOMRect;
    document.body.appendChild(el);
    els.push(el);
    return el;
  }
  beforeEach(() => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    (window as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 16);
  });
  afterEach(() => {
    for (const el of els.splice(0)) el.remove();
  });

  it('a visible section is in the final snapshot (no IntersectionObserver in jsdom → candidate path)', async () => {
    section('hero', 0, 400);
    section('below', 2000, 400);
    const i = mk();
    i.consent('granted');
    await vi.advanceTimersByTimeAsync(20);
    at(5 * S);
    fire('pagehide');
    await settle();
    expect(engagements()[0]!.props.sections).toEqual([
      { id: 'hero', seen: true, vis_ms: 5 * S, act_ms: 5 * S, max_run_ms: 5 * S, first_ms: 0 },
      { id: 'below', seen: false, vis_ms: 0, act_ms: 0, max_run_ms: 0, first_ms: null },
    ]);
  });

  it('data-sections off → sections: [] even with marked elements', async () => {
    section('hero', 0, 400);
    const i = mk({ sections: false });
    i.consent('granted');
    await vi.advanceTimersByTimeAsync(20);
    fire('pagehide');
    await settle();
    expect(engagements()[0]!.props.sections).toEqual([]);
  });

  it('SPA route: the new page instance has its own section times (first_ms from its own start)', async () => {
    section('hero', 0, 400);
    const i = mk();
    i.consent('granted');
    await vi.advanceTimersByTimeAsync(20);
    at(3 * S);
    window.history.pushState(null, '', '/two');
    await vi.advanceTimersByTimeAsync(20);
    at(5 * S);
    fire('pagehide');
    await settle();
    const [a, b] = engagements();
    expect((a!.props.sections as { vis_ms: number }[])[0]!.vis_ms).toBe(3 * S);
    expect((b!.props.sections as { vis_ms: number; first_ms: number }[])[0]).toMatchObject({ vis_ms: 2 * S, first_ms: 0 });
  });

  // F-1 plan M (architect decision §8): only the SPA-route instance waits for its first frame (rAF here =
  // setTimeout 16) before scanning; initial and bfcache instances scan synchronously.
  it('F-1 M: a route rendered in the same task as pushState → the new page has no id of the previous route', async () => {
    const old = section('hero', 0, 400);
    const i = mk();
    i.consent('granted');
    await vi.advanceTimersByTimeAsync(20);
    window.history.pushState(null, '', '/two');
    old.remove();
    section('services', 0, 400);
    await vi.advanceTimersByTimeAsync(20);
    at(2 * S);
    fire('pagehide');
    await settle();
    const [a, b] = engagements();
    expect((a!.props.sections as { id: string }[]).map((s) => s.id)).toEqual(['hero']);
    expect(b!.props.sections).toEqual([{ id: 'services', seen: true, vis_ms: 2 * S, act_ms: 2 * S, max_run_ms: 2 * S, first_ms: 0 }]);
  });

  it('F-1 M: closed before its first frame → SPA page sections []; initial and bfcache pages scan at once', async () => {
    section('hero', 0, 400);
    const i = mk();
    i.consent('granted');
    fire('pagehide'); // initial page, no frame yet
    pageshow(true);
    fire('pagehide'); // bfcache page, no frame yet
    pageshow(true);
    await vi.advanceTimersByTimeAsync(20);
    window.history.pushState(null, '', '/two');
    fire('pagehide'); // SPA page, no frame yet
    await settle();
    const ids = engagements()
      .filter((e) => e.props.final)
      .map((e) => [e.path, (e.props.sections as { id: string }[]).map((s) => s.id)]);
    expect(ids).toEqual([
      ['/', ['hero']],
      ['/', ['hero']],
      ['/', ['hero']],
      ['/two', []],
    ]);
  });

  it('F-1 M: pagehide before the SPA page first frame → that frame never runs (no success form event after pagehide)', async () => {
    const ok = section('unused', 100, 50);
    ok.removeAttribute('data-tm-section');
    ok.setAttribute('data-tm-success', 'inquiry');
    const i = mk();
    i.consent('granted');
    await vi.advanceTimersByTimeAsync(20); // initial page: success fires once
    window.history.pushState(null, '', '/two');
    fire('pagehide'); // final snapshot of /two before its first frame: close() only, no stop()
    await settle();
    const forms = sent().filter((e) => e.type === 'form');
    expect(forms.map((e) => [e.path, e.props.stage, e.props.form])).toEqual([['/', 'success', 'inquiry']]);
  });

  it('scan finds sections added later when auto-detect is off', async () => {
    const i = mk({ autoDetect: false });
    i.consent('granted');
    section('late', 0, 400);
    await vi.advanceTimersByTimeAsync(1000);
    i.scan();
    await vi.advanceTimersByTimeAsync(20);
    at(2 * S);
    fire('pagehide');
    await settle();
    expect((engagements()[0]!.props.sections as { id: string }[]).map((s) => s.id)).toEqual(['late']);
  });

  it('ignored time stays excluded when the tab becomes visible again (P-M2E-01 regression)', async () => {
    const i = mk();
    i.consent('granted');
    await settle();
    i.ignore(true);
    setVisibility('hidden');
    setVisibility('visible');
    at(30 * S);
    i.ignore(false);
    at(31 * S);
    fire('pagehide');
    await settle();
    expect(engagements().at(-1)!.props).toMatchObject({ visible_ms: 1 * S });
  });
});

describe('OWNKEY-SDK01 end to end', () => {
  it('track attrs {"__proto__":"slug"} reach the collect body as an own key', async () => {
    const i = make();
    i.consent('granted');
    i.track('ownkey', JSON.parse('{"__proto__":"slug","constructor":3}'));
    await settle();
    const raw = rawBodies.join('\n');
    expect(raw).toContain('"attrs":{"__proto__":"slug","constructor":3}');
  });
});

describe('P-M2E-02: ignore toggled in another tab (storage event on tm_<sid>_ignore)', () => {
  const S = 1000;
  const mk = () => make({}, { mono: () => now });
  const engagements = () => sent().filter((e) => e.type === 'engagement');
  const fire = (type: string) => window.dispatchEvent(new Event(type));
  const at = (ms: number) => (now = T0 + ms);
  const IGN = `tm_${SID}_ignore`;
  /** What another tab does: write the shared store; this tab only gets the storage event. */
  function foreign(key: string | null, value: string | null) {
    if (key === null) window.localStorage.clear();
    else if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: value, storageArea: window.localStorage }));
  }
  beforeEach(() => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  it('foreign ignore on/off splits time at the events; the delivered page continues (non-decreasing)', async () => {
    const i = mk();
    i.consent('granted');
    await settle();
    at(2 * S);
    foreign(IGN, '1');
    at(10 * S);
    foreign(IGN, null);
    fire('pointerdown');
    at(13 * S);
    fire('pagehide');
    await settle();
    expect(pageviews()).toHaveLength(1);
    expect(engagements().map((e) => [e.page, e.props.visible_ms])).toEqual([[pageviews()[0]!.page, 5 * S]]);
    expect(i.state()).toBe('granted');
  });

  it('foreign ignore on drops this tab’s unsent queue (L-X1); off again → a new page + pageview for the undelivered page', async () => {
    const i = mk();
    i.consent('granted'); // pageview still queued
    i.track('queued');
    foreign(IGN, '1');
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    foreign(IGN, null);
    await settle();
    expect(sent().map((e) => [e.type, e.seq, e.props.nav])).toEqual([['pageview', 1, 'initial']]);
  });

  it('localStorage.clear() in another tab (key null) also removed this tab’s visitor id → closed (P-M2E-03 changes the earlier "resume" expectation)', async () => {
    window.localStorage.setItem(IGN, '1');
    const i = mk();
    i.consent('granted'); // loaded while ignored: nothing sent
    await settle();
    foreign(null, null);
    await settle();
    expect(pageviews()).toHaveLength(0);
    expect(i.state()).toBe('denied');
    expect(Object.keys(window.localStorage)).toEqual([]);
  });

  it('other sites’ keys and unrelated keys of this site have no effect', async () => {
    const i = mk();
    i.consent('granted');
    i.track('stay');
    foreign(`tm_${OTHER}_ignore`, '1');
    foreign(`tm_${SID}_sess`, '{}');
    await settle();
    expect(sent().map((e) => e.type)).toEqual(['pageview', 'custom']);
  });

  it('before consent: no storage listener and no storage reads; after deny: no-op', async () => {
    const add = vi.spyOn(window, 'addEventListener');
    const i = mk();
    const get = vi.spyOn(Storage.prototype, 'getItem');
    foreign(IGN, '1');
    foreign(IGN, null);
    expect(add.mock.calls.filter((c) => c[0] === 'storage')).toHaveLength(0);
    expect(get).not.toHaveBeenCalled();
    i.consent('granted');
    i.consent('denied');
    get.mockClear();
    foreign(IGN, '1');
    foreign(IGN, null);
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(Object.keys(window.localStorage)).toEqual([]);
  });

  it('no heartbeat while ignored by another tab', async () => {
    const i = mk();
    i.consent('granted');
    await settle();
    const n = fetchMock.mock.calls.length;
    foreign(IGN, '1');
    now += 130 * S;
    await vi.advanceTimersByTimeAsync(130 * S);
    expect(fetchMock.mock.calls.length).toBe(n);
    expect(i.state()).toBe('granted');
  });
});

describe('M2-03 clicks and forms through the instance', () => {
  const els: HTMLElement[] = [];
  const add = (html: string) => {
    const box = document.createElement('div');
    box.innerHTML = html;
    document.body.appendChild(box);
    els.push(box);
    return box;
  };
  const ofType = (t: string) => sent().filter((e) => e.type === t);
  // jsdom has no navigation: the page (host) cancels activation in the bubble phase; the SDK listens in capture
  const stop = (e: Event) => e.preventDefault();
  beforeEach(() => {
    document.addEventListener('click', stop);
    document.addEventListener('submit', stop);
    (window as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 16);
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
  });
  afterEach(() => {
    document.removeEventListener('click', stop);
    document.removeEventListener('submit', stop);
    for (const el of els.splice(0)) el.remove();
  });

  it('click on an outbound link inside a labeled, sectioned block → one click event, interactive, no text/id/class', async () => {
    add(`<section data-tm-section="contact"><a id="sentinel-id" class="sentinel-class" href="https://social.example/u?x=1" data-tm-click="insta">SENTINEL_TEXT</a></section>`);
    const i = make();
    i.consent('granted');
    (document.getElementById('sentinel-id') as HTMLElement).click();
    await settle();
    expect(ofType('click').map((e) => e.props)).toEqual([{ kind: 'outbound', host: 'social.example', label: 'insta', section: 'contact' }]);
    for (const raw of rawBodies) for (const s of ['SENTINEL_TEXT', 'sentinel-id', 'sentinel-class', 'u?x=1']) expect(raw).not.toContain(s);
  });

  it('clicks that are no kind and carry no label send nothing; the SDK never cancels the host action', async () => {
    add(`<button id="plain">x</button><a id="int" href="/next">n</a>`);
    const i = make();
    i.consent('granted');
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    document.getElementById('plain')!.dispatchEvent(ev);
    (document.getElementById('int') as HTMLElement).click();
    await settle();
    expect(ofType('click')).toEqual([]);
    expect(ev.defaultPrevented).toBe(true); // only the host's own listener cancelled it
  });

  it('form submit attempt → form stage submit with label and section; no field names or values', async () => {
    add(`<div data-tm-section="contact"><form id="f" data-tm-form="inquiry"><input name="email" value="sentinel.input@example.com"></form></div>`);
    const i = make();
    i.consent('granted');
    document.getElementById('f')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    expect(ofType('form').map((e) => e.props)).toEqual([{ stage: 'submit', form: 'inquiry', section: 'contact' }]);
    for (const raw of rawBodies) for (const s of ['sentinel.input', 'email']) expect(raw).not.toContain(s);
  });

  it('a data-tm-success element visible at load (thank-you page) → one form success, also with data-sections off', async () => {
    const box = add(`<p data-tm-success="inquiry">Thanks</p>`);
    const p = box.querySelector('p')!;
    p.getBoundingClientRect = () => ({ top: 100, bottom: 150, height: 50, left: 0, right: 1, width: 1, x: 0, y: 100, toJSON() {} }) as DOMRect;
    const i = make({ sections: false });
    i.consent('granted');
    await vi.advanceTimersByTimeAsync(40);
    window.dispatchEvent(new Event('scroll'));
    await settle();
    expect(ofType('form').map((e) => e.props)).toEqual([{ stage: 'success', form: 'inquiry' }]);
  });

  it('before consent and while ignored: nothing', async () => {
    add(`<a id="o" href="https://social.example/">o</a>`);
    const i = make();
    (document.getElementById('o') as HTMLElement).click();
    i.consent('granted');
    await settle();
    i.ignore(true);
    (document.getElementById('o') as HTMLElement).click();
    await settle();
    expect(ofType('click')).toEqual([]);
  });
});


describe('P-M2E-03 close-only: this tab’s visitor id withdrawn by another tab (ADR-009, privacy r1/r2)', () => {
  const S = 1000;
  const A = `tm_${SID}_anon`;
  const mk = (cfg: Record<string, unknown> = {}) => make(cfg, { mono: () => now });
  const ev = (key: string | null, oldValue: string | null, area: Storage = window.localStorage) =>
    window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue: null, storageArea: area }));
  /** What another tab's consent('denied') does: removes tm_<sid>_* (events may arrive in any order). */
  function otherTabDenies(order: string[] = ['ignore', 'anon', 'sess']) {
    const old = Object.fromEntries(Object.keys(window.localStorage).map((k) => [k, window.localStorage.getItem(k)]));
    for (const k of Object.keys(old)) if (k.startsWith(`tm_${SID}_`)) window.localStorage.removeItem(k);
    for (const n of order) ev(`tm_${SID}_${n}`, old[`tm_${SID}_${n}`] ?? null);
  }
  const keys = () => Object.keys(window.localStorage).sort();
  beforeEach(() => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  it('other tab denies (ignore-key event first): closed — no sends, no writes, no heartbeat, id null, commands no-op; storage untouched by this tab', async () => {
    const i = mk();
    i.consent('granted');
    await settle();
    i.ignore(true);
    i.ignore(false);
    const n = fetchMock.mock.calls.length;
    otherTabDenies(['ignore', 'anon', 'sess']);
    expect(i.state()).toBe('denied');
    i.track('after');
    i.ignore(true);
    window.dispatchEvent(new Event('pointerdown'));
    window.history.pushState(null, '', '/after');
    now += 200 * S;
    await vi.advanceTimersByTimeAsync(200 * S);
    window.dispatchEvent(new Event('pagehide'));
    await settle();
    expect(fetchMock.mock.calls.length).toBe(n);
    expect(keys()).toEqual([]);
    const ids: unknown[] = [];
    i.id((v: unknown) => ids.push(v));
    expect(ids).toEqual([null]);
  });

  it('another tab re-granted (anon replaced by another UUID) → closed; a later grant in another tab does not reactivate', async () => {
    const i = mk();
    i.consent('granted');
    await settle();
    const n = fetchMock.mock.calls.length;
    const mine = window.localStorage.getItem(A);
    window.localStorage.setItem(A, '00000000-0000-4000-8000-0000000000aa');
    window.dispatchEvent(new StorageEvent('storage', { key: A, oldValue: mine, newValue: '00000000-0000-4000-8000-0000000000aa', storageArea: window.localStorage }));
    expect(i.state()).toBe('denied');
    i.track('x');
    await settle();
    expect(fetchMock.mock.calls.length).toBe(n);
    expect(window.localStorage.getItem(A)).toBe('00000000-0000-4000-8000-0000000000aa'); // never overwritten
  });

  it('only an explicit consent("granted") in this tab resumes, adopting the stored visitor id', async () => {
    const i = mk();
    i.consent('granted');
    await settle();
    window.localStorage.setItem(A, '00000000-0000-4000-8000-0000000000bb');
    ev(A, 'x');
    i.consent('granted');
    await settle();
    expect(pageviews().at(-1)!.anon).toBe('00000000-0000-4000-8000-0000000000bb');
    expect(i.state()).toBe('granted');
  });

  it('no storage event yet (delayed / bfcache): input alone closes the tab at the session write; nothing written', async () => {
    const i = mk();
    i.consent('granted');
    await settle();
    window.localStorage.removeItem(A); // silently, no event
    window.localStorage.removeItem(`tm_${SID}_sess`);
    now += 2 * S;
    window.dispatchEvent(new Event('pointerdown'));
    expect(i.state()).toBe('denied');
    now += 130 * S;
    await vi.advanceTimersByTimeAsync(130 * S);
    expect(keys()).toEqual([]);
  });

  it.each([
    ['scheduled flush', async (i: Instance) => { i.track('q'); }],
    ['exit flush', async (i: Instance) => { i.track('q'); window.dispatchEvent(new Event('pagehide')); }],
    ['bfcache restore pageview', async () => { pageshow(true); }],
    ['SPA route', async () => { window.history.pushState(null, '', '/spa'); }],
  ])('silent revocation then %s → nothing sent, closed', async (_n, act) => {
    const i = mk();
    i.consent('granted');
    await settle();
    const n = fetchMock.mock.calls.length;
    window.localStorage.removeItem(A);
    await act(i);
    await settle();
    expect(fetchMock.mock.calls.length).toBe(n);
    expect(i.state()).toBe('denied');
  });

  it('a 503 retry after silent revocation is not sent', async () => {
    fetchMock.mockImplementationOnce(() => Promise.resolve(new Response('', { status: 503 })));
    const i = mk();
    i.consent('granted');
    await vi.advanceTimersByTimeAsync(1100);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    window.localStorage.removeItem(A);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(i.state()).toBe('denied');
  });

  it('SPA route after revocation does not create a new page instance or observers', async () => {
    const mo = vi.spyOn(window, 'MutationObserver');
    const i = mk();
    i.consent('granted');
    await settle();
    const made = mo.mock.calls.length;
    window.localStorage.removeItem(A);
    window.history.pushState(null, '', '/spa2');
    expect(mo.mock.calls.length).toBe(made);
    expect(i.state()).toBe('denied');
  });

  it('getItem throwing mid-session (persistent mode) fails closed', async () => {
    const i = mk();
    i.consent('granted');
    await settle();
    const n = fetchMock.mock.calls.length;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked later');
    });
    i.track('x');
    await settle();
    expect(fetchMock.mock.calls.length).toBe(n);
    expect(i.state()).toBe('denied');
  });

  it('memory mode (storage blocked at grant) is never closed by this rule', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    const i = mk();
    i.consent('granted');
    i.track('mem');
    await settle();
    expect(sent().map((e) => [e.type, e.idp])).toEqual([['pageview', 'memory'], ['custom', 'memory']]);
    expect(i.state()).toBe('granted');
  });

  it('other sites’ keys and sessionStorage events are ignored', async () => {
    const i = mk();
    i.consent('granted');
    await settle();
    window.localStorage.setItem(`tm_${OTHER}_anon`, 'x');
    ev(`tm_${OTHER}_anon`, 'y');
    window.dispatchEvent(new StorageEvent('storage', { key: null, storageArea: window.sessionStorage }));
    i.track('still');
    await settle();
    expect(sent().map((e) => e.type)).toEqual(['pageview', 'custom']);
    expect(i.state()).toBe('granted');
  });

  it('grant init: the visitor id written is gone on read-back (another tab withdrew) → closed, no pageview, not re-created', async () => {
    const real = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
      return k === A ? null : real.call(this, k);
    });
    const set = vi.spyOn(Storage.prototype, 'setItem');
    const i = mk();
    i.consent('granted');
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(i.state()).toBe('denied');
    expect(set.mock.calls.filter((c) => c[0] === A)).toHaveLength(1);
  });

  it('closing inside a flush (allow() → close → queue.clear) is safe', async () => {
    const i = mk();
    i.consent('granted');
    for (let k = 0; k < 48; k++) i.track('bulk'); // 49 queued with the pageview (the 50th would flush at once)
    window.localStorage.removeItem(A);
    expect(() => i.track('fiftieth')).not.toThrow(); // emit guard closes before building it
    await settle(); // the scheduled flush meets allow() === false on a cleared queue
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('P-M2E-03 grant read-back latch through the instance', () => {
  it('read-back null then the written id reappears → nothing sent, id null, no second anon write', async () => {
    const A = `tm_${SID}_anon`;
    const real = Storage.prototype.getItem;
    let backs = 0;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
      if (k === A && real.call(this, k) !== null && backs++ === 0) return null;
      return real.call(this, k);
    });
    const set = vi.spyOn(Storage.prototype, 'setItem');
    const i = make();
    i.consent('granted');
    i.track('x');
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    const ids: unknown[] = [];
    i.id((v: unknown) => ids.push(v));
    expect(ids).toEqual([null]);
    expect(set.mock.calls.filter((c) => c[0] === A)).toHaveLength(1);
  });
});
