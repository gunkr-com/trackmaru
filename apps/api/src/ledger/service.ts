// Deletion-ledger service (ADR-012, plan §6.6, V-12). One process mutex serialises the whole
// append → fsync → DB commit (deletion + deletion_ledger row + reconcile_watermark), so DB seq order = ledger order and
// the watermark is always the highest committed seq. Any append/fsync failure, any DB failure after an append, a lost
// singleton lock or a failed start check switches the process to fail-closed for good (every /api → 503); only a
// restart (start check + replay) or the operator CLI recovers. Replay applies every ledger entry missing from the DB
// `deletion_ledger` rows (not just those above the watermark: O-START-08).
import { join } from 'node:path';
import type { Db, Queryable } from '../db/pool.ts';
import type { Clock, LedgerStatus, Logger } from '../types.ts';
import { anonHmac, makeEntry, makeHeader, verifyLedger, secretFingerprint, type Entry, type EntryFields, type Tip } from './chain.ts';
import { appendDurable, quarantineTail, readLedgerFile, tailMatches, type FsyncFn } from './file.ts';
import { crossCheck, type DbLedgerRow } from './check.ts';

export const LEDGER_FILE = 'deletions.jsonl';

export class LedgerUnavailable extends Error {
  override name = 'LedgerUnavailable';
}

// Test-only fault injection (never wired from env or config).
export interface LedgerHooks {
  afterFsync?(seq: number): void | Promise<void>;
  inTx?(q: Queryable, seq: number): Promise<void>; // runs inside the deletion transaction, before commit
  beforeReplay?(seq: number): Promise<void>;
}

export interface LedgerOptions {
  db: Db;
  dir: string;
  secret: string;
  clock: Clock;
  logger: Logger;
  hooks?: LedgerHooks;
  fsync?: FsyncFn;
  // P03: runs after the start check and replay, before 'ok' (production: one retention pass, so data a restored
  // backup brought back past its retention is gone before anything is served). A failure → fail-closed.
  beforeReady?: () => Promise<void>;
}

export interface LedgerService {
  ready(): boolean;
  status(): LedgerStatus;
  start(): Promise<void>;
  failClosed(reason: string): void;
  deleteVisitor(siteId: string, anonId: string): Promise<number>;
  deleteSite(siteId: string): Promise<number>;
}


// Applies one entry inside a transaction. A live visitor deletion knows the raw anon_id; a replay only has the HMAC
// and scans the site's distinct anon_ids (plan §6.6; the raw id is never stored anywhere).
export async function applyEntry(q: Queryable, e: Entry, secret: string, appliedAt: Date, rawAnon?: string): Promise<void> {
  if (e.kind === 'site') await q.query('delete from sites where site_id = $1', [e.site_id]);
  else if (rawAnon) await q.query('delete from events where site_id = $1 and anon_id = $2', [e.site_id, rawAnon]);
  else {
    const ids = (await q.query<{ a: string }>('select distinct anon_id::text as a from events where site_id = $1', [e.site_id]))
      .map((r) => r.a)
      .filter((a) => anonHmac(secret, a) === e.anon_hmac);
    if (ids.length) await q.query('delete from events where site_id = $1 and anon_id = any($2::uuid[])', [e.site_id, ids]);
  }
  await q.query(
    'insert into deletion_ledger(ledger_seq, kind, site_id, anon_hmac, requested_at, applied_at) values ($1, $2, $3, $4, $5, $6)',
    [e.ledger_seq, e.kind, e.site_id, e.anon_hmac, e.requested_at, appliedAt],
  );
  // The singleton row must exist and take the update: 0 rows would acknowledge a deletion the watermark never saw.
  const w = await q.query<{ ledger_seq: number }>('update reconcile_watermark set ledger_seq = greatest(ledger_seq, $1) returning ledger_seq', [e.ledger_seq]);
  if (w.length !== 1) throw new Error('reconcile_watermark singleton row missing');
}

