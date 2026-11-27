// Session cookie and expiry rules (admin-api 공통 규칙: idle 12 h, absolute 7 d).
import { describe, expect, it } from 'vitest';
import { clearSessionCookie, readSessionCookie, sessionCookie, sessionState } from './session.ts';

const T = Date.parse('2026-11-20T00:00:00Z');
const H = 3_600_000;

describe('session cookie', () => {
  it('is HttpOnly, SameSite=Strict, Path=/ and Secure unless explicitly disabled for http://localhost', () => {
    expect(sessionCookie('abc', true)).toBe('tm_session=abc; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800; Secure');
    expect(sessionCookie('abc', false)).toBe('tm_session=abc; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800');
    expect(clearSessionCookie(true)).toBe('tm_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure');
  });
  it('reads tm_session from a Cookie header among others', () => {
    expect(readSessionCookie('a=1; tm_session=xyz; b=2')).toBe('xyz');
    expect(readSessionCookie('a=1')).toBeUndefined();
    expect(readSessionCookie(undefined)).toBeUndefined();
  });
});

describe('sessionState', () => {
  const row = { created_at: new Date(T), last_seen_at: new Date(T), expires_at: new Date(T + 7 * 24 * H) };
  it('valid within the idle window', () => {
    expect(sessionState(row, T + 11 * H)).toBe('valid');
  });
  it('expired after 12 h idle', () => {
    expect(sessionState(row, T + 12 * H + 1)).toBe('expired');
  });
  it('expired after the 7 d absolute limit even if active', () => {
    expect(sessionState({ ...row, last_seen_at: new Date(T + 7 * 24 * H - H) }, T + 7 * 24 * H + 1)).toBe('expired');
  });
});
