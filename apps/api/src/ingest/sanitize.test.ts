// U-SAN-path / U-SAN-query / U-SAN-ref: server second line of defence (ingest-api §정제, privacy.sanitize).
// Runs the shared server_* cases from contracts/cases/sanitize.json with the PRODUCT functions
// (contracts/tests/sanitize-ref.ts is test-only and must not be imported here).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { sanitizePath, sanitizeQuery, sanitizeRef } from './sanitize.ts';

interface Case {
  id: string;
  kind: string;
  input: { path?: string; q?: Record<string, string> };
  config?: { site_query_allow?: string[] };
  expect: { path?: string; q?: Record<string, string>; masked?: boolean };
}
const cases: Case[] = JSON.parse(
  readFileSync(fileURLToPath(import.meta.resolve('@trackmaru/contracts/cases/sanitize.json')), 'utf8'),
).cases;

describe('shared server cases (cases/sanitize.json)', () => {
  const server = cases.filter((c) => c.kind.startsWith('server_'));
  it('has the 10 server cases of the frozen contract', () => {
    expect(server.map((c) => c.id)).toEqual(['P01', 'P02', 'P03', 'P04', 'P05', 'S01', 'S02', 'S03', 'S04', 'S05']);
  });
  for (const c of server) {
    it(`${c.id} ${c.kind}`, () => {
      if (c.kind === 'server_path') {
        expect(sanitizePath(c.input.path!)).toEqual({ path: c.expect.path, masked: c.expect.masked });
      } else {
        expect(sanitizeQuery(c.input.q!, c.config?.site_query_allow ?? [])).toEqual({ q: c.expect.q, masked: c.expect.masked });
      }
    });
  }
});

describe('sanitizePath', () => {
  it('drops anything after # (defensive; schema forbids it)', () => {
    expect(sanitizePath('/a#access_token=zzz').path).toBe('/a');
  });
  it('masks uuid, jwt, long token, phone segments', () => {
    expect(sanitizePath('/o/123e4567-e89b-42d3-a456-426614174000').path).toBe('/o/[id]');
    expect(sanitizePath('/t/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig').path).toBe('/t/[token]');
    expect(sanitizePath(`/k/${'a'.repeat(32)}`).path).toBe('/k/[token]');
    expect(sanitizePath('/p/+1 604 555 0100').path).toBe('/p/[phone]');
  });
  it('is idempotent on its own output', () => {
    const once = sanitizePath('/u/jane.doe%40example.com/orders/123456789012');
    expect(sanitizePath(once.path)).toEqual({ path: once.path, masked: false });
  });
  it('keeps the root path and empty segments as-is', () => {
    expect(sanitizePath('/')).toEqual({ path: '/', masked: false });
  });
});

describe('sanitizeQuery (R2-01: exactly the 5 default utm keys)', () => {
  it('drops utm_id, utm_source_platform, gclid unless the site registered them', () => {
    const q = { utm_source: 's', utm_id: 'i', utm_source_platform: 'p', gclid: 'g' };
    expect(sanitizeQuery(q, []).q).toEqual({ utm_source: 's' });
    expect(sanitizeQuery(q, ['utm_id']).q).toEqual({ utm_source: 's', utm_id: 'i' });
  });
  it('never decodes again: a value still carrying %HH is nested encoding → dropped and counted', () => {
    expect(sanitizeQuery({ utm_source: 'a%2540b' }, [])).toEqual({ q: {}, masked: true });
  });
  it('drops values matching value_drop_rules (email, long digits, phone, long token, jwt)', () => {
    for (const v of ['a@b.example', '1234567890', '+1 604 555 0100', 'x'.repeat(32), 'eyJa.eyJb.c']) {
      expect(sanitizeQuery({ utm_term: v }, [])).toEqual({ q: {}, masked: true });
    }
  });
  it('ignores non-allowed keys without counting them as masked', () => {
    expect(sanitizeQuery({ lang: 'ko' }, [])).toEqual({ q: {}, masked: false });
  });
});

describe('sanitizeRef', () => {
  it('keeps an external host, nulls the site itself (internal navigation)', () => {
    expect(sanitizeRef('search.example', ['https://site-one.example'])).toBe('search.example');
    expect(sanitizeRef('site-one.example', ['https://site-one.example:8443'])).toBeNull();
    expect(sanitizeRef(null, ['https://site-one.example'])).toBeNull();
  });
});

// OWNKEY-API01: allow-listed query keys named like Object.prototype members are kept as own properties.
describe('sanitizeQuery with prototype-named keys (OWNKEY-API01)', () => {
  it('keeps site-allowed __proto__ / constructor as own data properties', () => {
    const { q } = sanitizeQuery(JSON.parse('{"__proto__":"spring","constructor":"b","utm_source":"s"}'), ['__proto__', 'constructor']);
    expect(Object.hasOwn(q, '__proto__')).toBe(true);
    expect(Object.getOwnPropertyDescriptor(q, '__proto__')?.value).toBe('spring');
    expect(Object.getPrototypeOf(q)).toBe(Object.prototype);
    expect(JSON.stringify(q)).toBe('{"__proto__":"spring","constructor":"b","utm_source":"s"}');
  });
  it('drops them when the site did not allow them', () => {
    expect(JSON.stringify(sanitizeQuery(JSON.parse('{"__proto__":"x","constructor":"y","utm_source":"s"}'), []).q)).toBe('{"utm_source":"s"}');
  });
});
