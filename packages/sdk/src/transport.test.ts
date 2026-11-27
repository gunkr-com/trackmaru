// Queue, batching and transport (sdk-api.md §6, constants ingest.* and sdk.transport / exit_flush_*).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONSTANTS } from '@trackmaru/contracts/constants';
import { createQueue, type QueueOptions } from './transport.ts';

const MAX_EVENTS = CONSTANTS.ingest.max_events_per_batch;
const MAX_BODY = CONSTANTS.ingest.max_body_bytes;
const EXIT_MAX = CONSTANTS.sdk.exit_flush_max_bytes;
const KEY = 'pk_AbCdEfGhIjKlMnOpQrStUvWx';
const URL_ = 'http://api.localhost:5101/api/v1/collect';

type Call = { url: string; init: RequestInit; body: { k: string; v: number; sdk: string; sent_at: number; events: { id: string; pad?: string }[] } };
let calls: Call[];
let respond: (c: Call) => Promise<Response>;

const fakeFetch = vi.fn((url: string, init: RequestInit) => {
  const c: Call = { url, init, body: JSON.parse(init.body as string) };
  calls.push(c);
  return respond(c);
});
const bytes = (c: Call) => new TextEncoder().encode(c.init.body as string).length;
const ev = (i: number, padLen = 0) => ({ id: `e${i}`, ...(padLen ? { pad: 'x'.repeat(padLen) } : {}) });

function q(extra: Partial<QueueOptions> = {}) {
  return createQueue({ url: URL_, key: KEY, sdk: '0.1.0', fetch: fakeFetch as unknown as typeof fetch, now: () => 1_700_000_000_000, ...extra });
}

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  fakeFetch.mockClear();
  respond = () => Promise.resolve(new Response('{"accepted":1,"rejected":[]}', { status: 202 }));
});
afterEach(() => vi.useRealTimers());

