// stub-constants.ts is the only contract input of the inline stub. It is checked against the smaller stub keep
// list so the stub bundle never pulls core constants. Core reuses these exports.
import { describe, expect, it, vi } from 'vitest';

vi.mock('@trackmaru/contracts/constants', async (orig) => {
  const { prune, KEEP_STUB } = await import('./build/keep.ts');
  const real = (await orig()) as { CONSTANTS: Record<string, unknown> };
  return { CONSTANTS: prune(real.CONSTANTS, KEEP_STUB) };
});
vi.mock('@trackmaru/contracts/schemas/common.schema.json', async (orig) => {
  const { prune, KEEP_COMMON_STUB } = await import('./build/keep.ts');
  const real = (await orig()) as { default: Record<string, unknown> };
  return { default: prune(real.default, KEEP_COMMON_STUB) };
});

const real = (await vi.importActual('@trackmaru/contracts/constants')) as typeof import('@trackmaru/contracts/constants');
const common = (await vi.importActual('@trackmaru/contracts/schemas/common.schema.json')) as {
  default: { $defs: Record<string, { pattern: string }> };
};
const C = real.CONSTANTS;
const S = await import('./stub-constants.ts');

describe('stub constants (pruned stub build view)', () => {
  it('exports nothing beyond what the stub needs', () => {
    expect(Object.keys(S).sort()).toEqual(['ORIGIN_RE', 'PUBLIC_KEY_RE', 'SCRIPT_PATH', 'STORAGE_ID_RE', 'STORAGE_PREFIX']);
  });

  it('values the stub needs', () => {
    expect(S.PUBLIC_KEY_RE.source).toBe(C.ingest.public_key_pattern);
    expect(S.STORAGE_ID_RE.source).toBe(common.default.$defs.Uuid!.pattern);
    expect(S.ORIGIN_RE.source).toBe(new RegExp(common.default.$defs.Origin!.pattern).source);
    expect(S.STORAGE_PREFIX).toBe(C.sdk.storage_prefix);
    expect(S.SCRIPT_PATH).toBe(C.sdk.major_path);
    for (const re of [S.PUBLIC_KEY_RE, S.STORAGE_ID_RE, S.ORIGIN_RE]) expect(re.flags).toBe('');
  });

  it('example storage ids from the contract: valid one passes, public key and uppercase fail', () => {
    expect(S.STORAGE_ID_RE.test('00000000-0000-4000-8000-000000000100')).toBe(true);
    expect(S.STORAGE_ID_RE.test('00000000-0000-4000-8000-00000000010A')).toBe(false);
    expect(S.STORAGE_ID_RE.test('pk_AbCdEfGhIjKlMnOpQrStUvWx')).toBe(false);
  });
});
