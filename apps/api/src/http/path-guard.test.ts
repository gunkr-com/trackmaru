// Raw request-path canonical check (V-11asset, ADR-013). Applied before routing, on the raw request line.
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../types.ts';
import { checkRawPath, isCanonicalRawPath, rawPathGuard } from './path-guard.ts';

describe('isCanonicalRawPath', () => {
  it('accepts normal paths and ignores the query string', () => {
    for (const p of ['/', '/healthz', '/api/v1/sites/00000000-0000-4000-8000-000000000001/overview?from=2026-11-20&to=2026-11-20']) {
      expect(isCanonicalRawPath(p)).toBe(true);
    }
  });
  it('rejects traversal, encoded separators, control characters and empty segments', () => {
    for (const p of [
      '/../x', '/a/./b', '/a/..', '/%2e%2e/x', '/a%2fb', '/a%5cb', '/a\\b', '//x', '/a//b', '/x%00', '/x%0a', '/x%0D',
      '/x%09', '/x%e2%80%a8', '/%c0%ae', 'x', '',
    ]) {
      expect(isCanonicalRawPath(p), p).toBe(false);
    }
  });
});

// backend-test-plan §0b / ADR-013: the only exemption is the encoded {path} key of
// /api/v1/sites/{id}/pages/{key}/(sections|transitions). The key is decoded exactly once and must be a SitePath.
const S = '/api/v1/sites/00000000-0000-4000-8000-000000000001';

describe('checkRawPath (opaque page key, §0b)', () => {
  it('I-QPATH-01..03: encoded keys decode once to the SitePath', () => {
    const cases: [string, string][] = [
      [`${S}/pages/%2Fprojects/sections`, '/projects'],
      [`${S}/pages/%2F/sections`, '/'],
      [`${S}/pages/%2F/transitions?from=2026-11-20&to=2026-11-20`, '/'],
      [`${S}/pages/%2fprojects/sections`, '/projects'],
      [`${S}/pages/%2Fu%2F%5Bnum%5D/sections`, '/u/[num]'],
      [`${S}/pages/%2Fa%2Bb/transitions`, '/a+b'],
    ];
    for (const [raw, path] of cases) expect(checkRawPath(raw), raw).toEqual({ ok: true, pagePath: path });
  });
  it('non-page routes are unchanged: canonical → ok without pagePath, otherwise rejected', () => {
    expect(checkRawPath(`${S}/overview?from=2026-11-20`)).toEqual({ ok: true });
    expect(checkRawPath('/a%2fb')).toEqual({ ok: false });
  });
  it('I-QPATH-04: a key that decodes to dot segments is rejected', () => {
    expect(checkRawPath(`${S}/pages/%2F..%2F..%2Fapi%2Fv1%2Fsites/sections`)).toEqual({ ok: false });
    expect(checkRawPath(`${S}/pages/%2Fa%2F.%2Fb/sections`)).toEqual({ ok: false });
    expect(checkRawPath(`${S}/pages/%2Fa%2F..%2Fb/sections`)).toEqual({ ok: false });
  });
  it('I-QPATH-05: no double decoding (%252F → "%2F…" is not a SitePath)', () => {
    expect(checkRawPath(`${S}/pages/%252Fprojects/sections`)).toEqual({ ok: false });
  });
  it('I-QPATH-06: NUL, newline, backslash, U+2028, whitespace, bad escapes and over-long keys are rejected', () => {
    for (const k of ['%2Fa%00', '%2Fa%0A', '%2Fa%5Cb', '%2Fa%E2%80%A8', '%2Fa%20b', '%2Fa%3Fq', '%2Fa%23f', '%2F%E0%A4%A', '%2F%C0%AE', `%2F${'a'.repeat(512)}`]) {
      expect(checkRawPath(`${S}/pages/${k}/sections`), k).toEqual({ ok: false });
    }
    expect(checkRawPath(`${S}/pages/%2F${'a'.repeat(511)}/sections`).ok).toBe(true);
  });
  it('I-QPATH-07: unencoded keys are not accepted', () => {
    expect(checkRawPath(`${S}/pages//projects/sections`)).toEqual({ ok: false });
    expect(checkRawPath(`${S}/pages/projects/sections`)).toEqual({ ok: false });
  });
  it('I-QPATH-08: encoding outside the key is still rejected', () => {
    for (const raw of [
      '/api%2Fv1%2Fsites/00000000-0000-4000-8000-000000000001/pages/%2Fp/sections',
      `${S}%2F..%2F00000000-0000-4000-8000-000000000002/pages/%2Fp/sections`,
      `${S}/pages/%2Fp/sections%2F..`,
      `${S}/pages/%2Fp/sections/`,
      `${S}/pages/%2Fp/other`,
      `/api/v1/sites/../pages/%2Fp/sections`,
    ]) {
      expect(checkRawPath(raw), raw).toEqual({ ok: false });
    }
  });
  it('S-STATIC-04a: static and other paths keep the full guard', () => {
    for (const raw of ['/%2e%2e/secret', '/assets/..%2f..', '/%2Fapi/v1/sites']) expect(checkRawPath(raw), raw).toEqual({ ok: false });
  });
});

describe('rawPathGuard middleware (I-QPATH-11)', () => {
  it('passes the decoded key as c.var.pagePath; Hono keeps %2F in c.req.path and the route still matches one segment', async () => {
    const app = new Hono<Env>();
    app.use('*', rawPathGuard);
    app.get('/api/v1/sites/:id/pages/:key/sections', (c) => c.json({ pagePath: c.var.pagePath, path: c.req.path, id: c.req.param('id') }));
    app.get('/healthz', (c) => c.json({ pagePath: c.var.pagePath ?? null }));
    const raw = `${S}/pages/%2Fu%2F%5Bnum%5D/sections`;
    const r = await app.request(`http://h${raw}`, {}, { incoming: { url: raw } });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { pagePath: string; path: string; id: string };
    expect(body.pagePath).toBe('/u/[num]');
    expect(body.path).toContain('%2F');
    expect(body.id).toBe('00000000-0000-4000-8000-000000000001');
    expect(await (await app.request('http://h/healthz', {}, { incoming: { url: '/healthz' } })).json()).toEqual({ pagePath: null });
    const bad = await app.request(`http://h${S}/pages/%252Fp/sections`, {}, { incoming: { url: `${S}/pages/%252Fp/sections` } });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'bad_request' });
  });
});
