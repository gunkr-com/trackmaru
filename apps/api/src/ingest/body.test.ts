// Collect request body helpers: accepted content types (CON-m02) and bounded body reading (32 KiB, V-02).
import { describe, expect, it } from 'vitest';
import { acceptedCollectType, readBounded } from './body.ts';

describe('acceptedCollectType', () => {
  it('accepts text/plain and application/json with optional utf-8 charset, case-insensitively', () => {
    for (const t of ['text/plain;charset=UTF-8', 'text/plain; charset=utf-8', 'TEXT/PLAIN', 'application/json', 'application/json; charset=UTF-8']) {
      expect(acceptedCollectType(t), t).toBe(true);
    }
  });
  it('rejects other types, other charsets and a missing header', () => {
    for (const t of [undefined, '', 'application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain;charset=latin1', 'text/html']) {
      expect(acceptedCollectType(t), String(t)).toBe(false);
    }
  });
});

describe('readBounded', () => {
  const req = (body: string | Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) => new Request('http://x/', { method: 'POST', body, headers });
  it('returns the UTF-8 text when within the limit', async () => {
    expect(await readBounded(req('{"a":1}'), 32)).toEqual({ ok: true, text: '{"a":1}' });
  });
  it('rejects a body one byte over the limit', async () => {
    expect(await readBounded(req('x'.repeat(33)), 32)).toEqual({ ok: false, reason: 'too_large' });
  });
  it('rejects early on a Content-Length above the limit', async () => {
    expect(await readBounded(req('x', { 'content-length': '999999' }), 32)).toEqual({ ok: false, reason: 'too_large' });
  });
  it('rejects invalid UTF-8 as malformed', async () => {
    expect(await readBounded(req(new Uint8Array([0x7b, 0xff, 0x7d])), 32)).toEqual({ ok: false, reason: 'malformed' });
  });
});
