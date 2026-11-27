// Loader row mapping (pure). The SQL itself runs against real PostgreSQL in tests/query.
import { describe, expect, it } from 'vitest';
import { instancesFromRows, type PvRow, type SnapRow } from './loaders.ts';

const pv = (page_id: string, extra: Partial<PvRow> = {}): PvRow => ({
  page_id, path: '/', anon_id: 'A', session_id: 'S', t: 0, ...extra,
});
const snap = (page_id: string, event_id: string, seq: number, active_ms: number, sdk_version = '0.2.0'): SnapRow => ({
  page_id, event_id, seq, t: 0, sdk_version, props: { active_ms, visible_ms: active_ms * 2, scroll_pct: 50, final: true, sections: [] },
});

describe('instancesFromRows', () => {
  it('joins pageviews with their highest-seq snapshot candidates and received seqs', () => {
    const out = instancesFromRows(
      [pv('p61', { path: '/six' }), pv('p62', { path: '/seven' })],
      [snap('p62', 'e2', 4, 9_000)],
      new Map([['p61', [1]], ['p62', [1, 2, 4]]]),
    );
    expect(out.map((i) => [i.page_id, i.path, i.latest?.active_ms ?? null, i.latest?.visible_ms ?? null, i.seqs])).toEqual([
      ['p61', '/six', null, null, [1]],
      ['p62', '/seven', 9_000, 18_000, [1, 2, 4]],
    ]);
  });
  it('equal-seq candidates resolve through latestSnapshot (lowest event_id)', () => {
    const out = instancesFromRows([pv('p')], [snap('p', 'e9', 3, 900), snap('p', 'e1', 3, 100)], new Map([['p', [1, 3]]]));
    expect(out[0]!.latest!.active_ms).toBe(100);
  });
  it('the SDK build comes from the selected snapshot row itself (same highest seq / lowest event_id row as scroll_pct)', () => {
    const rows = [
      snap('p', 'e9', 3, 900, '0.2.0'), snap('p', 'e1', 3, 100, '0.1.0'), // tie on seq: e1 is selected
      snap('q', 'e5', 4, 400, '9.9.9'), snap('q', 'e2', 2, 200, '0.2.0'), // higher seq wins whatever its build
    ];
    const out = instancesFromRows([pv('p'), pv('q')], rows, new Map());
    expect([out[0]!.latest!.event_id, out[0]!.latest!.sdk_version]).toEqual(['e1', '0.1.0']);
    expect([out[1]!.latest!.event_id, out[1]!.latest!.sdk_version]).toEqual(['e5', '9.9.9']);
  });
  it('snapshot rows for page ids outside the pageview set are ignored (FX-06 /ghost)', () => {
    const out = instancesFromRows([pv('p61')], [snap('p69', 'g', 2, 1_000)], new Map());
    expect(out).toHaveLength(1);
    expect(out[0]!.latest).toBeNull();
    expect(out[0]!.seqs).toEqual([]);
  });
});
