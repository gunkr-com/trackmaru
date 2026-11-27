// npm ESM entry: init(SdkConfig) → instance with the same consent/signal gate as the snippet.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { init } from './index.ts';

const KEY = 'pk_AbCdEfGhIjKlMnOpQrStUvWx';
const SID = '00000000-0000-4000-8000-000000000100';
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  window.localStorage.clear();
  fetchMock = vi.fn(() => Promise.resolve(new Response('', { status: 202 })));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('init', () => {
  it('pending until consent; api defaults to the document origin (Q4)', async () => {
    const t = init({ key: KEY, storageId: SID });
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).not.toHaveBeenCalled();
    t.consent('granted');
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock.mock.calls[0]![0]).toBe(`${window.location.origin}/api/v1/collect`);
    t.consent('denied');
  });

  it('T-CFG-02: invalid input → disabled no-op instance, never throws, id → null', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const bad of [{}, { key: KEY }, { storageId: SID }, null, 'x', undefined, { key: KEY, storageId: SID, api: 'nope' }]) {
      const t = init(bad as never);
      const ids: unknown[] = [];
      expect(() => { t.consent('granted'); t.track('x'); t.ignore(true); t.scan(); t.id((v: unknown) => ids.push(v)); }).not.toThrow();
      expect(ids).toEqual([null]);
    }
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(err).not.toHaveBeenCalled();
    init({ storageId: SID, debug: true });
    expect(err).toHaveBeenCalled();
  });

  it('init itself never throws even if reading location fails', () => {
    vi.spyOn(window, 'location', 'get').mockImplementation(() => { throw new Error('x'); });
    expect(() => init({ key: KEY, storageId: SID })).not.toThrow();
  });
});
