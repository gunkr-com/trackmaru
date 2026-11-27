// privacy.sanitize implemented by the SDK. Runs every sdk_* case of contracts/cases/sanitize.json against the
// product functions (never contracts/tests/sanitize-ref.ts), plus R2-01 (exactly 5 default utm keys).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONSTANTS } from '@trackmaru/contracts/constants';
import table from '@trackmaru/contracts/cases/sanitize.json' with { type: 'json' };
import { isSlug, parseQueryAllow, sanitizeAttrs, sanitizeDpath, sanitizeLocation, sanitizePath, sanitizeUrl } from './sanitize.ts';

type Case = {
  id: string;
  kind: string;
  config?: { query_allow?: string; hash_routing?: boolean };
  input: { url?: string; attr?: string; attrs?: Record<string, unknown>; href?: string };
  expect: { path?: string; q?: Record<string, string>; query_allow?: string[]; attrs?: Record<string, unknown>; dpath?: string };
};
const cases = (table as { cases: Case[] }).cases;
const sdk = cases.filter((c) => c.kind.startsWith('sdk_'));
const byKind = (k: string) => sdk.filter((c) => c.kind === k);

describe('contract case table', () => {
  it('has the expected sdk_* counts (26 url, 3 attrs, 3 dpath, 1 query_allow; 43 cases total)', () => {
    expect(cases).toHaveLength(43);
    expect(byKind('sdk_url')).toHaveLength(26);
    expect(byKind('sdk_attrs')).toHaveLength(3);
    expect(byKind('sdk_dpath')).toHaveLength(3);
    expect(byKind('sdk_query_allow')).toHaveLength(1);
    expect(sdk).toHaveLength(33);
  });
});

describe('sdk_url', () => {
  for (const c of byKind('sdk_url')) {
    it(`${c.id}`, () => {
      const queryAllow = parseQueryAllow(c.config?.query_allow ?? '');
      const got = sanitizeUrl(c.input.url!, { hashRouting: c.config?.hash_routing === true, queryAllow });
      expect(got.path).toBe(c.expect.path);
      expect(got.q).toEqual(c.expect.q); // key order not asserted (Q7): toEqual ignores order
    });
  }
});

describe('sdk_query_allow', () => {
  for (const c of byKind('sdk_query_allow')) {
    it(`${c.id}`, () => expect(parseQueryAllow(c.input.attr!)).toEqual(c.expect.query_allow));
  }
  it('Q1: trim → format/forbidden check → dedupe → first 20', () => {
    const keys = Array.from({ length: 25 }, (_, i) => `k${i}`);
    const attr = [' k0 ', 'Name', 'k0', ...keys.slice(1)].join(',');
    expect(parseQueryAllow(attr)).toEqual(keys.slice(0, 20));
  });
  it('accepts an ESM array; non-string entries are ignored', () => {
    expect(parseQueryAllow(['lang', 3, null, ' page ', 'session_id'])).toEqual(['lang', 'page']);
  });
  it('anything else gives an empty list', () => {
    expect(parseQueryAllow(undefined)).toEqual([]);
    expect(parseQueryAllow(42)).toEqual([]);
    expect(parseQueryAllow({})).toEqual([]);
  });
});

describe('R2-01: default query keys are exactly the 5 contract utm keys', () => {
  const none: string[] = [];
  it('T-R2-01a: utm_id and other utm_* are not collected by default', () => {
    expect(CONSTANTS.event.query_allow_default).toHaveLength(5);
    expect(sanitizeUrl('https://a.example/p?utm_id=x&utm_source=y', { hashRouting: false, queryAllow: none }).q).toEqual({ utm_source: 'y' });
    expect(sanitizeUrl('https://a.example/p?utm_id=x&utm_xyz=y&utm_source=s', { hashRouting: false, queryAllow: none }).q).toEqual({ utm_source: 's' });
  });
  it('T-R2-01b: utm_id only when explicitly allowed', () => {
    const queryAllow = parseQueryAllow('utm_id');
    expect(sanitizeUrl('https://a.example/p?utm_id=x&utm_source=y', { hashRouting: false, queryAllow }).q).toEqual({ utm_source: 'y', utm_id: 'x' });
  });
  it('T-R2-01c: forbidden keys cannot be allowed', () => {
    expect(parseQueryAllow('utm_id,session_id,user_email,Name')).toEqual(['utm_id']);
  });
  it('T-R2-01d: 20 random utm_ keys are all dropped; no prefix matching in the implementation', () => {
    const extra = Array.from({ length: 20 }, (_, i) => `utm_x${i}${String.fromCharCode(97 + i)}=v`).join('&');
    expect(sanitizeUrl(`https://a.example/p?${extra}`, { hashRouting: false, queryAllow: none }).q).toEqual({});
    const src = readFileSync(resolve(process.cwd(), 'src/sanitize.ts'), 'utf8') // vitest runs from packages/sdk;
    expect(src).not.toMatch(/utm_/);
  });
  it('Q5/Q6: re-listing a default utm key changes nothing; extra keys follow the same value rules and 8-key cap', () => {
    const queryAllow = parseQueryAllow('utm_source,utm_source,lang');
    expect(queryAllow).toEqual(['utm_source', 'lang']);
    expect(sanitizeUrl('https://a.example/p?lang=a%40b.example&utm_source=x', { hashRouting: false, queryAllow }).q).toEqual({ utm_source: 'x' });
  });
});

