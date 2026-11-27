import { describe, expect, it } from 'vitest';
import { FAKE_STUB } from '../test-support/examples.ts';
import { parseStubArtifact } from './stub-artifact.ts';

describe('parseStubArtifact (@trackmaru/sdk/stub.json: {code, integrity, version, bytes})', () => {
  it('accepts the agreed shape', () => {
    expect(parseStubArtifact(FAKE_STUB)).toEqual(FAKE_STUB);
  });

  it.each([
    ['null', null],
    ['missing code', { ...FAKE_STUB, code: '' }],
    ['integrity not sha256-base64', { ...FAKE_STUB, integrity: 'md5-abc' }],
    ['code with </script> would break the inline snippet', { ...FAKE_STUB, code: 'a</script><b>' }],
    ['code with leading whitespace breaks the CSP hash', { ...FAKE_STUB, code: ' x' }],
    ['bytes not a number', { ...FAKE_STUB, bytes: '41' }],
  ])('rejects %s', (_name, value) => {
    expect(parseStubArtifact(value)).toBeNull();
  });
});
