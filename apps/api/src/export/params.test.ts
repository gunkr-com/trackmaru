// Unit: ExportRequest query parsing (export.schema.json ExportRequest + interpretation r1 E2).
import { describe, expect, it } from 'vitest';
import { checkRawPath } from '../http/path-guard.ts';
import { parseExportRequest } from './params.ts';

const parse = (qs: string) => parseExportRequest(qs); // the raw query string, as the route receives it

describe('parseExportRequest', () => {
  it('events: from + to required; params passed on, query defaults applied', () => {
    expect(parse('kind=events&from=2026-11-20&to=2026-11-21')).toEqual({ ok: true, value: { kind: 'events', from: '2026-11-20', to: '2026-11-21' } });
    expect(parse('kind=events&from=2026-11-20')).toMatchObject({ ok: false, fields: ['/to'] });
    expect(parse('kind=events')).toMatchObject({ ok: false });
  });
  it('events / config refuse endpoint; config refuses from / to', () => {
    expect(parse('kind=events&endpoint=pages&from=2026-11-20&to=2026-11-20')).toMatchObject({ ok: false, fields: ['/endpoint'] });
    expect(parse('kind=config')).toEqual({ ok: true, value: { kind: 'config' } });
    expect(parse('kind=config&endpoint=pages')).toMatchObject({ ok: false, fields: ['/endpoint'] });
    expect(parse('kind=config&from=2026-11-20&to=2026-11-20')).toMatchObject({ ok: false, fields: ['/from', '/to'] });
  });
  it('query_csv: endpoint + from + to required', () => {
    expect(parse('kind=query_csv&endpoint=overview&from=2026-11-20&to=2026-11-20')).toEqual({
      ok: true, value: { kind: 'query_csv', endpoint: 'overview', from: '2026-11-20', to: '2026-11-20' },
    });
    expect(parse('kind=query_csv&from=2026-11-20&to=2026-11-20')).toMatchObject({ ok: false, fields: ['/endpoint'] });
    expect(parse('kind=query_csv&endpoint=overview')).toMatchObject({ ok: false });
  });
  it('r1d: sections / transitions require path (SitePath) and pass it on', () => {
    for (const ep of ['sections', 'transitions']) {
      expect(parse(`kind=query_csv&endpoint=${ep}&from=2026-11-20&to=2026-11-20`)).toMatchObject({ ok: false, fields: ['/path'] });
      expect(parse(`kind=query_csv&endpoint=${ep}&from=2026-11-20&to=2026-11-20&path=%2Fprojects`)).toEqual({
        ok: true, value: { kind: 'query_csv', endpoint: ep, from: '2026-11-20', to: '2026-11-20', path: '/projects' },
      });
      expect(parse(`kind=query_csv&endpoint=${ep}&from=2026-11-20&to=2026-11-20&path=projects`)).toMatchObject({ ok: false, fields: ['/path'] });
      expect(parse(`kind=query_csv&endpoint=${ep}&from=2026-11-20&to=2026-11-20&path=%2Fa%20b`)).toMatchObject({ ok: false, fields: ['/path'] });
    }
  });
  it('r1d: path is forbidden in every other combination (other endpoints, events, config — even with endpoint)', () => {
    for (const qs of [
      'kind=query_csv&endpoint=pages&from=2026-11-20&to=2026-11-20&path=%2F',
      'kind=events&from=2026-11-20&to=2026-11-20&path=%2F',
      'kind=events&endpoint=sections&from=2026-11-20&to=2026-11-20&path=%2F',
      'kind=config&path=%2F',
    ]) expect(parse(qs), qs).toMatchObject({ ok: false, fields: ['/path'] });
  });
  it('schema: unknown kind / endpoint / key, repeated key, bad date → 400 fields', () => {
    expect(parse('kind=dump')).toMatchObject({ ok: false, fields: ['/kind'] });
    expect(parse('kind=query_csv&endpoint=annotations&from=2026-11-20&to=2026-11-20')).toMatchObject({ ok: false, fields: ['/endpoint'] });
    expect(parse('kind=config&site=x')).toMatchObject({ ok: false, fields: ['/'] });
    expect(parse('kind=config&kind=events')).toMatchObject({ ok: false, fields: ['/kind'] });
    expect(parse('kind=events&from=2026-02-30&to=2026-03-01')).toMatchObject({ ok: false, fields: ['/from'] });
    expect(parse('')).toMatchObject({ ok: false });
  });
  it('AGY L4-A: __proto__ is an unknown key like any other → 400 (null-prototype object; no silent drop, no pollution)', () => {
    expect(parse('kind=config&__proto__=x')).toMatchObject({ ok: false, fields: ['/'] });
    expect(parse('kind=events&from=2026-11-20&to=2026-11-20&__proto__=x')).toMatchObject({ ok: false, fields: ['/'] });
    expect(parse('kind=config&constructor=x')).toMatchObject({ ok: false, fields: ['/'] });
    expect(parse('kind=config&__proto__=a&__proto__=b')).toMatchObject({ ok: false, fields: ['/__proto__'] }); // repeated key rule
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  // AGY L4-B: `path` means what the query API accepts as the pages/{key} SitePath (src/http/path-guard.ts, the same
  // checkRawPath the raw guard runs): decoded once, SitePath, and no dot segment, '//', backslash or control
  // character; a malformed %-encoding is refused as the pages key is. Only that meaning — no new contract rule.
  const Q = (raw: string) => `kind=query_csv&endpoint=sections&from=2026-11-20&to=2026-11-20&path=${raw}`;
  const pagesOk = (rawKey: string) => checkRawPath(`/api/v1/sites/00000000-0000-4000-8000-000000000100/pages/${rawKey}/sections`).ok;
  const DECODED = ['/', '/projects', '/a/', '/a%b', '/a+b', '/é', '/a..b', '/.well-known', '/a/...', '/a\u0085',
    '/a/../b', '/./a', '/..', '/a/.', '//a', '/a//b', '/a\\b', '/a\x00b', '/a\x1fb', '/a\x7fb', '/a\u2028b', '/a\u2029b', '/a b', 'a'];
  it('path accepted iff the pages API accepts the same SitePath (encodeURIComponent on both sides)', () => {
    for (const d of DECODED) {
      const enc = encodeURIComponent(d);
      expect({ d, ok: parse(Q(enc)).ok }).toEqual({ d, ok: pagesOk(enc) });
    }
    expect(DECODED.filter((d) => pagesOk(encodeURIComponent(d)))).toEqual(['/', '/projects', '/a/', '/a%b', '/a+b', '/é', '/a..b', '/.well-known', '/a/...', '/a\u0085']);
  });
  it('path refusals answer 400 /path (dot segment, //, backslash, control; U+2028 was already refused by SitePath \\s)', () => {
    for (const d of ['/a/../b', '/./a', '//a', '/a//b', '/a\\b', '/a\x00b', '/a\x7fb', '/a\u2028b']) {
      expect(parse(Q(encodeURIComponent(d))), JSON.stringify(d)).toMatchObject({ ok: false, fields: ['/path'] });
    }
  });
  it('malformed %-encoding of path is refused as for the pages key; a well-formed one is accepted on both', () => {
    for (const raw of ['%', '%2F%', '%2F%E0%A4%A', '%2F%FF', '%2F%C0%AF', '%2F%ED%A0%80']) {
      expect({ raw, ok: parse(Q(raw)).ok }).toEqual({ raw, ok: false });
      expect(pagesOk(raw), raw).toBe(false);
    }
    for (const raw of ['%2F', '%2Fprojects', '%2F%C3%A9', '%2Fa%25b']) {
      expect({ raw, ok: parse(Q(raw)).ok }).toEqual({ raw, ok: true });
      expect(pagesOk(raw), raw).toBe(true);
    }
  });

  it('range rules are the query API ones: from ≤ to, at most max_range_days (400)', () => {
    expect(parse('kind=events&from=2026-11-21&to=2026-11-20')).toMatchObject({ ok: false, fields: ['/to'] });
    expect(parse('kind=events&from=2025-10-11&to=2026-11-14')).toMatchObject({ ok: true }); // 400 days
    expect(parse('kind=events&from=2025-10-10&to=2026-11-14')).toMatchObject({ ok: false, fields: ['/to'] }); // 401 days
  });
});
