// U-RL (§6.5, R2-03): fixed one-minute windows keyed by HMAC(id, in-memory salt); salt rotates (≤ 24 h);
// nothing derived from the raw id is kept in readable form.
import { describe, expect, it } from 'vitest';
import { createRateLimiter } from './ratelimit.ts';

function clock(start = Date.parse('2026-11-20T00:00:00Z')) {
  let t = start;
  return { now: () => new Date(t), advance: (ms: number) => (t += ms) };
}

describe('createRateLimiter', () => {
  it('allows `limit` hits per window, then refuses with Retry-After seconds', () => {
    const c = clock();
    const rl = createRateLimiter({ limit: 3, windowMs: 60_000, clock: c });
    expect([1, 2, 3].map(() => rl.hit('203.0.113.7').ok)).toEqual([true, true, true]);
    const r = rl.hit('203.0.113.7');
    expect(r.ok).toBe(false);
    expect(r.retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(r.retryAfterSec).toBeLessThanOrEqual(60);
    expect(rl.hit('198.51.100.1').ok).toBe(true);
  });
  it('resets after the window', () => {
    const c = clock();
    const rl = createRateLimiter({ limit: 1, windowMs: 60_000, clock: c });
    rl.hit('a');
    expect(rl.hit('a').ok).toBe(false);
    c.advance(60_000);
    expect(rl.hit('a').ok).toBe(true);
  });
  it('stores only HMAC bucket keys, never the raw id', () => {
    const rl = createRateLimiter({ limit: 5, windowMs: 60_000, clock: clock() });
    rl.hit('203.0.113.7');
    const keys = rl.debugKeys();
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(keys.join()).not.toContain('203.0.113.7');
  });
  it('rotates the salt: bucket keys for the same id change after rotateMs', () => {
    const c = clock();
    const rl = createRateLimiter({ limit: 5, windowMs: 60_000, rotateMs: 86_400_000, clock: c });
    rl.hit('x');
    const before = rl.debugKeys()[0];
    c.advance(86_400_000);
    rl.hit('x');
    expect(rl.debugKeys()).not.toContain(before);
  });
  // RATE-MEM01: memory stays bounded at 50,000 buckets even when every key is in the current window. Map order is
  // last (re)insertion order, which follows the window start, so evicting from the front drops stale windows first,
  // then the oldest bucket of the current window. Each hit does O(1) eviction work (no full-map scan).
  it('RATE-MEM01: 50,001 distinct ids in one window keep exactly 50,000 buckets; the newest is tracked, the oldest evicted', () => {
    const rl = createRateLimiter({ limit: 1, windowMs: 60_000, clock: clock() });
    for (let i = 0; i <= 50_000; i++) rl.hit(`id-${i}`);
    expect(rl.debugKeys().length).toBe(50_000);
    expect(rl.hit('id-50000').ok).toBe(false); // newest bucket kept its count
    expect(rl.hit('id-0').ok).toBe(true); // oldest bucket was evicted (documented trade-off)
    expect(rl.debugKeys().length).toBe(50_000);
  });
  it('RATE-MEM01: stale windows are evicted before buckets of the current window', () => {
    const c = clock();
    const rl = createRateLimiter({ limit: 2, windowMs: 60_000, clock: c });
    rl.hit('keep');
    for (let i = 1; i < 50_000; i++) rl.hit(`old-${i}`);
    expect(rl.debugKeys().length).toBe(50_000);
    c.advance(60_000);
    expect(rl.hit('keep').ok).toBe(true); // count 1 in the new window
    expect(rl.hit('new').ok).toBe(true); // over the cap → a stale bucket goes, not 'keep'
    expect(rl.debugKeys().length).toBe(50_000);
    expect(rl.hit('keep').ok).toBe(true); // count 2
    expect(rl.hit('keep').ok).toBe(false); // limit reached: 'keep' was not evicted
  });
  it('RATE-MEM01: hits past the cap do not rescan the whole map (50,000 extra distinct ids stay fast)', () => {
    const rl = createRateLimiter({ limit: 1, windowMs: 60_000, clock: clock() });
    for (let i = 0; i < 50_000; i++) rl.hit(`fill-${i}`);
    const t0 = performance.now();
    for (let i = 0; i < 50_000; i++) rl.hit(`more-${i}`);
    const ms = performance.now() - t0;
    expect(rl.debugKeys().length).toBe(50_000);
    // A full scan per hit is ~2.5e9 map steps; O(1) eviction is ~50,000 HMACs. Generous bound for a slow machine.
    expect(ms).toBeLessThan(3_000);
  }, 120_000);
  it('refuses a rotation period above 24 h', () => {
    expect(() => createRateLimiter({ limit: 1, windowMs: 1000, rotateMs: 86_400_001, clock: clock() })).toThrow(/24/);
  });
});
