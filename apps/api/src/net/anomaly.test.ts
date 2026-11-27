// M2-06 suspicious-volume counter: events per (site, peer) per fixed minute window, keyed by HMAC with an in-memory
// rotating salt like the rate limiter (R2-03): the peer address is never kept in clear, written or logged.
import { describe, expect, it } from 'vitest';
import { createEventCounter } from './anomaly.ts';

const clockAt = (ms: number) => {
  let now = ms;
  return { clock: { now: () => new Date(now) }, set: (v: number) => (now = v) };
};

describe('createEventCounter', () => {
  it('adds events per id within the current minute and resets in the next window', () => {
    const t = clockAt(Date.parse('2026-11-25T00:00:10Z'));
    const c = createEventCounter({ windowMs: 60_000, clock: t.clock });
    expect(c.add('site|peer-a', 2)).toBe(2);
    expect(c.add('site|peer-a', 2)).toBe(4);
    expect(c.add('site|peer-b', 1)).toBe(1);
    t.set(Date.parse('2026-11-25T00:01:00Z'));
    expect(c.add('site|peer-a', 1)).toBe(1);
  });
  it('keeps only HMAC keys (no clear peer text) and clears them when the salt rotates', () => {
    const t = clockAt(Date.parse('2026-11-25T00:00:00Z'));
    const c = createEventCounter({ windowMs: 60_000, rotateMs: 3_600_000, clock: t.clock });
    c.add('site|198.51.100.7', 3);
    expect(c.debugKeys().join()).not.toContain('198.51.100.7');
    expect(c.debugKeys()[0]).toMatch(/^[0-9a-f]{64}$/);
    t.set(Date.parse('2026-11-25T01:00:00Z'));
    expect(c.add('site|198.51.100.7', 1)).toBe(1);
    expect(c.debugKeys()).toHaveLength(1);
  });
  // BE-M2-ANOM01 (same policy as RATE-MEM01): at most 50,000 keys; Map order is last (re)insertion order, which follows
  // the window start, so eviction from the front drops stale windows first, then the oldest key of the current window,
  // with O(1) work per add (no full-map scan). Trade-off: more than 50,000 distinct (site, peer) ids in one window
  // reset the count of the oldest id of that window.
  it('ANOM01: 50,001 distinct ids in one window keep exactly 50,000 keys; the newest keeps its count, the oldest restarts', () => {
    const t = clockAt(Date.parse('2026-11-25T00:00:10Z'));
    const c = createEventCounter({ windowMs: 60_000, clock: t.clock });
    for (let i = 0; i <= 50_000; i++) c.add(`id-${i}`, 3);
    expect(c.debugKeys().length).toBe(50_000);
    expect(c.add('id-50000', 1)).toBe(4);
    expect(c.add('id-0', 1)).toBe(1);
    expect(c.debugKeys().length).toBe(50_000);
  });
  it('ANOM01: stale windows are evicted before keys of the current window', () => {
    const t = clockAt(Date.parse('2026-11-25T00:00:10Z'));
    const c = createEventCounter({ windowMs: 60_000, clock: t.clock });
    c.add('keep', 1);
    for (let i = 1; i < 50_000; i++) c.add(`old-${i}`, 1);
    t.set(Date.parse('2026-11-25T00:01:10Z'));
    expect(c.add('keep', 1)).toBe(1);
    expect(c.add('new', 1)).toBe(1);
    expect(c.debugKeys().length).toBe(50_000);
    expect(c.add('keep', 2)).toBe(3);
  });
  it('ANOM01: adds past the cap do not rescan the whole map (50,000 extra distinct ids stay fast)', () => {
    const t = clockAt(Date.parse('2026-11-25T00:00:10Z'));
    const c = createEventCounter({ windowMs: 60_000, clock: t.clock });
    for (let i = 0; i < 50_000; i++) c.add(`fill-${i}`, 1);
    const t0 = performance.now();
    for (let i = 0; i < 50_000; i++) c.add(`more-${i}`, 1);
    const ms = performance.now() - t0;
    expect(c.debugKeys().length).toBe(50_000);
    expect(ms).toBeLessThan(3_000); // same bound as RATE-MEM01; QA measured 7,711 ms with the full scan
  }, 120_000);
  it('refuses a salt rotation longer than 24 h', () => {
    expect(() => createEventCounter({ windowMs: 60_000, rotateMs: 86_400_001, clock: { now: () => new Date() } })).toThrow(/24 h/);
  });
});
