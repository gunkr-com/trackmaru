// MET-01/02/04/05/07 (metrics.md): server session segmentation and session-basis summary. Pure, no tz math.
import { describe, expect, it } from 'vitest';
import { median, segmentSessions, sessionActiveMs, sessionBasis, sessionBasisM2, sessionVisitors, type QEvent } from './sessions.ts';

const MIN = 60_000;
const H = 60 * MIN;
const T0 = Date.parse('2026-11-18T00:00:00Z');
let n = 0;
const ev = (sess: string, t: number, type = 'pageview', extra: Partial<QEvent> = {}): QEvent => {
  const event_id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  return {
    session_id: sess, event_id, t, type, interactive: null, anon_id: `anon-${sess}`, local_date: '2026-11-18',
    page_id: `page-${event_id}`, idp: 'persistent', path: '/', ...extra,
  };
};

describe('segmentSessions', () => {
  it('splits when the gap is greater than SESSION_SPLIT (35 min), not when equal', () => {
    const s = segmentSessions([ev('a', T0), ev('a', T0 + 35 * MIN), ev('a', T0 + 70 * MIN + 1)]);
    expect(s.map((x) => x.events.length)).toEqual([2, 1]);
  });
  it('MAX_SESSION (24 h) is anchored at the start of the current segment, not at the first event of sess', () => {
    const events = Array.from({ length: 181 }, (_, i) => ev('b', T0 + i * 10 * MIN)); // 30 h, every 10 min
    const s = segmentSessions(events);
    expect(s).toHaveLength(2);
    expect(s[0]!.start).toBe(T0);
    expect(s[0]!.events.at(-1)!.t).toBe(T0 + 24 * H); // exactly +24 h stays in the first segment
    expect(s[1]!.start).toBe(T0 + 24 * H + 10 * MIN); // the second segment re-anchors at its own first event
  });
  it('a long chain re-anchors at every segment start (78 h → 4 segments)', () => {
    const events = Array.from({ length: 469 }, (_, i) => ev('c', T0 + i * 10 * MIN));
    const starts = segmentSessions(events).map((x) => (x.start - T0) / MIN);
    expect(starts).toEqual([0, 1450, 2900, 4350]);
  });
  it('orders ties by event_id and keeps sessions separate', () => {
    const a = ev('d', T0, 'click', { event_id: '00000000-0000-4000-8000-0000000000b2' });
    const b = ev('d', T0, 'pageview', { event_id: '00000000-0000-4000-8000-0000000000b1' });
    const s = segmentSessions([a, b, ev('e', T0)]);
    expect(s[0]!.events.map((x) => x.event_id)).toEqual([b.event_id, a.event_id]);
    expect(s).toHaveLength(2);
  });
  it('marks segments without a pageview as orphans', () => {
    const s = segmentSessions([ev('f', T0, 'engagement')]);
    expect(s[0]!.orphan).toBe(true);
  });
});

describe('sessionBasis', () => {
  it('FX-01 M1 numbers: sessions 3, visitors 2, bounce 1/3, single_page 2/3, span median 30000', () => {
    const t = (hhmmss: string) => Date.parse(`2026-11-20T${hhmmss}Z`);
    const segs = segmentSessions([
      ev('s1', t('18:00:00'), 'pageview', { anon_id: 'A1' }), ev('s1', t('18:00:40'), 'engagement', { anon_id: 'A1' }),
      ev('s1', t('18:00:40'), 'pageview', { anon_id: 'A1' }), ev('s1', t('18:01:30'), 'click', { anon_id: 'A1' }),
      ev('s1', t('18:02:10'), 'engagement', { anon_id: 'A1' }),
      ev('s2', t('19:00:00'), 'pageview', { anon_id: 'A2' }), ev('s2', t('19:00:05'), 'engagement', { anon_id: 'A2' }),
      ev('s3', t('23:00:00'), 'pageview', { anon_id: 'A1' }), ev('s3', t('23:00:30'), 'click', { anon_id: 'A1' }),
    ]);
    expect(sessionBasis(segs)).toEqual({
      sessions: 3, visitors: 2,
      bounce: { num: 1, den: 3, den_type: 'session', low_sample: true, rate: 1 / 3 },
      single_page: { num: 2, den: 3, den_type: 'session', low_sample: true, rate: 2 / 3 },
      session_span_ms_median: 30_000,
    });
  });
  it('custom events with interactive:false do not prevent a bounce; default custom does', () => {
    const quiet = segmentSessions([ev('g', T0), ev('g', T0 + 1000, 'custom', { interactive: 'false' })]);
    expect(sessionBasis(quiet).bounce.num).toBe(1);
    const loud = segmentSessions([ev('h', T0), ev('h', T0 + 1000, 'custom')]);
    expect(sessionBasis(loud).bounce.num).toBe(0);
  });
  it('no sessions → zero counts, den 0 → rate null, median null', () => {
    expect(sessionBasis([])).toEqual({
      sessions: 0, visitors: 0,
      bounce: { num: 0, den: 0, den_type: 'session', low_sample: true, rate: null },
      single_page: { num: 0, den: 0, den_type: 'session', low_sample: true, rate: null },
      session_span_ms_median: null,
    });
  });
  it('orphans are not sessions', () => {
    expect(sessionBasis(segmentSessions([ev('i', T0, 'engagement')])).sessions).toBe(0);
  });
});

