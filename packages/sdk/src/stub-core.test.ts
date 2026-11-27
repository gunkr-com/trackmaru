// Inline stub (sdk-api.md §1): command queue + consent gate only. No request of any kind before consent; signals
// are checked BEFORE the script is inserted; the loader is private (no public load); denied clears only
// tm_<storage id>_*; invalid installs are a silent no-op. Browser behaviour of the built file: e2e B-* tests.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installStub } from './stub-core.ts';

const KEY = 'pk_AbCdEfGhIjKlMnOpQrStUvWx';
const SID = '00000000-0000-4000-8000-000000000100';
const OTHER = '00000000-0000-4000-8000-000000000200';
const API = 'http://api.localhost:5101';
type Tm = ((...a: unknown[]) => void) & { q?: unknown[][]; load?: unknown };
const w = window as unknown as Window & { trackmaru?: Tm };

function stubScript(attrs: Record<string, string>, src?: string): HTMLScriptElement {
  const s = document.createElement('script');
  for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
  if (src) s.setAttribute('src', src);
  return s;
}
const base = { 'data-key': KEY, 'data-storage-id': SID, 'data-api': API };
const inserted = () => Array.from(document.querySelectorAll('script[src$="/s/v1/tm.js"]')) as HTMLScriptElement[];
const tm = () => w.trackmaru!;

beforeEach(() => {
  delete w.trackmaru;
  document.head.innerHTML = '';
  window.localStorage.clear();
  Object.defineProperty(navigator, 'globalPrivacyControl', { value: undefined, configurable: true });
  Object.defineProperty(navigator, 'doNotTrack', { value: null, configurable: true });
});
afterEach(() => vi.restoreAllMocks());

describe('stub gate', () => {
  it('defines window.trackmaru only; no public loader', () => {
    const before = new Set(Object.keys(window));
    installStub(window, stubScript(base));
    const added = Object.keys(window).filter((k) => !before.has(k));
    expect(added).toEqual(['trackmaru']);
    expect(typeof tm()).toBe('function');
    expect(tm().load).toBeUndefined();
  });

  it('pending: no script, no storage; track/ignore/scan dropped; id → null', () => {
    installStub(window, stubScript(base));
    const ids: unknown[] = [];
    tm()('track', 'x');
    tm()('ignore', true);
    tm()('scan');
    tm()('id', (v: unknown) => ids.push(v));
    expect(inserted()).toHaveLength(0);
    expect(window.localStorage.length).toBe(0);
    expect(ids).toEqual([null]);
    expect(tm().q).toEqual([]);
  });

  it('granted: one async no-referrer script to <api>/s/v1/tm.js carrying the data-* attributes', () => {
    installStub(window, stubScript({ ...base, 'data-query-allow': 'lang', 'data-hash-routing': 'on', 'data-debug': 'on', 'data-respect-signals': 'false' }));
    tm()('consent', 'granted');
    const [s] = inserted();
    expect(inserted()).toHaveLength(1);
    expect(s!.getAttribute('src')).toBe(`${API}/s/v1/tm.js`);
    expect(s!.getAttribute('referrerpolicy')).toBe('no-referrer'); // attribute: works in every engine
    expect(s!.async).toBe(true);
    for (const [k, v] of Object.entries({ ...base, 'data-query-allow': 'lang', 'data-hash-routing': 'on', 'data-debug': 'on', 'data-respect-signals': 'false' })) {
      expect(s!.getAttribute(k)).toBe(v);
    }
    expect(tm().q).toEqual([['consent', 'granted']]);
  });

  it('after grant, commands queue for tm.js; a second grant inserts nothing', () => {
    installStub(window, stubScript(base));
    tm()('consent', 'granted');
    const cb = () => {};
    tm()('track', 'signup', { plan: 'basic' });
    tm()('id', cb);
    tm()('consent', 'granted');
    expect(inserted()).toHaveLength(1);
    expect(tm().q).toEqual([['consent', 'granted'], ['track', 'signup', { plan: 'basic' }], ['id', cb], ['consent', 'granted']]);
  });

  it('Q4: no data-api → inline stub uses the document origin; external stub uses its src origin', () => {
    const { ['data-api']: _drop, ...noApi } = base;
    void _drop;
    installStub(window, stubScript(noApi));
    tm()('consent', 'granted');
    expect(inserted()[0]!.getAttribute('src')).toBe(`${window.location.origin}/s/v1/tm.js`);
    expect(inserted()[0]!.getAttribute('data-api')).toBe(window.location.origin);
    delete w.trackmaru;
    document.head.innerHTML = '';
    installStub(window, stubScript(noApi, 'http://cdn.localhost:5300/js/tm-stub.js'));
    tm()('consent', 'granted');
    expect(inserted()[0]!.getAttribute('src')).toBe('http://cdn.localhost:5300/s/v1/tm.js');
  });
});

