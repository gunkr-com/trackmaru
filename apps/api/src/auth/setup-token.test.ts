import { describe, expect, it } from 'vitest';
import { fakeDb } from '../../tests/support/fake-deps.ts';
import { sha256hex } from '../lib/crypto.ts';
import { issueSetupToken } from './setup-token.ts';

describe('issueSetupToken', () => {
  it('stores only the sha256 of a fresh token and returns the token once', async () => {
    const params: unknown[][] = [];
    const db = fakeDb((sql, p) => {
      params.push(p);
      return /count/.test(sql) ? [{ n: 0 }] : [];
    });
    const t = await issueSetupToken(db);
    expect(t).toMatch(/^[0-9A-Za-z_-]{43}$/);
    expect(params.flat()).toContain(sha256hex(t));
    expect(params.flat()).not.toContain(t);
  });
  it('refuses once a user exists (setup is closed)', async () => {
    await expect(issueSetupToken(fakeDb((sql) => (/count/.test(sql) ? [{ n: 1 }] : [])))).rejects.toThrow(/setup/);
  });
});
