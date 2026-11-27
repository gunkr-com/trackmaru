import { describe, expect, it } from 'vitest';
import { addDays, defaultRange, isCalendarDate, rangeDays, todayInZone, validateRange } from './dates.ts';

describe('local date helpers (date strings only; server buckets are never re-classified)', () => {
  it('addDays works on YYYY-MM-DD across month and year ends', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
  });

  it('rangeDays is inclusive', () => {
    expect(rangeDays('2026-11-20', '2026-11-20')).toBe(1);
    expect(rangeDays('2026-11-14', '2026-11-20')).toBe(7);
  });

  it('todayInZone uses the site time zone for the default range only', () => {
    const now = new Date('2026-11-21T07:50:00Z');
    expect(todayInZone('UTC', now)).toBe('2026-11-21');
    expect(todayInZone('Asia/Seoul', now)).toBe('2026-11-21');
  });

  it('defaultRange is the last 7 days including today', () => {
    expect(defaultRange('UTC', new Date('2026-11-20T12:00:00Z'))).toEqual({ from: '2026-11-14', to: '2026-11-20' });
  });
});

describe('validateRange (query-api: from ≤ to, max 400 days)', () => {
  it('accepts a normal range', () => {
    expect(validateRange('2026-11-14', '2026-11-20')).toBeNull();
  });
  it('rejects bad format, reversed and too long ranges with Korean messages', () => {
    expect(validateRange('2026-13-01', '2026-11-20')).toMatch(/날짜 형식/);
    expect(validateRange('2026-11-21', '2026-11-20')).toMatch(/시작일/);
    expect(validateRange('2025-01-01', '2026-11-20')).toMatch(/400일/);
  });
  it('400 days exactly is allowed', () => {
    expect(validateRange('2026-01-01', addDays('2026-01-01', 399))).toBeNull();
  });
});

describe('isCalendarDate (QA O-6)', () => {
  it.each([['2026-02-28', true], ['2028-02-29', true], ['2026-02-29', false], ['2026-02-31', false], ['2026-13-01', false], ['2026-00-10', false], ['2026-1-01', false]])('%s → %s', (d, ok) => {
    expect(isCalendarDate(d)).toBe(ok);
  });
});