describe('M2 session basis (MET-06 engaged, MET-09 active, memory_id)', () => {
  const t = (hhmmss: string) => Date.parse(`2026-11-20T${hhmmss}Z`);
  // FX-01 with engagement (e2, e5, e7, e10) and page ids p31..p34
  const fx01 = () =>
    segmentSessions([
      ev('s1', t('18:00:00'), 'pageview', { anon_id: 'A1', page_id: 'p31' }), ev('s1', t('18:00:40'), 'engagement', { anon_id: 'A1', page_id: 'p31' }),
      ev('s1', t('18:00:40'), 'pageview', { anon_id: 'A1', page_id: 'p32' }), ev('s1', t('18:01:30'), 'click', { anon_id: 'A1', page_id: 'p32' }),
      ev('s1', t('18:02:10'), 'engagement', { anon_id: 'A1', page_id: 'p32' }),
      ev('s2', t('19:00:00'), 'pageview', { anon_id: 'A2', page_id: 'p33' }), ev('s2', t('19:00:05'), 'engagement', { anon_id: 'A2', page_id: 'p33' }),
      ev('s3', t('23:00:00'), 'pageview', { anon_id: 'A1', page_id: 'p34' }), ev('s3', t('23:00:30'), 'click', { anon_id: 'A1', page_id: 'p34' }),
      ev('s3', t('23:00:31'), 'engagement', { anon_id: 'A1', page_id: 'p34' }),
    ]);
  const fx01Active = new Map([['p31', 20_000], ['p32', 60_000], ['p33', 3_000], ['p34', 12_000]]);

  it('FX-01: engaged 2/3, active median 12000 (80000, 3000, 12000), span 30000, memory_id 0/2', () => {
    expect(sessionBasisM2(fx01(), fx01Active)).toEqual({
      sessions: 3, visitors: 2,
      bounce: { num: 1, den: 3, den_type: 'session', low_sample: true, rate: 1 / 3 },
      single_page: { num: 2, den: 3, den_type: 'session', low_sample: true, rate: 2 / 3 },
      engaged: { num: 2, den: 3, den_type: 'session', low_sample: true, rate: 2 / 3 },
      session_span_ms_median: 30_000,
      session_active_ms_median: 12_000,
      memory_id: { num: 0, den: 2, den_type: 'visitor', low_sample: true, rate: 0 },
    });
  });
  it('FX-01 s1 alone: span 90000 (engagement e5 at +130 s must not count)', () => {
    expect(sessionBasisM2(fx01().filter((s) => s.session_id === 's1'), fx01Active).session_span_ms_median).toBe(90_000);
  });
  it('active time alone engages a single-pageview session at ENGAGED_ACTIVE_MS (10000, inclusive)', () => {
    const one = (active: number) =>
      sessionBasisM2(segmentSessions([ev('x', T0, 'pageview', { page_id: 'px' })]), new Map([['px', active]])).engaged.num;
    expect(one(9_999)).toBe(0);
    expect(one(10_000)).toBe(1);
  });
  it('MET-09: sum over the segment\'s pageview instances; null when none has a snapshot; nulls leave the median', () => {
    const segs = segmentSessions([
      ev('a', T0, 'pageview', { page_id: 'pa1' }), ev('a', T0 + MIN, 'pageview', { page_id: 'pa2' }),
      ev('b', T0, 'pageview', { page_id: 'pb1' }),
    ]);
    const active = new Map([['pa1', 4_000]]); // pa2 and pb1 have no snapshot
    expect(sessionActiveMs(segs[0]!, active)).toBe(4_000);
    expect(sessionActiveMs(segs[1]!, active)).toBeNull();
    expect(sessionBasisM2(segs, active).session_active_ms_median).toBe(4_000);
    expect(sessionBasisM2(segs, new Map()).session_active_ms_median).toBeNull();
  });
  it('FX-06: an engagement whose page_id has no pageview (/ghost) adds nothing to the session', () => {
    const segs = segmentSessions([
      ev('s', T0, 'pageview', { page_id: 'p61' }), ev('s', T0 + MIN, 'pageview', { page_id: 'p62' }),
      ev('s', T0 + 3 * MIN, 'engagement', { page_id: 'p62' }), ev('s', T0 + 4 * MIN, 'engagement', { page_id: 'p69' }),
    ]);
    expect(sessionActiveMs(segs[0]!, new Map([['p62', 9_000], ['p69', 1_000]]))).toBe(9_000);
  });
  it('a late snapshot counts for its instance even when its own event sits in a later (orphan) segment', () => {
    const segs = segmentSessions([ev('l', T0, 'pageview', { page_id: 'pl' }), ev('l', T0 + 40 * MIN, 'engagement', { page_id: 'pl' })]);
    expect(segs).toHaveLength(2);
    expect(segs[1]!.orphan).toBe(true);
    expect(sessionActiveMs(segs[0]!, new Map([['pl', 12_000]]))).toBe(12_000);
  });
  it('memory_id: visitors in S with any idp=memory event / visitors in S', () => {
    const segs = segmentSessions([
      ev('m', T0, 'pageview', { anon_id: 'M', idp: 'memory' }),
      ev('p', T0, 'pageview', { anon_id: 'P' }),
    ]);
    expect(sessionBasisM2(segs, new Map()).memory_id).toEqual({ num: 1, den: 2, den_type: 'visitor', low_sample: true, rate: 0.5 });
  });
  it('QCORE-02: one sess carrying two anon ids — visitors = distinct anon over ALL S events (MET-02), memory_id.den = visitors', () => {
    // Collect does not tie anon to sess, so this input is accepted over HTTP.
    const mixed = segmentSessions([
      ev('mx', T0, 'pageview', { anon_id: 'A' }),
      ev('mx', T0 + MIN, 'pageview', { anon_id: 'B', idp: 'memory' }),
    ]);
    expect(sessionBasis(mixed).visitors).toBe(2);
    const b = sessionBasisM2(mixed, new Map());
    expect(b).toMatchObject({ sessions: 1, visitors: 2, memory_id: { num: 1, den: 2 } });
    expect(sessionVisitors(mixed).size).toBe(2);
  });
  it('QCORE-02: memory_id.den always equals visitors', () => {
    const segs = segmentSessions([
      ev('my', T0, 'pageview', { anon_id: 'A' }),
      ev('my', T0 + MIN, 'click', { anon_id: 'A', idp: 'memory' }),
      ev('my', T0 + 2 * MIN, 'engagement', { anon_id: 'C' }),
      ev('mz', T0, 'pageview', { anon_id: 'A' }),
    ]);
    const b = sessionBasisM2(segs, new Map());
    expect(b.memory_id).toMatchObject({ num: 1, den: b.visitors });
    expect(b.visitors).toBe(2);
  });
  it('no sessions → engaged/memory den 0 → rate null, medians null', () => {
    const b = sessionBasisM2([], new Map());
    expect(b.engaged.rate).toBeNull();
    expect(b.memory_id.rate).toBeNull();
    expect(b.session_active_ms_median).toBeNull();
  });
});

describe('median', () => {
  it('odd → middle, even → rounded mean of the two middle values, empty → null', () => {
    expect(median([90_000, 0, 30_000])).toBe(30_000);
    expect(median([1, 2])).toBe(2);
    expect(median([10, 20, 30, 41])).toBe(25);
    expect(median([])).toBeNull();
  });
});
