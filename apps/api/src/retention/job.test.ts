// Retention job unit rules (I-RET, plan §6.6, parent P07): cutoff = now − retention_days × 24 h on UTC occurred_at,
// rows strictly before the cutoff are deleted, in batches until a batch comes back short.
import { describe, expect, it } from 'vitest';
import { fakeDb } from '../../tests/support/fake-deps.ts';
import { retentionCutoff, runRetention } from './job.ts';

describe('retention job', () => {
  it('cutoff is exact: now − days × 86 400 000 ms (UTC, no site-local rounding)', () => {
    expect(retentionCutoff(new Date('2026-11-20T18:00:00.123Z'), 30).toISOString()).toBe('2026-10-21T18:00:00.123Z');
  });
  it('deletes per site in batches until a short batch, with the cutoff as a bound parameter', async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    let batches = 0;
    const db = fakeDb((sql, params) => {
      calls.push({ sql, params });
      if (/from sites/.test(sql)) return [{ site_id: 'a', timezone: 'UTC', retention_days: 30 }];
      if (/delete from events/.test(sql)) return [{ n: ++batches < 3 ? 2 : 1 }];
      return [{ n: 0 }];
    });
    const r = await runRetention(db, new Date('2026-11-20T18:00:00Z'), { batch: 2 });
    expect(r).toEqual({ sites: 1, events: 5 });
    const ev = calls.filter((c) => /delete from events/.test(c.sql));
    expect(ev).toHaveLength(3);
    expect(ev[0]!.params).toEqual(['a', new Date('2026-10-21T18:00:00Z'), 2]);
    expect(calls.some((c) => /ingest_rejections/.test(c.sql))).toBe(true);
    expect(calls.some((c) => /data_quality_counters/.test(c.sql))).toBe(true);
    expect(calls.some((c) => /site_daily_usage/.test(c.sql))).toBe(true);
    expect(calls.some((c) => /deletion_ledger/.test(c.sql))).toBe(false);
  });
});
