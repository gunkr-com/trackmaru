// Operator ledger commands (O-CLI, pure parts). Real PG + files: tests/db/ledger-cli.test.ts.
import { describe, expect, it } from 'vitest';
import { secretFingerprint, verifyLedger } from './chain.ts';
import { ledgerRebuild, rebuildText } from './ops.ts';

const SECRET = 'r'.repeat(40);
const SITE = '6f1c1f2e-8a7b-4c3d-9e8f-0a1b2c3d4e5f';
const row = (seq: number, kind = 'site', h: string | null = null) => ({ ledger_seq: seq, kind, site_id: SITE, anon_hmac: h, requested_at: new Date(`2026-11-2${seq}T00:00:00Z`) });

describe('ledger ops (pure)', () => {
  it('rebuildText: header + one chained line per DB row, same seq / kind / site / hmac / requested_at; verifies', () => {
    const text = rebuildText(SECRET, [row(1), row(2, 'anon', 'a'.repeat(64))], '2026-11-25T00:00:00.000Z');
    const v = verifyLedger(Buffer.from(text), secretFingerprint(SECRET));
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.entries.map((e) => [e.ledger_seq, e.kind, e.anon_hmac, e.requested_at])).toEqual([
      [1, 'site', null, '2026-11-21T00:00:00.000Z'],
      [2, 'anon', 'a'.repeat(64), '2026-11-22T00:00:00.000Z'],
    ]);
  });
  it('rebuild-from-db without --confirm-db-is-newest is refused (exit 2) before touching anything', async () => {
    const r = await ledgerRebuild({ dir: '/nonexistent', secret: SECRET, now: () => new Date() }, false);
    expect(r.code).toBe(2);
    expect(r.lines.join('\n')).toMatch(/--confirm-db-is-newest/);
  });
});