export function createLedger(o: LedgerOptions): LedgerService {
  const path = join(o.dir, LEDGER_FILE);
  let state: 'starting' | LedgerStatus = 'starting';
  // One-way latch: once set, nothing in this process (beforeReady, replay, start(), a deletion) clears it.
  let closed = false;
  const setState = (s: 'replaying' | 'ok') => {
    if (!closed) state = s;
  };
  class Closed extends Error {}
  const live = () => {
    if (closed) throw new Closed();
  };
  let tip: Tip = { seq: 0, hash: '' };
  // Where this process expects the file to end (size + its last line bytes); checked before every append.
  let fence = { size: 0, last: Buffer.alloc(0) };
  const setFence = (buf: Buffer) => {
    const end = buf.length;
    const prev = buf.lastIndexOf(0x0a, end - 2);
    fence = { size: end, last: Buffer.from(buf.subarray(prev + 1, end)) };
  };
  let chain: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };

  const failClosed = (reason: string) => {
    if (closed) return;
    closed = true;
    state = 'fail_closed';
    o.logger.error('ledger_fail_closed', { code: reason });
  };

  async function startCheck(): Promise<void> {
    // Migrations always create the singleton row: a missing or negative watermark is damage, never a fresh install.
    const ws = await o.db.query<{ ledger_seq: number }>('select ledger_seq from reconcile_watermark');
    if (ws.length !== 1) return failClosed('watermark_missing');
    const watermark = ws[0]!.ledger_seq;
    if (!Number.isSafeInteger(watermark) || watermark < 0) return failClosed('watermark_invalid');
    const rows = await o.db.query<DbLedgerRow>('select ledger_seq, kind, site_id::text as site_id, anon_hmac, requested_at from deletion_ledger order by ledger_seq');
    const dbHasHistory = watermark > 0 || rows.length > 0;

    let buf = readLedgerFile(path);
    if (buf === null) {
      if (dbHasHistory) return failClosed('ledger_missing');
    } else if (buf.length > 0) {
      const pre = verifyLedger(buf, secretFingerprint(o.secret));
      if (pre.ok && pre.torn) {
        live();
        quarantineTail(o.dir, path, pre.goodBytes, o.clock.now().toISOString().replace(/[:.]/g, '-'), o.fsync);
        o.logger.warn('ledger_tail_quarantined', { count: pre.torn.length });
        buf = readLedgerFile(path)!;
      }
    }
    if (buf === null || buf.length === 0) {
      if (dbHasHistory) return failClosed('ledger_empty');
      const h = makeHeader(o.secret, o.clock.now().toISOString());
      live();
      appendDurable(o.dir, path, h.line, o.fsync);
      tip = { seq: 0, hash: h.hash };
      setFence(readLedgerFile(path)!);
      return ready();
    }
    const v = verifyLedger(buf, secretFingerprint(o.secret));
    if (!v.ok) return failClosed(v.reason);
    const n = v.last!.seq;
    const cc = crossCheck(v.entries, rows, watermark);
    if (!cc.ok) return failClosed(cc.reason);
    const missing = cc.missing;
    setState('replaying');
    for (const e of missing) {
      await o.hooks?.beforeReplay?.(e.ledger_seq);
      live();
      await o.db.tx(async (q) => {
        await applyEntry(q, e, o.secret, o.clock.now());
        live(); // lost the lock meanwhile → roll back
      });
    }
    live();
    if (watermark < n) {
      const up = await o.db.query('update reconcile_watermark set ledger_seq = greatest(ledger_seq, $1) returning ledger_seq', [n]);
      if (up.length !== 1) return failClosed('watermark_missing');
    }
    if (missing.length) o.logger.info('ledger_replayed', { count: missing.length, ledger_seq: n });
    tip = v.last!;
    setFence(buf);
    await ready();
  }

  async function ready() {
    setState('replaying');
    if (o.beforeReady) {
      try {
        live();
        await o.beforeReady();
      } catch (e) {
        if (e instanceof Closed) return;
        return failClosed('ready_task_failed');
      }
    }
    setState('ok');
  }

  async function record(f: EntryFields, rawAnon?: string): Promise<number> {
    return exclusive(async () => {
      if (closed || state !== 'ok') throw new LedgerUnavailable('ledger not ready');
      const next = makeEntry(tip, f);
      // Fence: the file must still end where this process left it (no await between check and append).
      if (!tailMatches(path, fence.size, fence.last)) {
        failClosed('ledger_changed_on_disk');
        throw new LedgerUnavailable('ledger file changed under the running process');
      }
      try {
        appendDurable(o.dir, path, next.line, o.fsync);
      } catch {
        failClosed('append_failed');
        throw new LedgerUnavailable('ledger append failed');
      }
      const lineBuf = Buffer.from(next.line, 'utf8');
      fence = { size: fence.size + lineBuf.length, last: lineBuf };
      try {
        await o.hooks?.afterFsync?.(next.seq);
        live(); // the lock may be lost between fsync and the transaction: no DB mutation then
        await o.db.tx(async (q) => {
          await applyEntry(q, next.entry, o.secret, o.clock.now(), rawAnon);
          await o.hooks?.inTx?.(q, next.seq);
          live(); // … or during it: throw before commit → rollback
        });
      } catch {
        failClosed('db_after_append');
        throw new LedgerUnavailable('ledger entry not committed');
      }
      tip = { seq: next.seq, hash: next.hash };
      return next.seq;
    });
  }

  return {
    ready: () => state === 'ok',
    status: () => (state === 'starting' ? 'replaying' : state),
    failClosed,
    start: () =>
      exclusive(async () => {
        if (closed || state !== 'starting') return; // start() runs once per process; never clears the latch
        try {
          await startCheck();
        } catch (e) {
          if (e instanceof Closed) return;
          failClosed(e instanceof Error && 'code' in e ? `start_error_${String((e as NodeJS.ErrnoException).code).toLowerCase()}` : 'start_error');
        }
      }),
    deleteVisitor: (siteId, anonId) => record({ kind: 'anon', site_id: siteId, anon_hmac: anonHmac(o.secret, anonId.toLowerCase()), requested_at: o.clock.now().toISOString() }, anonId.toLowerCase()),
    deleteSite: (siteId) => record({ kind: 'site', site_id: siteId, anon_hmac: null, requested_at: o.clock.now().toISOString() }),
  };
}
