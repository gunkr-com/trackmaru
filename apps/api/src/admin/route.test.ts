// Unit: pure admin helpers. Full behaviour on PostgreSQL: tests/admin/sites.test.ts.
import { describe, expect, it } from 'vitest';
import { forbiddenQueryKeys, installState } from './route.ts';

describe('forbiddenQueryKeys (SiteSettings.query_allow, R2-01 / P-04)', () => {
  it('rejects exact forbidden keys and forbidden segments, allows utm_id and plain keys', () => {
    expect(forbiddenQueryKeys(['utm_id', 'lang', 'ref'])).toEqual([]);
    expect(forbiddenQueryKeys(['email', 'session_id', 'api_key', 'user_name'])).toEqual(['email', 'session_id', 'api_key', 'user_name']);
  });
});

describe('installState', () => {
  const now = Date.parse('2026-11-25T00:00:00Z');
  it('receiving when an event arrived in the last 24 h', () => {
    expect(installState(new Date(now - 3_600_000), 5, now)).toBe('receiving');
  });
  it('rejected when only rejections happened in the last 24 h', () => {
    expect(installState(null, 2, now)).toBe('rejected');
    expect(installState(new Date(now - 30 * 3_600_000), 1, now)).toBe('rejected');
  });
  it('waiting otherwise', () => {
    expect(installState(null, 0, now)).toBe('waiting');
  });
});
