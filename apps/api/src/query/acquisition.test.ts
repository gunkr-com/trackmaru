// sources / devices (query-api SourcesData, DevicesData): attributed to the ENTRY pageview of each S session.
// Ordering and cuts per ADR-015 Q7/Q8/Q12. Pure.
import { describe, expect, it } from 'vitest';
import { devicesData, sourcesData } from './acquisition.ts';
import { segmentSessions, type QEvent } from './sessions.ts';

let n = 0;
const T0 = Date.parse('2026-11-20T18:00:00Z');
const ev = (sess: string, t: number, extra: Partial<QEvent> = {}): QEvent => {
  const event_id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  return {
    session_id: sess, event_id, t, type: 'pageview', interactive: null, anon_id: `anon-${sess}`, local_date: '2026-11-20',
    page_id: `pg-${event_id}`, idp: 'persistent', path: '/', referrer_host: null, query: {},
    device_type: 'desktop', browser: 'chrome', os: 'macos', vw: 'lg', ...extra,
  };
};

describe('sourcesData', () => {
  it('FX-01: referrers [{null, 2 sessions, 1 visitor}, {search.example, 1, 1}], utm []', () => {
    const S = segmentSessions([
      ev('s1', T0, { anon_id: 'A1' }), ev('s1', T0 + 40_000, { anon_id: 'A1' }),
      ev('s2', T0 + 3_600_000, { anon_id: 'A2', referrer_host: 'search.example' }),
      ev('s3', T0 + 18_000_000, { anon_id: 'A1' }),
    ]);
    expect(sourcesData(S, undefined)).toEqual({
      referrers: [{ host: null, sessions: 2, visitors: 1 }, { host: 'search.example', sessions: 1, visitors: 1 }],
      utm: [],
    });
  });
  it('only the entry pageview counts: a later pageview with a referrer or UTM does not re-attribute the session', () => {
    const S = segmentSessions([ev('x', T0), ev('x', T0 + 1000, { referrer_host: 'late.example', query: { utm_source: 'late' } })]);
    expect(sourcesData(S, undefined)).toEqual({ referrers: [{ host: null, sessions: 1, visitors: 1 }], utm: [] });
  });
  it('UTM rows: sessions with ≥ 1 of source/medium/campaign, grouped by the triple, missing parts null; content/term ignored', () => {
    const S = segmentSessions([
      ev('a', T0, { query: { utm_source: 'news', utm_medium: 'email' } }),
      ev('b', T0, { query: { utm_source: 'news', utm_medium: 'email', utm_term: 'x' } }),
      ev('c', T0, { query: { utm_campaign: 'fall' } }),
      ev('d', T0, { query: { utm_content: 'only-content' } }),
      ev('e', T0, { query: null }),
    ]);
    expect(sourcesData(S, undefined).utm).toEqual([
      { source: 'news', medium: 'email', campaign: null, sessions: 2 },
      { source: null, medium: null, campaign: 'fall', sessions: 1 },
    ]);
  });
  it('ordering sessions ↓ → visitors ↓ → host ↑ with null last; limit cuts', () => {
    const S = segmentSessions([
      ev('a', T0, { referrer_host: 'b.example' }), ev('b', T0, { referrer_host: 'a.example' }), ev('c', T0),
      ev('d', T0, { referrer_host: 'c.example', anon_id: 'X' }), ev('e', T0, { referrer_host: 'c.example', anon_id: 'X' }),
    ]);
    expect(sourcesData(S, undefined).referrers.map((r) => r.host)).toEqual(['c.example', 'a.example', 'b.example', null]);
    expect(sourcesData(S, 2).referrers.map((r) => r.host)).toEqual(['c.example', 'a.example']);
  });
  it('visitors per referrer = distinct anon over all events of those sessions (MET-02, QCORE-02)', () => {
    const S = segmentSessions([ev('m', T0, { anon_id: 'A' }), ev('m', T0 + 1000, { anon_id: 'B' })]);
    expect(sourcesData(S, undefined).referrers).toEqual([{ host: null, sessions: 1, visitors: 2 }]);
  });
});

describe('devicesData', () => {
  it('FX-01: desktop / chrome / macos / lg × 3 (stored slugs, not display names)', () => {
    const S = segmentSessions([ev('s1', T0), ev('s2', T0), ev('s3', T0)]);
    expect(devicesData(S, undefined)).toEqual({
      device_type: [{ value: 'desktop', sessions: 3 }], browser: [{ value: 'chrome', sessions: 3 }],
      os: [{ value: 'macos', sessions: 3 }], viewport: [{ value: 'lg', sessions: 3 }],
    });
  });
  it('null browser / os / vw → "unknown"; entry pageview only; sessions ↓ → value ↑', () => {
    const S = segmentSessions([
      ev('a', T0, { browser: null, os: null, vw: null, device_type: 'unknown' }), ev('a', T0 + 1000, { browser: 'firefox' }),
      ev('b', T0, { browser: 'safari', os: 'ios', device_type: 'mobile', vw: 'xs' }),
      ev('c', T0, { browser: 'safari', os: 'ios', device_type: 'mobile', vw: 'xs' }),
    ]);
    const d = devicesData(S, undefined);
    expect(d.browser).toEqual([{ value: 'safari', sessions: 2 }, { value: 'unknown', sessions: 1 }]);
    expect(d.os).toEqual([{ value: 'ios', sessions: 2 }, { value: 'unknown', sessions: 1 }]);
    expect(d.device_type).toEqual([{ value: 'mobile', sessions: 2 }, { value: 'unknown', sessions: 1 }]);
    expect(d.viewport).toEqual([{ value: 'xs', sessions: 2 }, { value: 'unknown', sessions: 1 }]);
  });
  it('top cuts browser and os only (default 10); device_type and viewport are never cut', () => {
    const S = segmentSessions(Array.from({ length: 12 }, (_, i) => ev(`s${i}`, T0, { browser: `b${String(i).padStart(2, '0')}`, os: `o${i}` })));
    expect(devicesData(S, undefined).browser).toHaveLength(10);
    expect(devicesData(S, 3).browser.map((r) => r.value)).toEqual(['b00', 'b01', 'b02']);
    expect(devicesData(S, 3).os).toHaveLength(3);
    expect(devicesData(S, 1).device_type).toEqual([{ value: 'desktop', sessions: 12 }]);
  });
});
