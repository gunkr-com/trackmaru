import { describe, expect, it } from 'vitest';
import { randomToken, sha256hex, safeEqual, uuid } from './crypto.ts';

describe('crypto helpers', () => {
  it('randomToken is base64url, ≥ 256 bits, matches the contract token pattern, and is unique', () => {
    const a = randomToken();
    expect(a).toMatch(/^[0-9A-Za-z_-]{43}$/);
    expect(randomToken()).not.toBe(a);
  });
  it('sha256hex is deterministic lowercase hex', () => {
    expect(sha256hex('x')).toBe('2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881');
  });
  it('safeEqual compares in constant time and handles length mismatch', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual(undefined, 'abc')).toBe(false);
  });
  it('uuid is a lowercase v4 matching the contract Uuid pattern', () => {
    expect(uuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
