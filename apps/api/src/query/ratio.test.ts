import { describe, expect, it } from 'vitest';
import { ratio } from './ratio.ts';

describe('ratio', () => {
  it('den 0 → rate null (never 0 or NaN); low_sample when den < 30', () => {
    expect(ratio(0, 0, 'session')).toEqual({ num: 0, den: 0, den_type: 'session', low_sample: true, rate: null });
    expect(ratio(3, 30, 'session')).toEqual({ num: 3, den: 30, den_type: 'session', low_sample: false, rate: 0.1 });
  });
  it('refuses a numerator larger than the denominator (分子 ⊆ 分母)', () => {
    expect(() => ratio(2, 1, 'session')).toThrow(/numerator/);
  });
});
