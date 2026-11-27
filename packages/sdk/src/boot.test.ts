// tm.js boot: config from its own <script data-*> (copied by the stub), replay the stub queue, take over
// window.trackmaru. The consent decision still runs through the instance (signals re-checked: double gate).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bootTm } from './boot.ts';

const KEY = 'pk_AbCdEfGhIjKlMnOpQrStUvWx';
const SID = '00000000-0000-4000-8000-000000000100';
const API = 'http://api.localhost:5101';
type Tm = ((...a: unknown[]) => void) & { q?: unknown[][]; v?: string };
const w = window as unknown as Window & { trackmaru?: Tm };
let fetchMock: ReturnType<typeof vi.fn>;

function script(attrs: Record<string, string>, src = `${API}/s/v1/tm.js`) {
  const s = document.createElement('script');
  for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
  s.setAttribute('src', src);
  return s;
}
const base = { 'data-key': KEY, 'data-storage-id': SID, 'data-api': API };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  delete w.trackmaru;
  window.localStorage.clear();
  fetchMock = vi.fn(() => Promise.resolve(new Response('', { status: 202 })));
  vi.stubGlobal('fetch', fetchMock);
  Object.defineProperty(navigator, 'globalPrivacyControl', { value: undefined, configurable: true });
});
afterEach(() => {
  try { w.trackmaru?.('consent', 'denied'); } catch { /* */ }
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('bootTm', () => {
  it('replays the stub queue (grant → pageview) and replaces window.trackmaru', async () => {
    const ids: unknown[] = [];
    const stubFn = Object.assign(() => {}, { q: [['consent', 'granted'], ['track', 'signup'], ['id', (v: unknown) => ids.push(v)]] as unknown[][] });
    w.trackmaru = stubFn as Tm;
    bootTm(window, script(base), '0.1.0');
    expect(w.trackmaru).not.toBe(stubFn);
    expect(w.trackmaru!.v).toBe('0.1.0');
    expect(w.trackmaru!.q).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe(`${API}/api/v1/collect`);
    const body = JSON.parse(init.body as string);
    expect(body.sdk).toBe('0.1.0');
    expect(body.events.map((e: { type: string }) => e.type)).toEqual(['pageview', 'custom']);
    expect(ids).toEqual([window.localStorage.getItem(`tm_${SID}_anon`)]);
  });

  it('without a stub queue (tm.js included directly) it stays pending until consent', async () => {
    bootTm(window, script(base), '0.1.0');
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    w.trackmaru!('consent', 'granted');
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('double gate: a queued grant under GPC is still blocked by the SDK', async () => {
    Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true });
    w.trackmaru = Object.assign(() => {}, { q: [['consent', 'granted']] }) as Tm;
    bootTm(window, script(base), '0.1.0');
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a second tm.js on the page does nothing', () => {
    bootTm(window, script(base), '0.1.0');
    const first = w.trackmaru;
    bootTm(window, script(base), '0.1.0');
    expect(w.trackmaru).toBe(first);
  });

  it('no data-api on tm.js → its own src origin', async () => {
    const { ['data-api']: _a, ...noApi } = base;
    void _a;
    w.trackmaru = Object.assign(() => {}, { q: [['consent', 'granted']] }) as Tm;
    bootTm(window, script(noApi, 'http://cdn.localhost:5300/s/v1/tm.js'), '0.1.0');
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock.mock.calls[0]![0]).toBe('http://cdn.localhost:5300/api/v1/collect');
  });

  it('invalid config → no-op handler, unknown commands and bad args never throw', async () => {
    w.trackmaru = Object.assign(() => {}, { q: [['consent', 'granted'], ['nope'], [42]] }) as Tm;
    expect(() => bootTm(window, script({ 'data-key': KEY }), '0.1.0')).not.toThrow();
    expect(() => { w.trackmaru!(); w.trackmaru!('track'); w.trackmaru!('id', 1); }).not.toThrow();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(() => bootTm(window, null, '0.1.0')).not.toThrow();
  });
});

describe('PR2-01 handoff with the real stub + boot', () => {
  async function stubAndGrant(grant: (stub: Tm) => void = (st) => st('consent', 'granted')) {
    const { installStub } = await import('./stub-core.ts');
    document.head.innerHTML = '';
    const stubEl = script(base);
    stubEl.removeAttribute('src');
    installStub(window, stubEl);
    const stub = w.trackmaru!;
    grant(stub);
    const el = document.querySelector('script[src$="/s/v1/tm.js"]') as HTMLScriptElement;
    return { stub, el };
  }
  const ours = () => Object.keys(window.localStorage).filter((k) => k.startsWith(`tm_${SID}_`));

  it('boot connects through currentScript: one pageview, window.trackmaru identity kept', async () => {
    const { stub, el } = await stubAndGrant();
    bootTm(window, el, '0.1.0');
    expect(w.trackmaru).toBe(stub);
    expect(w.trackmaru!.v).toBe('0.1.0');
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stale stub reference deny after boot → no further collect, no keys, id null', async () => {
    const { stub, el } = await stubAndGrant();
    bootTm(window, el, '0.1.0');
    await vi.advanceTimersByTimeAsync(5000);
    stub('consent', 'denied');
    window.history.pushState(null, '', '/after-deny');
    stub('track', 'x');
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(ours()).toEqual([]);
    const ids: unknown[] = [];
    stub('id', (v: unknown) => ids.push(v));
    expect(ids).toEqual([null]);
    window.history.replaceState(null, '', '/');
  });

  it('(a) wrapper before load: grant through the wrapper → collected, no recursion', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { el } = await stubAndGrant((stub) => {
      w.trackmaru = Object.assign((...a: unknown[]) => stub(...a), {}) as Tm;
      w.trackmaru('consent', 'granted');
    });
    expect(el).not.toBeNull();
    bootTm(window, el, '0.1.0');
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(errSpy).not.toHaveBeenCalled();
  });

  it('(b) wrapper after load: deny through the wrapper or the captured stub stops the instance', async () => {
    for (const via of ['wrapper', 'stub'] as const) {
      fetchMock.mockClear();
      window.localStorage.clear();
      delete w.trackmaru;
      const { stub, el } = await stubAndGrant();
      bootTm(window, el, '0.1.0');
      await vi.advanceTimersByTimeAsync(5000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const wrapper = Object.assign((...a: unknown[]) => stub(...a), {}) as Tm;
      w.trackmaru = wrapper;
      (via === 'wrapper' ? wrapper : stub)('consent', 'denied');
      window.history.pushState(null, '', `/after-${via}`);
      await vi.advanceTimersByTimeAsync(5000);
      expect(fetchMock, via).toHaveBeenCalledTimes(1);
      expect(ours(), via).toEqual([]);
      const ids: unknown[] = [];
      wrapper('id', (v: unknown) => ids.push(v));
      stub('id', (v: unknown) => ids.push(v));
      expect(ids, via).toEqual([null, null]);
      stub('consent', 'denied');
    }
    window.history.replaceState(null, '', '/');
  });
});
