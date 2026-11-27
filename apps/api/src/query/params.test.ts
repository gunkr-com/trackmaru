// QueryParams (query-api 공통): required from/to, ≤ 400 days, hour interval ≤ 7 days, no unknown params.
import { describe, expect, it } from 'vitest';
import { parseQueryParams } from './params.ts';

const p = (s: string) => parseQueryParams(new URLSearchParams(s));

describe('parseQueryParams', () => {
  it('accepts from/to and defaults interval to day', () => {
    expect(p('from=2026-11-20&to=2026-11-21')).toEqual({ ok: true, value: { from: '2026-11-20', to: '2026-11-21', interval: 'day', compare: null } });
    expect(p('from=2026-11-01&to=2026-11-01&interval=hour')).toMatchObject({ ok: true, value: { interval: 'hour' } });
    expect(p('from=2026-11-20&to=2026-11-20&limit=7&top=3')).toMatchObject({ ok: true, value: { limit: 7, top: 3 } });
  });
  it('rejects missing or malformed dates, reversed ranges and ranges over 400 days', () => {
    for (const q of ['from=2026-11-20', 'to=2026-11-20', 'from=2026-13-01&to=2026-13-02', 'from=2026-11-21&to=2026-11-20', 'from=2025-01-01&to=2026-02-05']) {
      expect(p(q).ok, q).toBe(false);
    }
    expect(p('from=2025-10-18&to=2026-11-21').ok).toBe(true); // exactly 400 days inclusive
  });
  it('hour interval only up to 7 days', () => {
    expect(p('from=2026-11-01&to=2026-11-07&interval=hour').ok).toBe(true);
    expect(p('from=2026-11-01&to=2026-11-08&interval=hour').ok).toBe(false);
  });
  it('rejects unknown and duplicated parameters', () => {
    expect(p('from=2026-11-20&to=2026-11-20&x=1').ok).toBe(false);
    expect(p('from=2026-11-20&to=2026-11-20&from=2026-11-19').ok).toBe(false);
  });
  it('M1: filters are not available yet (400); compare=previous is accepted (response compare stays null)', () => {
    expect(p('from=2026-11-20&to=2026-11-20&path_group=blog').ok).toBe(false);
    expect(p('from=2026-11-20&to=2026-11-20&compare=previous')).toMatchObject({ ok: true, value: { compare: 'previous' } });
  });
  it('M2: filters pass through (ADR-015 Q1); empty source = direct; schema limits still apply', () => {
    const m2 = (s: string) => parseQueryParams(new URLSearchParams(s), 'M2');
    expect(m2('from=2026-11-20&to=2026-11-20')).toMatchObject({ ok: true, value: { filters: { path_group: null, source: null, device: null } } });
    expect(m2('from=2026-11-20&to=2026-11-20&path_group=blog&source=search.example&device=mobile')).toMatchObject({
      ok: true, value: { filters: { path_group: 'blog', source: 'search.example', device: 'mobile' } },
    });
    expect(m2('from=2026-11-20&to=2026-11-20&source=')).toMatchObject({ ok: true, value: { filters: { source: '' } } });
    expect(m2('from=2026-11-20&to=2026-11-20&device=phone').ok).toBe(false);
    expect(m2(`from=2026-11-20&to=2026-11-20&path_group=${'x'.repeat(65)}`).ok).toBe(false);
  });
});
