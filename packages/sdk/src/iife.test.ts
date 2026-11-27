// Entry of dist/tm.js: boots from document.currentScript.
import { describe, expect, it } from 'vitest';

describe('tm.js entry', () => {
  it('boots from document.currentScript and installs the SDK handler', async () => {
    const s = document.createElement('script');
    s.setAttribute('data-key', 'pk_AbCdEfGhIjKlMnOpQrStUvWx');
    s.setAttribute('data-storage-id', '00000000-0000-4000-8000-000000000100');
    s.setAttribute('src', 'http://api.localhost:5101/s/v1/tm.js');
    Object.defineProperty(document, 'currentScript', { value: s, configurable: true });
    await import('./iife.ts');
    expect(typeof (window as unknown as { trackmaru?: { v?: string } }).trackmaru?.v).toBe('string');
  });
});
