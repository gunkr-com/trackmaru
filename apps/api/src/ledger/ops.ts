// Operator ledger commands (ADR-012, plan §6.6): `ledger verify | restore <file> | rebuild-from-db
// --confirm-db-is-newest`. Output = counts, seqs and reason codes only (no secret, no anon_id, no anon_hmac).
// restore / rebuild change the ledger file, so they take the instance singleton lock first: a running app refuses them.
import { join } from 'node:path';
import type { Db } from '../db/pool.ts';
import { makeEntry, makeHeader, secretFingerprint, verifyLedger, type LedgerKind, type Tip } from './chain.ts';
import { crossCheck, type DbLedgerRow } from './check.ts';
import { readLedgerFile, replaceLedger } from './file.ts';
import { SingletonHeld } from './singleton.ts';
import { LEDGER_FILE } from './service.ts';

export interface LedgerCtx {
  dir: string;
  secret: string;
  db?: Db;
  lock?: () => Promise<{ alive(): Promise<boolean>; release(): Promise<void> }>;
  now: () => Date;
}
export interface OpResult {
  code: number;
  lines: string[];
}

const stamp = (d: Date) => d.toISOString().replace(/[:.]/g, '-');
const dbState = async (db: Db) => ({
  watermark: (await db.query<{ ledger_seq: number }>('select ledger_seq from reconcile_watermark'))[0]?.ledger_seq ?? 0,
  rows: await db.query<DbLedgerRow>('select ledger_seq, kind, site_id::text as site_id, anon_hmac, requested_at from deletion_ledger order by ledger_seq'),
});

export function rebuildText(secret: string, rows: DbLedgerRow[], createdAt: string): string {
  const h = makeHeader(secret, createdAt);
  let text = h.line;
  let tip: Tip = { seq: 0, hash: h.hash };
  for (const r of rows) {
    const e = makeEntry(tip, { kind: r.kind as LedgerKind, site_id: r.site_id, anon_hmac: r.anon_hmac, requested_at: new Date(r.requested_at).toISOString() });
    if (e.seq !== r.ledger_seq) throw new Error('rows not contiguous');
    text += e.line;
    tip = { seq: e.seq, hash: e.hash };
  }
  return text;
}

function verifyBuf(buf: Buffer | null, secret: string): { ok: true; n: number; entries: ReturnType<typeof okEntries>; torn: number } | { ok: false; line: string } {
  if (buf === null) return { ok: false, line: 'fail: ledger_missing' };
  const v = verifyLedger(buf, secretFingerprint(secret));
  if (!v.ok) return { ok: false, line: `fail: ${v.reason}${v.line ? ` (line ${v.line})` : ''}` };
  if (!v.last) return { ok: false, line: 'fail: empty' };
  return { ok: true, n: v.last.seq, entries: okEntries(v), torn: v.torn?.length ?? 0 };
}
const okEntries = (v: Extract<ReturnType<typeof verifyLedger>, { ok: true }>) => v.entries;

const LOST: OpResult = { code: 1, lines: ['refused: the ledger lock was lost during the check — nothing was replaced; stop the app and retry'] };

async function withLock(ctx: LedgerCtx, fn: (alive: () => Promise<boolean>) => Promise<OpResult>): Promise<OpResult> {
  if (!ctx.lock || !ctx.db) return { code: 1, lines: ['fail: TM_DATABASE_URL is required (singleton lock and DB check)'] };
  let lock;
  try {
    lock = await ctx.lock();
  } catch (e) {
    if (e instanceof SingletonHeld) return { code: 1, lines: ['refused: a trackmaru instance holds the ledger lock — stop the app first'] };
    throw e;
  }
  try {
    return await fn(() => lock.alive());
  } finally {
    await lock.release();
  }
}

export async function ledgerVerify(ctx: LedgerCtx): Promise<OpResult> {
  const v = verifyBuf(readLedgerFile(join(ctx.dir, LEDGER_FILE)), ctx.secret);
  if (!v.ok) return { code: 1, lines: [v.line] };
  const lines = [`ok: ${v.n} entries, last seq ${v.n}`];
  if (v.torn) lines.push(`warning: torn tail of ${v.torn} bytes (quarantined at the next start)`);
  if (ctx.db) {
    const s = await dbState(ctx.db);
    const cc = crossCheck(v.entries, s.rows, s.watermark);
    if (!cc.ok) return { code: 1, lines: [...lines, `fail: ${cc.reason} (db watermark ${s.watermark})`] };
    lines.push(`db: ok (watermark ${s.watermark}, replay pending ${cc.missing.length})`);
  }
  return { code: 0, lines };
}

export async function ledgerRestore(ctx: LedgerCtx, file: string): Promise<OpResult> {
  const v = verifyBuf(readLedgerFile(file), ctx.secret);
  if (!v.ok) return { code: 1, lines: [`refused: backup ${v.line}`] };
  if (v.torn) return { code: 1, lines: ['refused: backup has a torn tail'] };
  return withLock(ctx, async (alive) => {
    const s = await dbState(ctx.db!);
    const cc = crossCheck(v.entries, s.rows, s.watermark);
    if (!cc.ok) return { code: 1, lines: [`refused: backup does not cover the DB (${cc.reason}, db watermark ${s.watermark}, backup last seq ${v.n})`] };
    // C2/C8: an app may have started and appended since dbState if the lock was lost → never replace on stale state.
    // No await between this check and the synchronous replace.
    if (!(await alive())) return LOST;
    const kept = replaceLedger(ctx.dir, join(ctx.dir, LEDGER_FILE), readLedgerFile(file)!.toString('utf8'), stamp(ctx.now()));
    return { code: 0, lines: [`restored: ${v.n} entries${kept ? `; previous ledger kept as ${kept}` : ''}; replay pending ${cc.missing.length} at the next start`] };
  });
}

export async function ledgerRebuild(ctx: LedgerCtx, confirmed: boolean): Promise<OpResult> {
  if (!confirmed) {
    return {
      code: 2,
      lines: [
        'refused: rebuild-from-db rewrites the ledger from the DB deletion_ledger rows.',
        'Run it only when the ledger is lost or damaged AND this DB is newer than every DB backup (a restored older',
        'backup would then lose deletions on replay). Re-run with --confirm-db-is-newest.',
      ],
    };
  }
  return withLock(ctx, async (alive) => {
    const s = await dbState(ctx.db!);
    const contiguous = s.rows.every((r, i) => r.ledger_seq === i + 1);
    if (!contiguous || s.watermark !== s.rows.length) {
      return { code: 1, lines: [`refused: deletion_ledger rows are not contiguous 1..${s.rows.length} or the watermark (${s.watermark}) disagrees`] };
    }
    const text = rebuildText(ctx.secret, s.rows, ctx.now().toISOString());
    if (!(await alive())) return LOST; // same rule as restore; no await before the synchronous replace
    const kept = replaceLedger(ctx.dir, join(ctx.dir, LEDGER_FILE), text, stamp(ctx.now()));
    return { code: 0, lines: [`rebuilt: ${s.rows.length} entries${kept ? `; previous ledger kept as ${kept}` : ''}`] };
  });
}