describe('sdk_dpath', () => {
  for (const c of byKind('sdk_dpath')) {
    it(`${c.id}`, () => expect(sanitizeDpath(c.input.href!)).toBe(c.expect.dpath));
  }
  it('unparseable href → null', () => expect(sanitizeDpath('http://[bad')).toBeNull());
});

describe('sdk_attrs', () => {
  for (const c of byKind('sdk_attrs')) {
    it(`${c.id}`, () => expect(sanitizeAttrs(c.input.attrs)).toEqual(c.expect.attrs));
  }
  it('drops non-finite numbers, objects, arrays, null, functions; non-object input → {}', () => {
    expect(sanitizeAttrs({ a: Number.NaN, b: Infinity, c: {}, d: [], e: null, f: () => 1, g: 1.5 })).toEqual({ g: 1.5 });
    expect(sanitizeAttrs(null)).toEqual({});
    expect(sanitizeAttrs('x')).toEqual({});
    expect(sanitizeAttrs([1, 2])).toEqual({});
  });
});

describe('isSlug', () => {
  it('pattern + no run of 9 digits', () => {
    expect(isSlug('signup_form')).toBe(true);
    expect(isSlug('a12345678')).toBe(true);
    expect(isSlug('123456789')).toBe(false);
    expect(isSlug('Call me')).toBe(false);
    expect(isSlug('a@b')).toBe(false);
    expect(isSlug('x'.repeat(65))).toBe(false);
    expect(isSlug(3)).toBe(false);
  });
});

describe('sanitizePath guards', () => {
  it('keeps SitePath valid: segment with whitespace/#/? after hash routing → [token]; length ≤ 512', () => {
    expect(sanitizePath('/a/b#c')).toBe('/a/[token]');
    const long = sanitizePath('/' + 'abcdefgh/'.repeat(80));
    expect(long.length).toBeLessThanOrEqual(CONSTANTS.event.max_path_length);
    expect(long.startsWith('/abcdefgh/')).toBe(true);
  });
  it('empty or root path', () => {
    expect(sanitizePath('/')).toBe('/');
    expect(sanitizePath('')).toBe('/');
  });
  it('hash routing on pathname "/" + "#/" gives "/"', () => {
    expect(sanitizeUrl('https://a.example/#/', { hashRouting: true, queryAllow: [] }).path).toBe('/');
  });
});

describe('OWNKEY-SDK01: contract-valid keys named like Object.prototype members are kept as own keys', () => {
  it('track attrs: __proto__ and constructor survive (JSON.parse input), and reach the JSON body', () => {
    const out = sanitizeAttrs(JSON.parse('{"__proto__":"slug","constructor":7,"plan":"pro"}'));
    expect(Object.keys(out)).toEqual(['__proto__', 'constructor', 'plan']);
    expect(JSON.parse(JSON.stringify(out))).toEqual(JSON.parse('{"__proto__":"slug","constructor":7,"plan":"pro"}'));
    expect(Object.prototype.hasOwnProperty.call(out, '__proto__')).toBe(true);
  });

  it('keys outside the contract pattern stay dropped (toString has an upper-case letter)', () => {
    expect(sanitizeAttrs(JSON.parse('{"toString":"x","valueOf":"y","ok":"z"}'))).toEqual({ ok: 'z' });
  });

  it('the 10-key cap and forbidden keys still apply with these names', () => {
    const o: Record<string, unknown> = JSON.parse('{"__proto__":"a","constructor":"b"}');
    for (let i = 0; i < 12; i++) o[`k${i}`] = i;
    o.email = 'x';
    const out = sanitizeAttrs(o);
    expect(Object.keys(out)).toHaveLength(CONSTANTS.event.custom_max_attrs);
    expect(Object.keys(out).slice(0, 2)).toEqual(['__proto__', 'constructor']);
    expect(out).not.toHaveProperty('email');
  });

  it('query: an allow-listed __proto__ key is kept as an own key and is not mistaken for a duplicate', () => {
    const allow = parseQueryAllow('__proto__,constructor');
    expect(allow).toEqual(['__proto__', 'constructor']);
    const r = sanitizeLocation('/p', '?__proto__=x&constructor=y&utm_source=z', '', { queryAllow: allow, hashRouting: false });
    expect(Object.keys(r.q)).toEqual(['__proto__', 'constructor', 'utm_source']);
    expect(JSON.parse(JSON.stringify(r.q))).toEqual(JSON.parse('{"__proto__":"x","constructor":"y","utm_source":"z"}'));
  });
});