describe('signals before insertion (FX-05)', () => {
  it('GPC true → blocked: no script, id null, later commands dropped', () => {
    Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true });
    installStub(window, stubScript(base));
    tm()('consent', 'granted');
    const ids: unknown[] = [];
    tm()('id', (v: unknown) => ids.push(v));
    tm()('track', 'x');
    expect(inserted()).toHaveLength(0);
    expect(ids).toEqual([null]);
    expect(tm().q).toEqual([]);
  });

  it("DNT '1' → blocked; DNT 'unspecified' → loads", () => {
    Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
    installStub(window, stubScript(base));
    tm()('consent', 'granted');
    expect(inserted()).toHaveLength(0);
    delete w.trackmaru;
    Object.defineProperty(navigator, 'doNotTrack', { value: 'unspecified', configurable: true });
    installStub(window, stubScript(base));
    tm()('consent', 'granted');
    expect(inserted()).toHaveLength(1);
  });

  it('data-respect-signals="false" → signals ignored', () => {
    Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true });
    installStub(window, stubScript({ ...base, 'data-respect-signals': 'false' }));
    tm()('consent', 'granted');
    expect(inserted()).toHaveLength(1);
  });
});

describe('denied', () => {
  it("clears the queue and only this site's tm_<sid>_* keys; id → null", () => {
    window.localStorage.setItem(`tm_${SID}_anon`, 'x');
    window.localStorage.setItem(`tm_${OTHER}_anon`, 'other');
    installStub(window, stubScript(base));
    tm()('consent', 'granted');
    tm()('track', 'a');
    tm()('consent', 'denied');
    const ids: unknown[] = [];
    tm()('id', (v: unknown) => ids.push(v));
    expect(tm().q).toEqual([]);
    expect(Object.keys(window.localStorage)).toEqual([`tm_${OTHER}_anon`]);
    expect(ids).toEqual([null]);
  });

  it('grant after deny queues a new grant without a second script', () => {
    installStub(window, stubScript(base));
    tm()('consent', 'granted');
    tm()('consent', 'denied');
    tm()('consent', 'granted');
    expect(inserted()).toHaveLength(1);
    expect(tm().q).toEqual([['consent', 'granted']]);
  });
});

describe('invalid installs (C-05)', () => {
  const bad: Record<string, string>[] = [
    {},
    { 'data-key': KEY, 'data-api': API },
    { 'data-storage-id': SID, 'data-api': API },
    { ...base, 'data-key': 'pk_short' },
    { ...base, 'data-storage-id': '00000000-0000-4000-8000-00000000010A' },
    { ...base, 'data-storage-id': KEY },
    { ...base, 'data-api': 'http://api.localhost:5101/' },
    { ...base, 'data-api': '' },
  ];
  it('no script on grant, no storage, no throw, id → null, silent without debug', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const attrs of bad) {
      delete w.trackmaru;
      installStub(window, stubScript(attrs));
      const ids: unknown[] = [];
      expect(() => {
        tm()('consent', 'granted');
        tm()('track', 'x');
        tm()('id', (v: unknown) => ids.push(v));
        tm()('consent', 'denied');
      }).not.toThrow();
      expect(ids, JSON.stringify(attrs)).toEqual([null]);
    }
    expect(inserted()).toHaveLength(0);
    expect(window.localStorage.length).toBe(0);
    expect(err).not.toHaveBeenCalled();
  });

  it('debug on → console error', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    installStub(window, stubScript({ 'data-debug': 'on' }));
    expect(err).toHaveBeenCalled();
  });
});