describe('T-BODY-01 request shape', () => {
  it('fetch keepalive/cors/omit/no-referrer, text/plain string body {k,v,sdk,sent_at,events} only', async () => {
    const queue = q();
    queue.push(ev(1));
    queue.flush();
    expect(calls).toHaveLength(1);
    const c = calls[0]!;
    expect(c.url).toBe(URL_);
    expect(c.init).toMatchObject({ method: 'POST', keepalive: true, mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
    expect(c.init.headers).toEqual({ 'Content-Type': 'text/plain;charset=UTF-8' });
    expect(typeof c.init.body).toBe('string');
    expect(Object.keys(c.body).sort()).toEqual(['events', 'k', 'sdk', 'sent_at', 'v']);
    expect(c.body).toMatchObject({ k: KEY, v: 2, sdk: '0.1.0', sent_at: 1_700_000_000_000, events: [{ id: 'e1' }] }); // v = contract major 2 (contracts r2)
  });

  it('never calls navigator.sendBeacon', () => {
    const spy = vi.fn();
    Object.defineProperty(navigator, 'sendBeacon', { value: spy, configurable: true });
    const queue = q();
    for (let i = 0; i < 120; i++) queue.push(ev(i));
    queue.flush();
    queue.exitFlush();
    expect(spy).not.toHaveBeenCalled();
  });

  it('does not send an empty batch', () => {
    q().flush();
    expect(calls).toHaveLength(0);
  });
});

describe('T-Q-01 batching', () => {
  it('debounced flush after push', async () => {
    const queue = q({ flushDelayMs: 1000 });
    queue.push(ev(1));
    queue.push(ev(2));
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body.events.map((e) => e.id)).toEqual(['e1', 'e2']);
  });

  it(`at most ${MAX_EVENTS} events per batch; reaching ${MAX_EVENTS} flushes at once`, () => {
    const queue = q({ flushDelayMs: 10_000 });
    for (let i = 0; i < 120; i++) queue.push(ev(i));
    expect(calls.length).toBeGreaterThanOrEqual(2);
    queue.flush();
    expect(calls.map((c) => c.body.events.length)).toEqual([50, 50, 20]);
    expect(calls.flatMap((c) => c.body.events.map((e) => e.id))).toEqual(Array.from({ length: 120 }, (_, i) => `e${i}`));
  });

  it(`body ≤ ${MAX_BODY} bytes per batch; bytes in flight ≤ ${EXIT_MAX} even outside an exit`, async () => {
    const queue = q({ flushDelayMs: 10_000 });
    for (let i = 0; i < 8; i++) queue.push(ev(i, 9_000)); // ~9 KiB each (worst case engagement size, V-02)
    queue.flush();
    expect(calls.reduce((s, c) => s + bytes(c), 0)).toBeLessThanOrEqual(EXIT_MAX); // rest waits for settle
    await vi.advanceTimersByTimeAsync(20_000);
    for (const c of calls) expect(bytes(c)).toBeLessThanOrEqual(MAX_BODY);
    expect(calls.flatMap((c) => c.body.events).length).toBe(8);
  });

  it('a single event that can never fit is dropped instead of blocking the queue', () => {
    const queue = q({ flushDelayMs: 10_000 });
    queue.push(ev(1, MAX_BODY));
    queue.push(ev(2));
    queue.flush();
    expect(calls.flatMap((c) => c.body.events.map((e) => e.id))).toEqual(['e2']);
  });

  it('non-ASCII payload is measured in UTF-8 bytes', () => {
    const queue = q({ flushDelayMs: 10_000 });
    for (let i = 0; i < 6; i++) queue.push({ id: `e${i}`, pad: '가'.repeat(3_000) }); // 9000 B each in UTF-8
    queue.flush();
    for (const c of calls) expect(bytes(c)).toBeLessThanOrEqual(MAX_BODY);
  });
});

describe('T-RETRY-01', () => {
  for (const [label, r] of [
    ['network error', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['429', () => Promise.resolve(new Response('', { status: 429 }))],
    ['503', () => Promise.resolve(new Response('', { status: 503 }))],
  ] as const) {
    it(`${label}: retried once with the same ids, then dropped`, async () => {
      respond = r as () => Promise<Response>;
      const queue = q({ flushDelayMs: 1000, retryDelayMs: 3000 });
      queue.push(ev(1));
      queue.flush();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(3000);
      expect(calls).toHaveLength(2);
      expect(calls[1]!.body.events.map((e) => e.id)).toEqual(['e1']);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toHaveLength(2);
      expect(queue.size()).toBe(0);
    });
  }

  for (const status of [400, 403, 413]) {
    it(`${status}: no retry`, async () => {
      respond = () => Promise.resolve(new Response('', { status }));
      const queue = q({ retryDelayMs: 3000 });
      queue.push(ev(1));
      queue.flush();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toHaveLength(1);
      expect(queue.size()).toBe(0);
    });
  }

  it('a synchronous fetch throw is contained and retried once', async () => {
    let n = 0;
    const throwing = vi.fn(() => { n++; throw new TypeError('quota'); });
    const queue = q({ fetch: throwing as unknown as typeof fetch, retryDelayMs: 100 });
    queue.push(ev(1));
    expect(() => queue.flush()).not.toThrow();
    await vi.advanceTimersByTimeAsync(1000);
    expect(n).toBe(2);
  });
});

describe('T-EXIT-01 exit flush', () => {
  it(`drains once within ${EXIT_MAX} bytes; leftover stays queued`, () => {
    const queue = q({ flushDelayMs: 10_000 });
    for (let i = 0; i < 12; i++) queue.push(ev(i, 9_000));
    queue.exitFlush();
    const sent = calls.reduce((s, c) => s + bytes(c), 0);
    expect(sent).toBeLessThanOrEqual(EXIT_MAX);
    expect(sent).toBeGreaterThan(EXIT_MAX - MAX_BODY);
    expect(queue.size()).toBeGreaterThan(0);
  });

  it('a second exit handler in the same exit sends only new events and shares the budget', () => {
    const queue = q({ flushDelayMs: 10_000 });
    for (let i = 0; i < 3; i++) queue.push(ev(i, 9_000));
    queue.exitFlush(); // pagehide
    const first = calls.length;
    queue.exitFlush(); // visibilitychange(hidden): nothing new
    expect(calls.length).toBe(first);
    for (let i = 3; i < 12; i++) queue.push(ev(i, 9_000));
    queue.exitFlush();
    expect(calls.reduce((s, c) => s + bytes(c), 0)).toBeLessThanOrEqual(EXIT_MAX);
  });

  it('bytes still in flight before the exit count toward the exit budget', () => {
    respond = () => new Promise(() => {}); // never settles
    const queue = q({ flushDelayMs: 10_000 });
    for (let i = 0; i < 3; i++) queue.push(ev(i, 9_000));
    queue.flush();
    const before = calls.reduce((s, c) => s + bytes(c), 0);
    for (let i = 3; i < 12; i++) queue.push(ev(i, 9_000));
    queue.exitFlush();
    expect(calls.reduce((s, c) => s + bytes(c), 0)).toBeLessThanOrEqual(EXIT_MAX);
    expect(before).toBeGreaterThan(0);
  });

  it('bytes of a request that settled < 1 s ago still count (Chromium releases the keepalive quota late, V-02)', async () => {
    const queue = q({ flushDelayMs: 10_000 });
    for (let i = 0; i < 6; i++) queue.push(ev(i, 9_000));
    queue.flush(); // 2 batches ≈ 54 KB
    const before = calls.length;
    await vi.advanceTimersByTimeAsync(10); // responses arrive
    for (let i = 6; i < 12; i++) queue.push(ev(i, 9_000));
    queue.exitFlush(); // within the release window: nothing more may go out
    expect(calls.length).toBe(before);
    await vi.advanceTimersByTimeAsync(1_000); // quota released
    queue.resetExit();
    queue.flush();
    expect(calls.length).toBeGreaterThan(before);
  });

  it('resetExit (page visible again / bfcache restore) starts a new budget and flushes leftovers', async () => {
    const queue = q({ flushDelayMs: 1000 });
    for (let i = 0; i < 12; i++) queue.push(ev(i, 9_000));
    queue.exitFlush();
    await vi.advanceTimersByTimeAsync(0); // first requests settle
    const left = queue.size();
    expect(left).toBeGreaterThan(0);
    queue.resetExit();
    queue.flush();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(queue.size()).toBe(0);
    expect(calls.flatMap((c) => c.body.events).length).toBe(12);
  });
});

describe('clear (consent denied)', () => {
  it('drops queued events and cancels timers', async () => {
    const queue = q({ flushDelayMs: 1000 });
    queue.push(ev(1));
    queue.clear();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(0);
    expect(queue.size()).toBe(0);
  });
  it('a retry scheduled before clear does not fire', async () => {
    respond = () => Promise.reject(new TypeError('x'));
    const queue = q({ retryDelayMs: 1000 });
    queue.push(ev(1));
    queue.flush();
    await vi.advanceTimersByTimeAsync(0);
    queue.clear();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(1);
  });
});

describe('has(id): is an event still waiting in the queue (M2-01 ignore handling)', () => {
  it('true while queued, false once handed to fetch or cleared', () => {
    const queue = q();
    queue.push(ev(1));
    expect(queue.has('e1')).toBe(true);
    expect(queue.has('e2')).toBe(false);
    queue.flush();
    expect(queue.has('e1')).toBe(false);
    queue.push(ev(2));
    queue.clear();
    expect(queue.has('e2')).toBe(false);
  });
});

describe('allow(): checked at the head of every flush and right before each fetch (P-M2E-03)', () => {
  it('false → the queue is cleared and nothing is sent (scheduled flush, exitFlush, full batch)', async () => {
    let ok = false;
    const queue = q({ allow: () => ok });
    queue.push(ev(1));
    await vi.advanceTimersByTimeAsync(2000);
    queue.push(ev(2));
    queue.exitFlush();
    for (let i = 0; i < MAX_EVENTS; i++) queue.push(ev(10 + i));
    expect(calls).toHaveLength(0);
    expect(queue.size()).toBe(0);
    ok = true;
    queue.push(ev(3));
    queue.flush();
    expect(calls.map((c) => c.body.events.map((e) => e.id))).toEqual([['e3']]);
  });

  it('a retry after 503 is blocked when allow() turned false meanwhile', async () => {
    let ok = true;
    respond = () => Promise.resolve(new Response('', { status: 503 }));
    const queue = q({ allow: () => ok });
    queue.push(ev(1));
    queue.flush();
    expect(calls).toHaveLength(1);
    ok = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toHaveLength(1);
    expect(queue.size()).toBe(0);
  });

  it('checked before each fetch inside one flush (several batches)', () => {
    let n = 0;
    const queue = q({ allow: () => ++n <= 2 }); // 50th push flushes: head check (1) + its batch (2) allowed
    for (let i = 0; i < MAX_EVENTS + 5; i++) queue.push(ev(i, 0));
    queue.flush(); // head check (3) refused → the 5 left are dropped
    expect(calls).toHaveLength(1);
    expect(queue.size()).toBe(0);
  });
});
