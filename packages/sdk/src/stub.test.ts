// Entry of dist/stub.min.js: installs the stub from document.currentScript.
import { describe, expect, it } from 'vitest';

describe('stub entry', () => {
  it('reads document.currentScript', async () => {
    const s = document.createElement('script');
    s.setAttribute('data-key', 'pk_AbCdEfGhIjKlMnOpQrStUvWx');
    s.setAttribute('data-storage-id', '00000000-0000-4000-8000-000000000100');
    Object.defineProperty(document, 'currentScript', { value: s, configurable: true });
    await import('./stub.ts');
    expect(typeof (window as unknown as { trackmaru?: unknown }).trackmaru).toBe('function');
  });
});
