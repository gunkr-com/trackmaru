// Unit: the export snapshot helpers (AGY review M1). Real-PG behaviour is in tests/export/snapshot.test.ts.
import { describe, expect, it } from 'vitest';
import { inSnapshot, SNAPSHOT_SQL, snapshotSite } from './snapshot.ts';

const CTX = { siteId: '00000000-0000-4000-8000-000000000100', tz: 'Europe/Paris', role: 'owner' as const, settings: { respect_signals: true, query_allow: [] } };

function fakeQ(rows: object[]) {
  const sql: { sql: string; params: unknown[] }[] = [];
  return { sql, q: { query: async (s: string, p: unknown[] = []) => (sql.push({ sql: s, params: p }), rows) } as never };
}

describe('snapshotSite', () => {
  it('re-reads the site in the snapshot: timezone from the row replaces the site-access context tz, the rest is kept', async () => {
    const { q, sql } = fakeQ([{ timezone: 'Asia/Seoul' }]);
    expect(await snapshotSite(q, CTX)).toEqual({ ...CTX, tz: 'Asia/Seoul' });
    expect(sql).toHaveLength(1);
    expect(sql[0]!.params).toEqual([CTX.siteId]);
  });
  it('a site gone or marked deleted in the snapshot → null (deleted_at is part of the read, as in site access)', async () => {
    const { q, sql } = fakeQ([]);
    expect(await snapshotSite(q, CTX)).toBeNull();
    expect(sql[0]!.sql).toMatch(/from sites where site_id = \$1 and deleted_at is null/);
  });
});

describe('inSnapshot', () => {
  it('opens one transaction whose first statement is repeatable read, read only; returns the callback result', async () => {
    const sql: string[] = [];
    let txs = 0;
    const db = { tx: async <T,>(fn: (q: never) => Promise<T>) => (txs++, fn({ query: async (s: string) => (sql.push(s), []) } as never)) };
    expect(await inSnapshot(db as never, async (q) => (await q.query('select 1'), 'out'))).toBe('out');
    expect(txs).toBe(1);
    expect(sql).toEqual([SNAPSHOT_SQL, 'select 1']);
    expect(SNAPSHOT_SQL).toBe('set transaction isolation level repeatable read, read only');
  });
});
