// M2-06 suspicious-volume counter (ADR-008): events per id (site + peer) in a fixed window, kept only in memory.
// Keys are HMAC-SHA256(id, salt) with a salt that lives in memory and rotates at most every 24 h, like the rate
// limiter (R2-03); a rotation or a restart starts every window from zero. Memory is bounded at MAX_KEYS: stale windows
// are dropped first, then the oldest keys (more than MAX_KEYS distinct ids in one window reset the oldest id's count).
import { createHmac, randomBytes } from 'node:crypto';
import type { Clock } from './ratelimit.ts';

const DAY = 86_400_000;
const MAX_KEYS = 50_000;

export interface EventCounter {
  add(id: string, n: number): number; // count in the current window after adding n
  debugKeys(): string[];
}

export function createEventCounter({ windowMs, rotateMs = DAY, clock }: { windowMs: number; rotateMs?: number; clock: Clock }): EventCounter {
  if (rotateMs > DAY) throw new Error('anomaly-counter salt rotation must be ≤ 24 h');
  let salt = randomBytes(32);
  let saltBorn = clock.now().getTime();
  const counts = new Map<string, { start: number; n: number }>();

  return {
    add(id, n) {
      const now = clock.now().getTime();
      if (now - saltBorn >= rotateMs) {
        salt = randomBytes(32);
        saltBorn = now;
        counts.clear();
      }
      const key = createHmac('sha256', salt).update(id).digest('hex');
      const start = Math.floor(now / windowMs) * windowMs;
      let c = counts.get(key);
      if (!c || c.start !== start) {
        counts.delete(key);
        c = { start, n: 0 };
        counts.set(key, c);
        // BE-M2-ANOM01 (as RATE-MEM01): delete + set keeps Map order = last (re)insertion order, which follows the
        // window start, so evicting from the front drops stale windows first, then the oldest key of the current
        // window, with O(1) work per add instead of a full-map scan. The key just added is last, so it is never evicted.
        while (counts.size > MAX_KEYS) counts.delete(counts.keys().next().value!);
      }
      c.n += n;
      return c.n;
    },
    debugKeys: () => [...counts.keys()],
  };
}
