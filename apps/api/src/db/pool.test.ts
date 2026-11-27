// Unit: pool configuration (no DB). Behaviour against PostgreSQL is in tests/db/migrate.test.ts (T-MIG-07).
import { describe, expect, it } from 'vitest';
import { poolConfig } from './pool.ts';

describe('poolConfig', () => {
  it('pins search_path to the app schema and parses int8/numeric counts as numbers', () => {
    const c = poolConfig({ connectionString: 'postgres://u:p@h:1/d' });
    expect(c.options).toBe('-c search_path=trackmaru');
    const parse = c.types!.getTypeParser(20, 'text') as (v: string) => unknown;
    expect(parse('42')).toBe(42);
  });
  it('refuses int8 values beyond the safe integer range instead of silently rounding', () => {
    const parse = poolConfig({ connectionString: 'postgres://x' }).types!.getTypeParser(20, 'text') as (v: string) => unknown;
    expect(() => parse('9007199254740993')).toThrow(/int8/);
  });
});
