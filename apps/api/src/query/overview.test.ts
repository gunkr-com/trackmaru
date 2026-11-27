// Unit: overview helpers that only format DB-computed values (no time-zone arithmetic in Node, ADR-006).
import { describe, expect, it } from 'vitest';
import { M1_UNAVAILABLE, hourLabel } from './overview.ts';

describe('hourLabel', () => {
  it('formats the DB-provided local hour and UTC offset seconds as "HH:00 ±HH:MM"', () => {
    expect(hourLabel('01', -25_200)).toBe('01:00 -07:00');
    expect(hourLabel('01', -28_800)).toBe('01:00 -08:00');
    expect(hourLabel('17', 32_400)).toBe('17:00 +09:00');
    expect(hourLabel('00', 0)).toBe('00:00 +00:00');
    expect(hourLabel('09', 19_800)).toBe('09:00 +05:30');
  });
});

describe('M1_UNAVAILABLE', () => {
  it('lists exactly the M2 overview fields from constants query.fields_by_stage', () => {
    expect(M1_UNAVAILABLE).toEqual(['session_basis.engaged', 'session_basis.session_active_ms_median', 'session_basis.memory_id', 'compare', 'meta.coverage']);
  });
});
