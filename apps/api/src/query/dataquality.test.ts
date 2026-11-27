// data-quality helpers (query-api DataQualityData; ADR-015 Q3 orphan, Q9 counters). Pure.
import { describe, expect, it } from 'vitest';
import { orphanEvents, rejectedCounts } from './dataquality.ts';
import { segmentSessions, type QEvent } from './sessions.ts';

let n = 0;
const ev = (sess: string, t: number, type = 'pageview', extra: Partial<QEvent> = {}): QEvent => {
  const event_id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  return { session_id: sess, event_id, t, type, interactive: null, anon_id: 'A', local_date: '', page_id: `pg-${sess}`, idp: 'persistent', path: '/', ...extra };
};
const B = { start: Date.parse('2026-11-21T08:00:00Z'), end: Date.parse('2026-11-22T08:00:00Z') };

describe('rejectedCounts', () => {
  it('every RejectionCounts key present (0 default); unknown reasons ignored; sums duplicates', () => {
    expect(rejectedCounts([{ reason: 'unknown_field', n: 2 }, { reason: 'unknown_field', n: 1 }, { reason: 'nope', n: 9 }])).toEqual({
      unknown_field: 3, missing_field: 0, invalid_value: 0, malformed_batch: 0, too_large: 0, origin_denied: 0, rate_limited: 0, quota_exceeded: 0,
    });
  });
});

describe('orphanEvents (a) pageview-less segment ∪ (b) page_id without a pageview, E only, counted once', () => {
  it('(a) only events of orphan segments that fall in [start, end)', () => {
    const segs = segmentSessions([
      ev('s', B.start - 60_000), // pageview just before the range (segment not orphan)
      ev('s', B.start + 50 * 60_000, 'engagement'), // gap > 35 min → orphan segment, in range
      ev('o', B.end + 60_000, 'engagement'), // orphan segment after the range → not E
    ]);
    expect(orphanEvents(segs, B, new Set())).toBe(1);
  });
  it('(b) ids are added, and an event in both sets counts once', () => {
    const segs = segmentSessions([ev('x', B.start + 1000, 'engagement', { event_id: 'dup' })]);
    expect(orphanEvents(segs, B, new Set(['dup', 'other']))).toBe(2);
  });
});
