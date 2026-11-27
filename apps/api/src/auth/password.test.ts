// argon2id (@node-rs/argon2, ADR-007).
import { describe, expect, it } from 'vitest';
import { dummyVerify, hashPassword, verifyPassword } from './password.ts';

describe('password hashing', () => {
  it('produces an argon2id PHC string and verifies only the right password', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h).toMatch(/^\$argon2id\$/);
    expect(h).not.toContain('correct');
    expect(await verifyPassword(h, 'correct horse battery')).toBe(true);
    expect(await verifyPassword(h, 'wrong horse battery!')).toBe(false);
  });
  it('treats a missing or malformed hash as a failed verification', async () => {
    expect(await verifyPassword(null, 'whatever-long-pass')).toBe(false);
    expect(await verifyPassword('not-a-hash', 'whatever-long-pass')).toBe(false);
  });
  it('dummyVerify always returns false (timing equaliser for unknown logins)', async () => {
    expect(await dummyVerify('anything at all')).toBe(false);
  });
});
