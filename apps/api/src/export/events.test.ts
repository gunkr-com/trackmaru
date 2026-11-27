// Unit: events JSONL pieces (export.md kind=events; interpretation r1 E3/E9). Streaming + SQL are in tests/export.
import { describe, expect, it } from 'vitest';
import { validator } from '../lib/contract.ts';
import { eventLine, eventsStream, exportFilename, exportHeader } from './events.ts';

const ROW = {
  event_id: '00000000-0000-4000-8000-000000000104', type: 'click', occurred_at: new Date('2026-11-20T20:01:30Z'),
  received_at: new Date('2026-11-20T20:01:30.250Z'), anon_id: '00000000-0000-4000-8000-000000000011', id_persistence: 'persistent',
  session_id: '00000000-0000-4000-8000-000000000021', page_id: '00000000-0000-4000-8000-000000000032', seq: 2, path: '/projects',
  query: null, referrer_host: null, nav: null, vw: null, browser: 'chrome', browser_major: 142, os: 'macos', device_type: 'desktop',
  is_bot: false, bot_reason: null, is_internal: false, flags: [], sdk_version: '0.1.0', contract_version: 1,
  props: { kind: 'download', dpath: '/files/resume.pdf', ext: 'pdf', section: 'list' },
};

describe('eventLine', () => {
  it('stored columns as-is in schema order; timestamps ISO Z; stored query null → {} (schema requires an object)', () => {
    const line = eventLine(ROW);
    expect(line.endsWith('\n')).toBe(true);
    const o = JSON.parse(line);
    expect(Object.keys(o)).toEqual(Object.keys((validator('export', 'ExportEventRow').schema as { properties: object }).properties));
    expect(o).toMatchObject({ occurred_at: '2026-11-20T20:01:30.000Z', received_at: '2026-11-20T20:01:30.250Z', query: {}, browser_major: 142 });
    expect(validator('export', 'ExportEventRow')(o)).toBe(true);
  });
  it('E3a pageview: ingest stores props {} and moves q/ref/nav/vw to columns → props is rebuilt from those columns (PageviewProps)', () => {
    const pv = { ...ROW, type: 'pageview', query: { utm_source: 'news' }, referrer_host: 'search.example', nav: 'initial', vw: 'lg', props: {} };
    const o = JSON.parse(eventLine(pv));
    expect(o).toMatchObject({ query: { utm_source: 'news' }, referrer_host: 'search.example', nav: 'initial', vw: 'lg' });
    expect(o.props).toEqual({ q: { utm_source: 'news' }, ref: 'search.example', nav: 'initial', vw: 'lg' });
    expect(validator('export', 'ExportEventRow')(o)).toBe(true);
    expect(JSON.parse(eventLine({ ...pv, query: null, referrer_host: null })).props).toEqual({ q: {}, ref: null, nav: 'initial', vw: 'lg' });
  });
  it('other types keep their stored props untouched', () => {
    expect(JSON.parse(eventLine(ROW)).props).toEqual(ROW.props);
  });
  it('never emits site_id or a column outside ExportEventRow', () => {
    const o = JSON.parse(eventLine({ ...ROW, site_id: '00000000-0000-4000-8000-000000000100', extra: 1 } as never));
    expect(o).not.toHaveProperty('site_id');
    expect(o).not.toHaveProperty('extra');
  });
});