describe('isolation', () => {
  it('bad arguments and a throwing id callback never throw', () => {
    installStub(window, stubScript(base));
    expect(() => {
      tm()();
      tm()('consent', 42);
      tm()('nope');
      tm()('id', 'x');
      tm()('id', () => { throw new Error('host'); });
    }).not.toThrow();
  });

  it('no currentScript (e.g. type=module) → nothing installed, no throw', () => {
    expect(() => installStub(window, null)).not.toThrow();
    expect(w.trackmaru).toBeUndefined();
  });

  it('an existing window.trackmaru (SDK already loaded or a second snippet) is left alone', () => {
    const existing = Object.assign(() => {}, { q: [] });
    w.trackmaru = existing as Tm;
    installStub(window, stubScript(base));
    expect(w.trackmaru).toBe(existing);
  });

  it('a throwing localStorage on deny is contained', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('blocked'); });
    installStub(window, stubScript(base));
    expect(() => tm()('consent', 'denied')).not.toThrow();
  });
});

describe('PR2-01 handoff: tm.js connects to the stub through the inserted script element (no global lookup)', () => {
  type Connect = (h: (...a: unknown[]) => void, v: string) => unknown[][];
  const connectOf = () => (inserted()[0] as unknown as { tmc?: Connect }).tmc;

  it('the inserted script carries a connect function; window.trackmaru keeps its identity', () => {
    installStub(window, stubScript(base));
    const stub = tm();
    stub('consent', 'granted');
    stub('track', 'early');
    expect(typeof connectOf()).toBe('function');
    const got: unknown[][] = [];
    const pending = connectOf()!((...a) => void got.push(a), '0.1.0');
    expect(pending).toEqual([['consent', 'granted'], ['track', 'early']]);
    expect(stub.q).toEqual([]);
    expect(w.trackmaru).toBe(stub);
    expect((stub as unknown as { v?: string }).v).toBe('0.1.0');
    const cb = () => {};
    stub('consent', 'denied');
    stub('id', cb);
    expect(got).toEqual([['consent', 'denied'], ['id', cb]]);
  });

  it('(a) host wrapper installed before tm.js: grant through the wrapper inserts once, no recursion', () => {
    installStub(window, stubScript(base));
    const orig = tm();
    let wrapperCalls = 0;
    w.trackmaru = Object.assign((...a: unknown[]) => { wrapperCalls++; return orig(...a); }, { q: [] }) as Tm;
    w.trackmaru('consent', 'granted');
    orig('track', 'x');
    expect(wrapperCalls).toBe(1);
    expect(inserted()).toHaveLength(1);
    expect(orig.q).toEqual([['consent', 'granted'], ['track', 'x']]);
  });

  it('(b) host wrapper installed after tm.js connected: the captured stub still reaches the delegate', () => {
    installStub(window, stubScript(base));
    const captured = tm();
    captured('consent', 'granted');
    const got: unknown[][] = [];
    connectOf()!((...a) => void got.push(a), '0.1.0');
    let wrapperCalls = 0;
    w.trackmaru = Object.assign((...a: unknown[]) => { wrapperCalls++; return captured(...a); }, { q: [] }) as Tm;
    captured('consent', 'denied');
    w.trackmaru('id', 1);
    expect(got).toEqual([['consent', 'denied'], ['id', 1]]);
    expect(wrapperCalls).toBe(1);
  });

  it('connect works once; a second call returns nothing and does not replace the delegate', () => {
    installStub(window, stubScript(base));
    tm()('consent', 'granted');
    const a: unknown[][] = [];
    const b: unknown[][] = [];
    connectOf()!((...x) => void a.push(x), '0.1.0');
    expect(connectOf()!((...x) => void b.push(x), '9')).toEqual([]);
    tm()('track', 'y');
    expect(a).toEqual([['track', 'y']]);
    expect(b).toEqual([]);
  });

  it('a throwing delegate never reaches the host', () => {
    installStub(window, stubScript(base));
    tm()('consent', 'granted');
    connectOf()!(() => { throw new Error('sdk'); }, '0.1.0');
    expect(() => tm()('track', 'x')).not.toThrow();
  });
});
