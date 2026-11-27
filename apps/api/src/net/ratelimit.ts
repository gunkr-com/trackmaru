// In-memory fixed-window rate limiter (§6.5, ADR-008, R2-03). Bucket key = HMAC-SHA256(id, salt); the salt
// lives only in memory and rotates at most every 24 h. Nothing is written to disk, DB or logs.
import { createHmac, randomBytes } from 'node:crypto';

export interface Clock {
  now(): Date;
}

export interface RateLimiter {
  hit(id: string): { ok: boolean; retryAfterSec: number };
  debugKeys(): string[];
}

const DAY = 86_400_000;
const MAX_KEYS = 50_000; // hard upper bound on in-memory buckets per limiter (RATE-MEM01)

export function createRateLimiter({ limit, windowMs, rotateMs = DAY, clock }: {
  limit: number; windowMs: number; rotateMs?: number; clock: Clock;
}): RateLimiter {
  if (rotateMs > DAY) throw new Error('rate-limit salt rotation must be ≤ 24 h');
  let salt = randomBytes(32);
  let saltBorn = clock.now().getTime();
  const buckets = new Map<string, { start: number; count: number }>();

  return {
    hit(id) {
      const now = clock.now().getTime();
      if (now - saltBorn >= rotateMs) {
        salt = randomBytes(32);
        saltBorn = now;
        buckets.clear();
      }
      const key = createHmac('sha256', salt).update(id).digest('hex');
      const start = Math.floor(now / windowMs) * windowMs;
      let b = buckets.get(key);
      if (!b || b.start !== start) {
        // RATE-MEM01: delete + set keeps Map order = last (re)insertion order, which follows the window start. Evicting
        // from the front therefore drops stale windows first, then the oldest bucket of the current window, and each
        // hit does O(1) eviction work instead of scanning the map. Trade-off: more than MAX_KEYS distinct ids within one
        // window can evict (reset) the oldest bucket of that window.
        buckets.delete(key);
        b = { start, count: 0 };
        buckets.set(key, b);
        while (buckets.size > MAX_KEYS) buckets.delete(buckets.keys().next().value!);
      }
      if (b.count >= limit) return { ok: false, retryAfterSec: Math.max(1, Math.ceil((start + windowMs - now) / 1000)) };
      b.count++;
      return { ok: true, retryAfterSec: 0 };
    },
    debugKeys: () => [...buckets.keys()],
  };
}
