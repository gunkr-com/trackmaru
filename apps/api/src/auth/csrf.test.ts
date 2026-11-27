// CSRF classification (constants auth, admin-api 공통 규칙, ADR-007).
import { describe, expect, it } from 'vitest';
import { hasBody, isJsonType, requestKind } from './csrf.ts';

describe('requestKind', () => {
  it('pre-session POST endpoints', () => {
    for (const p of ['/api/v1/auth/setup', '/api/v1/auth/login', '/api/v1/auth/accept-invite']) expect(requestKind('POST', p)).toBe('pre_session');
  });
  it('every other non-GET/HEAD request (logout included) is a state change', () => {
    expect(requestKind('POST', '/api/v1/auth/logout')).toBe('state_change');
    expect(requestKind('PATCH', '/api/v1/sites/x')).toBe('state_change');
    expect(requestKind('DELETE', '/api/v1/sites/x/members/y')).toBe('state_change');
    expect(requestKind('PUT', '/api/v1/auth/login')).toBe('state_change');
  });
  it('GET and HEAD are safe', () => {
    expect(requestKind('GET', '/api/v1/auth/me')).toBe('safe');
    expect(requestKind('HEAD', '/api/v1/sites')).toBe('safe');
  });
});

describe('content type and body detection', () => {
  it('only application/json (optional utf-8 charset)', () => {
    expect(isJsonType('application/json')).toBe(true);
    expect(isJsonType('application/json; charset=utf-8')).toBe(true);
    for (const t of [undefined, 'text/plain', 'application/x-www-form-urlencoded', 'application/jsonx']) expect(isJsonType(t)).toBe(false);
  });
  it('a body exists when Content-Length > 0 or Transfer-Encoding is set', () => {
    expect(hasBody(new Headers({ 'content-length': '2' }))).toBe(true);
    expect(hasBody(new Headers({ 'transfer-encoding': 'chunked' }))).toBe(true);
    expect(hasBody(new Headers({ 'content-length': '0' }))).toBe(false);
    expect(hasBody(new Headers())).toBe(false);
  });
});