describe('exportHeader / exportFilename', () => {
  it('ExportHeader with contract and metrics_version from constants', () => {
    const h = exportHeader('trackmaru-events', { siteId: '00000000-0000-4000-8000-000000000100', tz: 'America/Los_Angeles' }, new Date('2026-11-25T00:00:00Z'), '2026-11-20', '2026-11-21');
    expect(h).toEqual({
      format: 'trackmaru-events', format_version: 1, contract: 2, metrics_version: 2, site_id: '00000000-0000-4000-8000-000000000100',
      tz: 'America/Los_Angeles', exported_at: '2026-11-25T00:00:00.000Z', from: '2026-11-20', to: '2026-11-21',
    });
    expect(validator('export', 'ExportHeader')(h)).toBe(true);
    expect(exportHeader('trackmaru-config', { siteId: h.site_id, tz: h.tz }, new Date(0), null, null)).toMatchObject({ from: null, to: null });
  });
  it('download names (shared with the dashboard): trackmaru-<kind>[-<endpoint>]-<from>-<to>.<ext>, config without dates', () => {
    expect(exportFilename({ kind: 'events', from: '2026-11-20', to: '2026-11-21' })).toBe('trackmaru-events-2026-11-20-2026-11-21.jsonl');
    expect(exportFilename({ kind: 'query_csv', endpoint: 'goal-metrics', from: '2026-11-20', to: '2026-11-20' })).toBe('trackmaru-query_csv-goal-metrics-2026-11-20-2026-11-20.csv');
    expect(exportFilename({ kind: 'config' })).toBe('trackmaru-config.json');
  });
});

// Scripted transaction double: records how the export's transaction ended and every SQL it ran inside.
function scriptedDb(o: { tz?: string | null; batches: (number | 'fail')[] }) {
  const state = { tx: 'none' as 'none' | 'open' | 'commit' | 'rollback', sql: [] as { sql: string; params: unknown[] }[] };
  let n = 0;
  const q = {
    async query(sql: string, params: unknown[] = []) {
      state.sql.push({ sql, params });
      if (sql.startsWith('set transaction')) return [];
      if (sql.includes('from sites')) return o.tz === null ? [] : [{ timezone: o.tz ?? 'America/Los_Angeles' }];
      if (sql.includes('extract(epoch')) return [{ start: 0, end: 86_400_000 }];
      if (sql.includes('from events')) {
        const b = o.batches[n++] ?? 0;
        if (b === 'fail') throw new Error('connection lost');
        return Array.from({ length: b }, (_, i) => ({ ...ROW, event_id: `00000000-0000-4000-8000-${String(n * 10_000 + i).padStart(12, '0')}`, k_at: '2026-11-20 20:01:30+00', k_id: ROW.event_id }));
      }
      throw new Error(`unexpected SQL ${sql}`);
    },
  };
  const db = {
    query: q.query,
    async tx<T>(fn: (x: typeof q) => Promise<T>) {
      state.tx = 'open';
      try {
        const r = await fn(q);
        state.tx = 'commit';
        return r;
      } catch (e) {
        state.tx = 'rollback';
        throw e;
      }
    },
    tzdataVersion: async () => '2026f',
    close: async () => {},
  };
  return { db: db as never, state };
}
const CTX = { siteId: '00000000-0000-4000-8000-000000000100', tz: 'Europe/Paris', role: 'owner' as const, settings: { respect_signals: true, query_allow: [] } };
async function drain(s: ReadableStream<Uint8Array>) {
  const reader = s.getReader();
  const dec = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += dec.decode(value);
  }
}

