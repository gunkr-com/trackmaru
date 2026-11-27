// Unit: SQL builders for the collect path (DB behaviour is covered by tests/ingest).
import { describe, expect, it } from 'vitest';
import { EVENT_COLUMNS, bumpQuality, bumpRejections, insertStatement, reserveQuota } from './store.ts';

describe('bumpRejections (INST-01)', () => {
  const capture = () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    return { calls, q: { query: async (sql: string, params: unknown[] = []) => (calls.push({ sql, params }), []) } };
  };
  it('writes nothing for zero counts', async () => {
    const { calls, q } = capture();
    await bumpRejections(q as never, 'site', 'UTC', '2026-11-25T12:00:00.000Z', { origin_denied: 0 });
    expect(calls).toEqual([]);
  });
  it('one statement: site-local day counter + exact-time window row + 48 h prune, bound parameters only', async () => {
    const { calls, q } = capture();
    await bumpRejections(q as never, 'site', 'Asia/Seoul', '2026-11-25T12:00:00.000Z', { origin_denied: 2, rate_limited: 0 });
    expect(calls).toHaveLength(1);
    const { sql, params } = calls[0]!;
    expect(sql).toContain('insert into ingest_rejections');
    expect(sql).toContain('insert into ingest_rejection_window');
    expect(sql).toMatch(/delete from ingest_rejection_window where site_id = \$1 and at < \$3::timestamptz - interval '48 hours'/);
    expect(params).toEqual(['site', 'Asia/Seoul', '2026-11-25T12:00:00.000Z', JSON.stringify({ origin_denied: 2 })]);
    expect(sql).not.toContain('Asia/Seoul');
  });
});

describe('insertStatement', () => {
  it('builds one multi-row INSERT … ON CONFLICT (site_id, event_id) DO NOTHING with bound parameters only', () => {
    const row = Object.fromEntries(EVENT_COLUMNS.map((c) => [c, `v_${c}`])) as never;
    const { sql, params } = insertStatement([row, row]);
    expect(params).toHaveLength(EVENT_COLUMNS.length * 2);
    expect(sql).toMatch(/^insert into events \(/);
    expect(sql).toContain('on conflict (site_id, event_id) do nothing');
    // Q9: the ids of rows actually inserted (duplicates excluded) drive the data-quality counters
    expect(sql).toMatch(/do nothing returning event_id$/);
    expect(sql).not.toContain('v_');
    expect(sql).toContain(`$${EVENT_COLUMNS.length * 2}`);
  });
  it('never includes raw IP / UA / URL columns', () => {
    expect(EVENT_COLUMNS.filter((c) => /(^|_)(ip|ua|url|peer|addr|user_agent)(_|$)/.test(c))).toEqual([]);
  });
});

describe('bumpQuality (Q9)', () => {
  const capture = () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    return { calls, q: { query: async (sql: string, params: unknown[] = []) => (calls.push({ sql, params }), []) } };
  };
  it('writes nothing when no inserted row has a counter', async () => {
    const { calls, q } = capture();
    await bumpQuality(q as never, 'site', 'UTC', [{ occurredAt: '2026-11-20T00:00:00.000Z', counters: {} }]);
    await bumpQuality(q as never, 'site', 'UTC', []);
    expect(calls).toEqual([]);
  });
  it('one statement: per-row counters dated by occurred_at in the site time zone (computed by PostgreSQL)', async () => {
    const { calls, q } = capture();
    await bumpQuality(q as never, 'site', 'Asia/Seoul', [
      { occurredAt: '2026-11-20T14:50:00.000Z', counters: { masked_path_events: 1 } },
      { occurredAt: '2026-11-20T15:05:00.000Z', counters: { prop_unregistered: 2, prop_invalid: 0 } },
    ]);
    expect(calls).toHaveLength(1);
    const { sql, params } = calls[0]!;
    expect(sql).toContain('insert into data_quality_counters');
    expect(sql).toContain('at time zone $2');
    expect(sql).toContain('on conflict (site_id, day, counter) do update');
    expect(params).toEqual(['site', 'Asia/Seoul', JSON.stringify([
      { occurred: '2026-11-20T14:50:00.000Z', counter: 'masked_path_events', n: 1 },
      { occurred: '2026-11-20T15:05:00.000Z', counter: 'prop_unregistered', n: 2 },
    ])]);
  });
});

describe('reserveQuota (M2-06, ADR-008)', () => {
  const capture = (rows: unknown[][]) => {
    const calls: { sql: string; params: unknown[] }[] = [];
    let i = 0;
    return { calls, q: { query: async (sql: string, params: unknown[] = []) => (calls.push({ sql, params }), rows[i++] ?? []) } };
  };
  it('one conditional upsert (check + increment) on the site-local day; ok while the row comes back', async () => {
    const { calls, q } = capture([[{ n: 4 }]]);
    expect(await reserveQuota(q as never, 'site', 'Asia/Seoul', '2026-11-25T00:00:00.000Z', 2, 5)).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toContain('insert into site_daily_usage');
    expect(calls[0]!.sql).toContain('where site_daily_usage.n + excluded.n <= $5');
    expect(calls[0]!.params).toEqual(['site', 'Asia/Seoul', '2026-11-25T00:00:00.000Z', 2, 5]);
  });
  it('exceeded → Retry-After to the next site-local midnight and a once-per-site-day warning flag, both from PostgreSQL', async () => {
    const { calls, q } = capture([[], [{ s: 54000, first: 1 }]]);
    expect(await reserveQuota(q as never, 'site', 'Asia/Seoul', '2026-11-25T00:00:00.000Z', 2, 5)).toEqual({ ok: false, retryAfterSec: 54000, firstWarning: true });
    expect(calls[1]!.sql).toContain("interval '1 day'");
    expect(calls[1]!.sql).toContain('warned_at is null');
    expect(calls[1]!.params).toEqual(['site', 'Asia/Seoul', '2026-11-25T00:00:00.000Z']);
  });
  it('a batch larger than the whole quota is refused without adding to the usage', async () => {
    const { calls, q } = capture([[{ s: 10, first: 0 }]]);
    expect(await reserveQuota(q as never, 'site', 'UTC', '2026-11-25T23:59:50.000Z', 6, 5)).toEqual({ ok: false, retryAfterSec: 10, firstWarning: false });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).not.toContain('n + excluded.n');
  });
});
