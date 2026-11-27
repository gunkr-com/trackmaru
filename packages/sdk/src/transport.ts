// Event queue + transport (sdk-api.md §6). fetch keepalive/cors/omit/no-referrer with a text/plain string body.
// sendBeacon is never used. Batches ≤ 50 events and ≤ 32 KiB. Bytes in flight ≤ 61,440 (Chromium/WebKit share a
// 64 KiB keepalive quota released late, V-02); during one page exit the budget is shared by both exit handlers.
// Network error / 429 / 503 → the same events (same ids) are retried once; anything else is dropped.
import { CONTRACT_V, EXIT_FLUSH_MAX_BYTES, MAX_BATCH_EVENTS, MAX_BODY_BYTES, TRANSPORT } from './constants.ts';

/** Settled requests keep counting toward the budget this long (V-02: Chromium releases the quota up to ~300 ms
 * after the response). Internal margin, not a contract value. */
const QUOTA_RELEASE_MS = 1000;

export interface QueueOptions {
  url: string;
  key: string;
  sdk: string;
  fetch: typeof fetch;
  now: () => number;
  flushDelayMs?: number;
  retryDelayMs?: number;
  log?: (msg: string) => void;
  /** Checked at the head of every flush and right before each fetch; false → drop the queue (P-M2E-03). */
  allow?: () => boolean;
}
export interface Queue {
  push(ev: object): void;
  flush(): void;
  /** First of pagehide / visibilitychange(hidden), and any later exit handler of the same exit. */
  exitFlush(): void;
  /** Page visible again or restored from bfcache: a new exit budget. */
  resetExit(): void;
  clear(): void;
  size(): number;
  /** The event with this id is still waiting in the queue (not handed to fetch). */
  has(id: string): boolean;
}
interface Item {
  id?: string;
  json: string;
  bytes: number;
  tries: number;
}

export function createQueue(o: QueueOptions): Queue {
  const enc = new TextEncoder();
  const flushDelay = o.flushDelayMs ?? 1000;
  const retryDelay = o.retryDelayMs ?? 3000;
  let items: Item[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inflight = 0;
  let inExit = false;
  let exitUsed = 0;
  let epoch = 0;

  const schedule = (ms: number) => {
    if (timer === undefined) timer = setTimeout(() => ((timer = undefined), flush()), ms);
  };
  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  function send(batch: Item[], body: string, size: number) {
    inflight += size;
    if (inExit) exitUsed += size;
    const mine = epoch;
    let p: Promise<Response>;
    try {
      p = o.fetch(o.url, {
        method: 'POST',
        keepalive: TRANSPORT.keepalive,
        mode: TRANSPORT.mode,
        credentials: TRANSPORT.credentials,
        referrerPolicy: TRANSPORT.referrerPolicy,
        headers: { 'Content-Type': TRANSPORT.contentType },
        body,
      });
    } catch (e) {
      p = Promise.reject(e);
    }
    p.then(
      (r) => (r.ok ? 0 : r.status === 429 || r.status === 503 ? 1 : 2),
      () => 1,
    ).then((res) => {
      setTimeout(() => {
        inflight -= size;
        if (mine === epoch && items.length) schedule(flushDelay);
      }, QUOTA_RELEASE_MS);
      if (mine !== epoch) return;
      if (res === 1) {
        const again = batch.filter((i) => i.tries === 0);
        for (const i of again) i.tries = 1;
        if (again.length < batch.length) o.log?.(`dropped ${batch.length - again.length} events after retry`);
        items = again.concat(items);
        if (items.length) schedule(retryDelay);
      } else {
        if (res === 2) o.log?.(`collect rejected the batch; ${batch.length} events dropped`);
        if (items.length) schedule(flushDelay);
      }
    });
  }

  const refused = () => {
    if (!o.allow || o.allow()) return false;
    items = [];
    cancel();
    return true;
  };

  function flush() {
    cancel();
    if (refused()) return;
    while (items.length) {
      const head = `${JSON.stringify({ k: o.key, v: CONTRACT_V, sdk: o.sdk, sent_at: o.now() }).slice(0, -1)},"events":[`;
      const base = enc.encode(head).length + 2; // + ']}'
      if (base + items[0]!.bytes > MAX_BODY_BYTES) {
        items.shift();
        o.log?.('event larger than one batch dropped');
        continue;
      }
      let n = 0;
      let size = base;
      while (n < items.length && n < MAX_BATCH_EVENTS) {
        const next = size + items[n]!.bytes + (n ? 1 : 0);
        if (next > MAX_BODY_BYTES) break;
        size = next;
        n++;
      }
      if ((inExit ? exitUsed : inflight) + size > EXIT_FLUSH_MAX_BYTES) break; // wait for in-flight requests
      if (refused()) return;
      const batch = items.splice(0, n);
      send(batch, `${head}${batch.map((i) => i.json).join(',')}]}`, size);
    }
  }

  return {
    push(ev) {
      const json = JSON.stringify(ev);
      items.push({ id: (ev as { id?: string }).id, json, bytes: enc.encode(json).length, tries: 0 });
      if (items.length >= MAX_BATCH_EVENTS) flush();
      else schedule(flushDelay);
    },
    flush,
    exitFlush() {
      if (!inExit) {
        inExit = true;
        exitUsed = inflight;
      }
      flush();
    },
    resetExit() {
      inExit = false;
      exitUsed = 0;
    },
    clear() {
      epoch++;
      items = [];
      cancel();
    },
    size: () => items.length,
    has: (id) => items.some((i) => i.id === id),
  };
}
