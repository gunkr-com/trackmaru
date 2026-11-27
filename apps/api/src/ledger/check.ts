// Ledger ↔ DB cross-check (plan §6.6). The verified ledger is the source of truth: a watermark or a deletion_ledger row
// beyond it, or a row that disagrees with its line, is fail-closed; every ledger entry without a DB row is replayed
// (an older DB backup, or a hole below the watermark — O-START-08).
import type { Entry } from './chain.ts';

export type DbLedgerRow = { ledger_seq: number; kind: string; site_id: string; anon_hmac: string | null; requested_at: Date };
export type CrossCheck = { ok: true; missing: Entry[]; watermarkBehind: boolean } | { ok: false; reason: 'watermark_ahead' | 'db_row_ahead' | 'db_mismatch' };

const same = (r: DbLedgerRow, e: Entry) =>
  r.kind === e.kind && r.site_id === e.site_id && (r.anon_hmac ?? null) === e.anon_hmac && new Date(r.requested_at).toISOString() === e.requested_at;

export function crossCheck(entries: Entry[], rows: DbLedgerRow[], watermark: number): CrossCheck {
  const max = entries.length ? entries[entries.length - 1]!.ledger_seq : 0;
  if (watermark > max) return { ok: false, reason: 'watermark_ahead' };
  const bySeq = new Map(entries.map((e) => [e.ledger_seq, e]));
  for (const r of rows) {
    const e = bySeq.get(r.ledger_seq);
    if (!e) return { ok: false, reason: 'db_row_ahead' };
    if (!same(r, e)) return { ok: false, reason: 'db_mismatch' };
  }
  const have = new Set(rows.map((r) => r.ledger_seq));
  return { ok: true, missing: entries.filter((e) => !have.has(e.ledger_seq)), watermarkBehind: watermark < max };
}