describe('eventsStream transaction and snapshot', () => {
  it('header tz and day bounds use sites.timezone read INSIDE the snapshot, not the earlier site-access context', async () => {
    const { db, state } = scriptedDb({ tz: 'Asia/Seoul', batches: [2] });
    const text = await drain((await eventsStream(db, CTX, '2026-11-20', '2026-11-20', new Date(0)))!);
    expect(JSON.parse(text.split('\n')[0]!).tz).toBe('Asia/Seoul');
    expect(state.sql.find((x) => x.sql.includes('extract(epoch'))!.params[0]).toBe('Asia/Seoul');
    expect(state.tx).toBe('commit');
  });
  it('a site gone in the snapshot (hard delete after site access) → null, transaction ended', async () => {
    const { db, state } = scriptedDb({ tz: null, batches: [] });
    expect(await eventsStream(db, CTX, '2026-11-20', '2026-11-20', new Date(0))).toBeNull();
    expect(state.tx).not.toBe('open');
  });
  it('a DB error on a later batch errors the stream and rolls the transaction back; what arrived ends on a newline, so a final newline is no proof of completeness', async () => {
    const { db, state } = scriptedDb({ batches: [1000, 'fail'] });
    const s = (await eventsStream(db, CTX, '2026-11-20', '2026-11-20', new Date(0)))!;
    const reader = s.getReader();
    const dec = new TextDecoder();
    let got = '';
    let err: unknown;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += dec.decode(value);
      }
    } catch (e) {
      err = e;
    }
    expect(String(err)).toContain('connection lost');
    expect(state.tx).toBe('rollback');
    expect(got.endsWith('\n')).toBe(true);
    expect(got.split('\n').length - 1).toBe(1001); // header + one full batch, then nothing
  });
  // AGY review M2-B: the client goes away while a batch query is still running. Once cancelled, the rows that
  // arrive afterwards are never serialised or enqueued (no ERR_INVALID_STATE path), and the transaction ends once.
  for (const late of ['full', 'short', 'fail'] as const) {
    it(`cancel while a batch is awaited (${late} batch arrives after) → nothing serialised or enqueued, tx committed`, async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let reads = 0; // property reads on the late rows = serialisation work
      let txs = 0;
      const state = { tx: 'none' };
      let n = 0;
      const lateRow = (i: number) => new Proxy({ ...ROW, event_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, k_at: '2026-11-20 20:01:30+00', k_id: ROW.event_id }, {
        get(t, k, rcv) {
          reads++;
          return Reflect.get(t, k, rcv);
        },
      });
      const q = {
        async query(sql: string) {
          if (sql.startsWith('set transaction')) return [];
          if (sql.includes('from sites')) return [{ timezone: 'UTC' }];
          if (sql.includes('extract(epoch')) return [{ start: 0, end: 86_400_000 }];
          if (sql.includes('from events')) {
            if (n++ === 0) return Array.from({ length: 1000 }, (_, i) => ({ ...ROW, k_at: '2026-11-20 20:01:30+00', k_id: String(i) }));
            await gate;
            if (late === 'fail') throw new Error('connection lost');
            return Array.from({ length: late === 'full' ? 1000 : 3 }, (_, i) => lateRow(i));
          }
          throw new Error(`unexpected SQL ${sql}`);
        },
      };
      const db = {
        async tx<T>(fn: (x: typeof q) => Promise<T>) {
          txs++;
          try {
            const r = await fn(q);
            state.tx = 'commit';
            return r;
          } catch (e) {
            state.tx = 'rollback';
            throw e;
          }
        },
      };
      const reader = (await eventsStream(db as never, CTX, '2026-11-20', '2026-11-20', new Date(0)))!.getReader();
      await reader.read(); // header
      await reader.read(); // first batch
      const pending = reader.read(); // pulls batch 2, which waits on the gate
      await new Promise((r) => setTimeout(r, 5));
      expect(n).toBe(2);
      await reader.cancel();
      expect(await pending).toEqual({ done: true, value: undefined });
      expect(state.tx).toBe('commit');
      release();
      await new Promise((r) => setTimeout(r, 20));
      expect(reads).toBe(0);
      expect({ txs, tx: state.tx, batches: n }).toEqual({ txs: 1, tx: 'commit', batches: 2 });
    });
  }
  it('cancel mid-stream ends the transaction and runs no further batch', async () => {
    const { db, state } = scriptedDb({ batches: [1000, 1000, 1000] });
    const reader = (await eventsStream(db, CTX, '2026-11-20', '2026-11-20', new Date(0)))!.getReader();
    await reader.read(); // header
    await reader.read(); // first batch
    await reader.cancel();
    const batches = state.sql.filter((x) => x.sql.includes('from events')).length;
    expect(state.tx).toBe('commit');
    await new Promise((r) => setTimeout(r, 20));
    expect(state.sql.filter((x) => x.sql.includes('from events')).length).toBe(batches);
  });
});
