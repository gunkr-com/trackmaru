import stubJson from '@trackmaru/sdk/stub.json';
import stubMin from '@trackmaru/sdk/stub?raw';
import { describe, expect, it } from 'vitest';
import { parseStubArtifact } from './stub-artifact.ts';
import { STUB } from './stub-source.ts';

// The install stub must be the SDK build artifact, never hand-written code (contracts/sdk-api.md §1).
// integrity is read from stub.json at build time, never hard-coded (SDK worker notice 2026-11-14).
describe('stub-source', () => {
  it('uses the SDK build artifact @trackmaru/sdk/stub.json', () => {
    expect(STUB).not.toBeNull();
    expect(STUB).toEqual(parseStubArtifact(stubJson));
  });

  it('code is byte-identical to stub.min.js, bytes is its UTF-8 length, integrity is its sha256', async () => {
    const stub = STUB!;
    const body = new TextEncoder().encode(stub.code);
    expect(stub.code).toBe(stubMin);
    expect(stub.bytes).toBe(body.length);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
    expect(stub.integrity).toBe(`sha256-${btoa(String.fromCharCode(...digest))}`);
  });
});
