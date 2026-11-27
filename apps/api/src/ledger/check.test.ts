// Ledger ↔ DB cross-check (pure; used by the start check and `ledger verify`): plan §6.6 fail-closed cases and
// O-START-08 (replay every ledger entry missing from deletion_ledger, never trust the watermark alone).
import { describe, expect, it } from 'vitest';
import type { Entry } from './chain.ts';
import { crossCheck } from './check.ts';

const SITE = '6f1c1f2e-8a7b-4c3d-9e8f-0a1b2c3d4e5f';
const AT = '2026-11-20T18:00:00.000Z';
const e = (seq: number): Entry => ({ ledger_seq: seq, kind: 'site', site_id: SITE, anon_hmac: null, requested_at: AT, prev_hash: '', hash: '' });
const row = (seq: number, over: Partial<{ kind: string; site_id: string; anon_hmac: string | null; requested_at: Date }> = {}) =>
  ({ ledger_seq: seq, kind: 'site', site_id: SITE, anon_hmac: null, requested_at: new Date(AT), ...over });

describe('crossCheck', () => {
  it('all rows present, watermark = max → nothing to replay', () => {
    expect(crossCheck([e(1), e(2)], [row(1), row(2)], 2)).toEqual({ ok: true, missing: [], watermarkBehind: false });
  });
  it('older DB backup: rows and watermark behind → replay the missing tail', () => {
    const r = crossCheck([e(1), e(2), e(3)], [row(1)], 1);
    expect(r.ok && r.missing.map((x) => x.ledger_seq)).toEqual([2, 3]);
  });
  it('O-START-08 a hole below the watermark is replayed too', () => {
    const r = crossCheck([e(1), e(2), e(3), e(4), e(5)], [row(1), row(2), row(3), row(5)], 5);
    expect(r.ok && r.missing.map((x) => x.ledger_seq)).toEqual([4]);
  });
  it('watermark above the ledger max → watermark_ahead; a DB row beyond the ledger → db_row_ahead', () => {
    expect(crossCheck([e(1)], [row(1)], 2)).toEqual({ ok: false, reason: 'watermark_ahead' });
    expect(crossCheck([e(1)], [row(1), row(2)], 1)).toEqual({ ok: false, reason: 'db_row_ahead' });
  });
  it('a row that disagrees in kind, site, hmac or requested_at → db_mismatch', () => {
    for (const over of [{ kind: 'anon' }, { site_id: '00000000-0000-4000-8000-000000000000' }, { anon_hmac: 'a'.repeat(64) }, { requested_at: new Date('2026-11-20T18:00:00.001Z') }]) {
      expect(crossCheck([e(1)], [row(1, over)], 1)).toEqual({ ok: false, reason: 'db_mismatch' });
    }
  });
  it('watermarkBehind flags a watermark below the ledger max even when no row is missing', () => {
    expect(crossCheck([e(1), e(2)], [row(1), row(2)], 1)).toEqual({ ok: true, missing: [], watermarkBehind: true });
  });
});
