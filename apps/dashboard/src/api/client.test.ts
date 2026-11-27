import { describe, expect, it, vi } from 'vitest';
import { ex, SITE_ID } from '../test-support/examples.ts';
import { ApiRequestError, createApiClient } from './client.ts';

type Call = { url: string; init: RequestInit };

function fakeFetch(responses: Array<{ status: number; body?: unknown }>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    const next = responses.shift() ?? { status: 500 };
    const text = next.body === undefined ? '' : JSON.stringify(next.body);
    return new Response(next.status === 204 ? null : text, {
      status: next.status,
      headers: text ? { 'Content-Type': 'application/json' } : {},
    });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

const headersOf = (c: Call) => new Headers(c.init.headers);

describe('pre-session POST (admin-api: setup / login / accept-invite)', () => {
  it('login sends JSON, no X-CSRF-Token, same-origin credentials, and adopts the new csrf token', async () => {
    const me = ex.me();
    const { fn, calls } = fakeFetch([{ status: 200, body: me }]);
    const api = createApiClient({ fetch: fn });
    api.setCsrf('stale-token-from-before');
    const out = await api.login({ login: 'owner.one', password: 'correct horse battery' });
    expect(out).toEqual(me);
    const c = calls[0]!;
    expect(c.url).toBe('/api/v1/auth/login');
    expect(c.init.method).toBe('POST');
    expect(c.init.credentials).toBe('same-origin');
    expect(headersOf(c).get('Content-Type')).toBe('application/json');
    expect(headersOf(c).has('X-CSRF-Token')).toBe(false);
    expect(JSON.parse(String(c.init.body))).toEqual({ login: 'owner.one', password: 'correct horse battery' });
    expect(api.getCsrf()).toBe(me.csrf_token); // session rotation: new token replaces the old one
  });

  it('setup posts to /auth/setup and maps 409 setup_closed to ApiRequestError', async () => {
    const { fn, calls } = fakeFetch([{ status: 409, body: { error: 'setup_closed' } }]);
    const api = createApiClient({ fetch: fn });
    const err = await api.setup({ setup_token: 's'.repeat(43), login: 'owner.one', password: 'correct horse battery' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect((err as ApiRequestError).status).toBe(409);
    expect((err as ApiRequestError).code).toBe('setup_closed');
    expect(calls[0]!.url).toBe('/api/v1/auth/setup');
    expect(headersOf(calls[0]!).has('X-CSRF-Token')).toBe(false);
  });

  it('a failed login does not keep a token', async () => {
    const { fn } = fakeFetch([{ status: 401, body: { error: 'invalid_credentials' } }]);
    const api = createApiClient({ fetch: fn });
    await expect(api.login({ login: 'x', password: 'y' })).rejects.toMatchObject({ status: 401, code: 'invalid_credentials' });
    expect(api.getCsrf()).toBeNull();
  });
});

describe('authenticated requests', () => {
  it('createSite sends X-CSRF-Token and JSON', async () => {
    const { fn, calls } = fakeFetch([{ status: 201, body: ex.siteCreated() }]);
    const api = createApiClient({ fetch: fn });
    api.setCsrf('tok');
    await api.createSite({ name: 'Synthetic A', timezone: 'America/Los_Angeles', origins: ['http://syn-a.localhost:5101'] });
    const h = headersOf(calls[0]!);
    expect(calls[0]!.url).toBe('/api/v1/sites');
    expect(h.get('X-CSRF-Token')).toBe('tok');
    expect(h.get('Content-Type')).toBe('application/json');
  });

  it('logout sends the token, no body, and clears the token', async () => {
    const { fn, calls } = fakeFetch([{ status: 204 }]);
    const api = createApiClient({ fetch: fn });
    api.setCsrf('tok');
    await api.logout();
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.body).toBeUndefined();
    expect(headersOf(calls[0]!).has('Content-Type')).toBe(false);
    expect(headersOf(calls[0]!).get('X-CSRF-Token')).toBe('tok');
    expect(api.getCsrf()).toBeNull();
  });

  it('me() adopts csrf_token for later requests', async () => {
    const { fn } = fakeFetch([{ status: 200, body: ex.me() }]);
    const api = createApiClient({ fetch: fn });
    await api.me();
    expect(api.getCsrf()).toBe(ex.me().csrf_token);
  });

  it('GETs send no CSRF token and no body', async () => {
    const { fn, calls } = fakeFetch([{ status: 200, body: ex.siteList() }]);
    const api = createApiClient({ fetch: fn });
    api.setCsrf('tok');
    await api.listSites();
    expect(calls[0]!.init.method).toBe('GET');
    expect(headersOf(calls[0]!).has('X-CSRF-Token')).toBe(false);
  });
});

describe('query + paths', () => {
  it('overview builds /api/v1/sites/{id}/overview?from&to', async () => {
    const { fn, calls } = fakeFetch([{ status: 200, body: ex.overviewM1() }]);
    const api = createApiClient({ fetch: fn });
    await api.overview(SITE_ID, { from: '2026-11-20', to: '2026-11-20' });
    expect(calls[0]!.url).toBe(`/api/v1/sites/${SITE_ID}/overview?from=2026-11-20&to=2026-11-20`);
  });

  it('install-status and site detail paths', async () => {
    const { fn, calls } = fakeFetch([{ status: 200, body: ex.installStatus() }, { status: 200, body: ex.siteDetail() }]);
    const api = createApiClient({ fetch: fn });
    await api.installStatus(SITE_ID);
    await api.getSite(SITE_ID);
    expect(calls.map((c) => c.url)).toEqual([`/api/v1/sites/${SITE_ID}/install-status`, `/api/v1/sites/${SITE_ID}`]);
  });
});

describe('errors', () => {
  it('network failure → status 0', async () => {
    const fn = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    await expect(createApiClient({ fetch: fn }).authState()).rejects.toMatchObject({ status: 0, code: null });
  });

  it('non-JSON error body still yields the HTTP status', async () => {
    const fn = vi.fn(async () => new Response('<html>bad gateway</html>', { status: 502 })) as unknown as typeof fetch;
    await expect(createApiClient({ fetch: fn }).authState()).rejects.toMatchObject({ status: 502, code: null });
  });

  it('503 unavailable keeps the code', async () => {
    const { fn } = fakeFetch([{ status: 503, body: { error: 'unavailable' } }]);
    await expect(createApiClient({ fetch: fn }).listSites()).rejects.toMatchObject({ status: 503, code: 'unavailable' });
  });
});

// M2 (contracts/query-api.md, admin-api.md; ADR-015 / query-decisions r2).
describe('M2 query endpoints', () => {
  const Q = { from: '2026-11-14', to: '2026-11-20' };
  const base = `/api/v1/sites/${SITE_ID}`;

  it.each([
    ['pages', (a: ReturnType<typeof createApiClient>) => a.pages(SITE_ID, Q), `${base}/pages?from=2026-11-14&to=2026-11-20`],
    ['sources', (a: ReturnType<typeof createApiClient>) => a.sources(SITE_ID, Q), `${base}/sources?from=2026-11-14&to=2026-11-20`],
    ['devices', (a: ReturnType<typeof createApiClient>) => a.devices(SITE_ID, Q), `${base}/devices?from=2026-11-14&to=2026-11-20`],
    ['goal-metrics', (a: ReturnType<typeof createApiClient>) => a.goalMetrics(SITE_ID, Q), `${base}/goal-metrics?from=2026-11-14&to=2026-11-20`],
    ['data-quality', (a: ReturnType<typeof createApiClient>) => a.dataQuality(SITE_ID, Q), `${base}/data-quality?from=2026-11-14&to=2026-11-20`],
    ['annotations', (a: ReturnType<typeof createApiClient>) => a.annotations(SITE_ID, Q), `${base}/annotations?from=2026-11-14&to=2026-11-20`],
  ])('%s → GET %s with the range', async (_n, call, url) => {
    const { fn, calls } = fakeFetch([{ status: 200, body: {} }]);
    await call(createApiClient({ fetch: fn }));
    expect(calls[0]!.url).toBe(url);
    expect(calls[0]!.init.method).toBe('GET');
  });

  it('sections / transitions put encodeURIComponent(path) in one segment', async () => {
    const { fn, calls } = fakeFetch([{ status: 200, body: {} }, { status: 200, body: {} }]);
    const api = createApiClient({ fetch: fn });
    await api.sections(SITE_ID, '/order/:id', Q);
    await api.transitions(SITE_ID, '/', Q);
    expect(calls[0]!.url).toBe(`${base}/pages/%2Forder%2F%3Aid/sections?from=2026-11-14&to=2026-11-20`);
    expect(calls[1]!.url).toBe(`${base}/pages/%2F/transitions?from=2026-11-14&to=2026-11-20`);
  });

  it('compare, interval, filters, limit, top are sent in a fixed order; source "" (direct) is kept explicitly', async () => {
    const { fn, calls } = fakeFetch([{ status: 200, body: {} }, { status: 200, body: {} }]);
    const api = createApiClient({ fetch: fn });
    await api.overview(SITE_ID, { ...Q, compare: true, interval: 'hour', path_group: 'blog', source: '', device: 'mobile' });
    await api.pages(SITE_ID, { ...Q, limit: 50, top: 5, source: 'search.example' });
    expect(calls[0]!.url).toBe(`${base}/overview?from=2026-11-14&to=2026-11-20&compare=previous&interval=hour&path_group=blog&source=&device=mobile`);
    expect(calls[1]!.url).toBe(`${base}/pages?from=2026-11-14&to=2026-11-20&source=search.example&limit=50&top=5`);
  });
});

describe('M2 admin endpoints (owner changes carry X-CSRF-Token; bodies JSON; DELETE has no body)', () => {
  const base = `/api/v1/sites/${SITE_ID}`;
  const G = '00000000-0000-4000-8000-000000000700';
  const U = '00000000-0000-4000-8000-000000000401';
  const A = '00000000-0000-4000-8000-000000000800';
  type Api = ReturnType<typeof createApiClient>;
  const rule = { type: 'pageview_path', match: 'exact', value: '/thanks' } as const;

  it.each([
    ['updateSite', (a: Api) => a.updateSite(SITE_ID, { name: 'N' }), 'PATCH', base, { name: 'N' }],
    ['putOrigins', (a: Api) => a.putOrigins(SITE_ID, { origins: ['https://a.example'] }), 'PUT', `${base}/origins`, { origins: ['https://a.example'] }],
    ['rotateKey', (a: Api) => a.rotateKey(SITE_ID, { revoke_key_id: null }), 'POST', `${base}/keys`, { revoke_key_id: null }],
    ['createGoal', (a: Api) => a.createGoal(SITE_ID, { name: 'g', kind: 'completion', rule }), 'POST', `${base}/goals`, { name: 'g', kind: 'completion', rule }],
    ['updateGoal', (a: Api) => a.updateGoal(SITE_ID, G, { name: 'h' }), 'PATCH', `${base}/goals/${G}`, { name: 'h' }],
    ['deleteGoal', (a: Api) => a.deleteGoal(SITE_ID, G), 'DELETE', `${base}/goals/${G}`, undefined],
    ['previewGoal', (a: Api) => a.previewGoal(SITE_ID, { rule }), 'POST', `${base}/goals/preview`, { rule }],
    ['putPathRules', (a: Api) => a.putPathRules(SITE_ID, { rules: [] }), 'PUT', `${base}/path-rules`, { rules: [] }],
    ['putInternalRanges', (a: Api) => a.putInternalRanges(SITE_ID, { cidrs: [] }), 'PUT', `${base}/internal-ranges`, { cidrs: [] }],
    ['createCustomPropKey', (a: Api) => a.createCustomPropKey(SITE_ID, { key: 'plan', type: 'slug' }), 'POST', `${base}/custom-prop-keys`, { key: 'plan', type: 'slug' }],
    ['deleteCustomPropKey', (a: Api) => a.deleteCustomPropKey(SITE_ID, 'plan_tier'), 'DELETE', `${base}/custom-prop-keys/plan_tier`, undefined],
    ['inviteMember', (a: Api) => a.inviteMember(SITE_ID, { login: 'v', role: 'viewer' }), 'POST', `${base}/members`, { login: 'v', role: 'viewer' }],
    ['updateMemberRole', (a: Api) => a.updateMemberRole(SITE_ID, U, { role: 'owner' }), 'PATCH', `${base}/members/${U}`, { role: 'owner' }],
    ['removeMember', (a: Api) => a.removeMember(SITE_ID, U), 'DELETE', `${base}/members/${U}`, undefined],
    ['createAnnotation', (a: Api) => a.createAnnotation(SITE_ID, { at: '2026-11-20T10:00:00Z', text: 'x' }), 'POST', `${base}/annotations`, { at: '2026-11-20T10:00:00Z', text: 'x' }],
    ['deleteAnnotation', (a: Api) => a.deleteAnnotation(SITE_ID, A), 'DELETE', `${base}/annotations/${A}`, undefined],
  ])('%s', async (_n, call, method, url, body) => {
    const { fn, calls } = fakeFetch([{ status: method === 'DELETE' ? 204 : 200, body: method === 'DELETE' ? undefined : {} }]);
    const api = createApiClient({ fetch: fn });
    api.setCsrf('tok');
    await call(api);
    const c = calls[0]!;
    expect([c.init.method, c.url]).toEqual([method, url]);
    expect(headersOf(c).get('X-CSRF-Token')).toBe('tok');
    if (body === undefined) {
      expect(c.init.body).toBeUndefined();
      expect(headersOf(c).has('Content-Type')).toBe(false);
    } else {
      expect(JSON.parse(String(c.init.body))).toEqual(body);
      expect(headersOf(c).get('Content-Type')).toBe('application/json');
    }
  });

  it.each([
    ['listGoals', (a: Api) => a.listGoals(SITE_ID), `${base}/goals`],
    ['getPathRules', (a: Api) => a.getPathRules(SITE_ID), `${base}/path-rules`],
    ['getInternalRanges', (a: Api) => a.getInternalRanges(SITE_ID), `${base}/internal-ranges`],
    ['listCustomPropKeys', (a: Api) => a.listCustomPropKeys(SITE_ID), `${base}/custom-prop-keys`],
    ['listMembers', (a: Api) => a.listMembers(SITE_ID), `${base}/members`],
    ['configHistory', (a: Api) => a.configHistory(SITE_ID), `${base}/config-history`],
  ])('%s → GET without CSRF', async (_n, call, url) => {
    const { fn, calls } = fakeFetch([{ status: 200, body: {} }]);
    const api = createApiClient({ fetch: fn });
    api.setCsrf('tok');
    await call(api);
    expect([calls[0]!.init.method, calls[0]!.url]).toEqual(['GET', url]);
    expect(headersOf(calls[0]!).has('X-CSRF-Token')).toBe(false);
  });
});

// M3 deletions (admin-api.md; architect ADR-007 addendum): only DELETE /sites/{id} carries a JSON body
// (SiteDeleteRequest), every other DELETE stays body-less (checked above). Both answer 202 DeletionAccepted.
describe('M3 deletions', () => {
  const base = `/api/v1/sites/${SITE_ID}`;
  const accepted = { ledger_seq: 7 };

  it('deleteSite sends DELETE with JSON {confirm_name}, X-CSRF-Token, and returns DeletionAccepted', async () => {
    const { fn, calls } = fakeFetch([{ status: 202, body: accepted }]);
    const api = createApiClient({ fetch: fn });
    api.setCsrf('tok');
    expect(await api.deleteSite(SITE_ID, { confirm_name: 'Synthetic A' })).toEqual(accepted);
    const c = calls[0]!;
    expect([c.init.method, c.url]).toEqual(['DELETE', base]);
    expect(headersOf(c).get('X-CSRF-Token')).toBe('tok');
    expect(headersOf(c).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(c.init.body))).toEqual({ confirm_name: 'Synthetic A' });
  });

  it('deleteSite keeps confirm_name exactly as given (no trim / case change)', async () => {
    const { fn, calls } = fakeFetch([{ status: 202, body: accepted }]);
    const api = createApiClient({ fetch: fn });
    api.setCsrf('tok');
    await api.deleteSite(SITE_ID, { confirm_name: ' synthetic a ' });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ confirm_name: ' synthetic a ' });
  });

  it('requestVisitorDeletion POSTs {anon_id} to /visitor-deletions only in the body (never in the URL)', async () => {
    const anon = '00000000-0000-4000-8000-000000000002';
    const { fn, calls } = fakeFetch([{ status: 202, body: accepted }]);
    const api = createApiClient({ fetch: fn });
    api.setCsrf('tok');
    expect(await api.requestVisitorDeletion(SITE_ID, { anon_id: anon })).toEqual(accepted);
    const c = calls[0]!;
    expect([c.init.method, c.url]).toEqual(['POST', `${base}/visitor-deletions`]);
    expect(c.url).not.toContain(anon);
    expect(headersOf(c).get('X-CSRF-Token')).toBe('tok');
    expect(JSON.parse(String(c.init.body))).toEqual({ anon_id: anon });
  });

  it.each([
    [400, 'validation_failed', ['/confirm_name']],
    [403, 'csrf', undefined],
    [503, 'unavailable', undefined],
  ])('deleteSite %i %s → ApiRequestError with code and fields', async (status, error, fields) => {
    const { fn } = fakeFetch([{ status, body: { error, ...(fields ? { fields } : {}) } }]);
    const api = createApiClient({ fetch: fn });
    const err = (await api.deleteSite(SITE_ID, { confirm_name: 'x' }).catch((e: unknown) => e)) as ApiRequestError;
    expect([err.status, err.code, err.fields]).toEqual([status, error, fields ?? []]);
  });
});

// M3-09 export (export.md; t1xs interpretation r1): owner GET, cookie only (no CSRF), file body returned as a Blob so
// errors (ApiError JSON) can be shown instead of a broken download. Content-Disposition names the file.
describe('M3 export', () => {
  const base = `/api/v1/sites/${SITE_ID}/export`;
  function fileFetch(status: number, body: string, headers: Record<string, string>) {
    const calls: Call[] = [];
    const fn = vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      return new Response(body, { status, headers });
    });
    return { fn: fn as unknown as typeof fetch, calls };
  }

  it('events: kind/from/to query, GET without CSRF, Blob + agreed safe file name + content type', async () => {
    const { fn, calls } = fileFetch(200, '{"format":"trackmaru-events"}\n', {
      'Content-Type': 'application/x-ndjson',
      'Content-Disposition': 'attachment; filename="server-chosen-name.jsonl"',
    });
    const api = createApiClient({ fetch: fn });
    api.setCsrf('tok');
    const out = await api.exportData(SITE_ID, { kind: 'events', from: '2026-11-01', to: '2026-11-07' });
    const c = calls[0]!;
    expect([c.init.method, c.url]).toEqual(['GET', `${base}?kind=events&from=2026-11-01&to=2026-11-07`]);
    expect(c.init.credentials).toBe('same-origin');
    expect(headersOf(c).has('X-CSRF-Token')).toBe(false);
    expect(out.filename).toBe('trackmaru-events-2026-11-01-2026-11-07.jsonl');
    expect(out.blob.type).toBe('application/x-ndjson');
    expect(await out.blob.text()).toBe('{"format":"trackmaru-events"}\n');
  });

  it('query_csv sends kind, endpoint, from, to in that order', async () => {
    const { fn, calls } = fileFetch(200, 'a,b\n', { 'Content-Type': 'text/csv; charset=utf-8' });
    const api = createApiClient({ fetch: fn });
    await api.exportData(SITE_ID, { kind: 'query_csv', endpoint: 'pages', from: '2026-11-01', to: '2026-11-07' });
    expect(calls[0]!.url).toBe(`${base}?kind=query_csv&endpoint=pages&from=2026-11-01&to=2026-11-07`);
  });

  it('query_csv sections/transitions add the r1d path parameter last (URL-encoded), and only there', async () => {
    const { fn, calls } = fileFetch(200, 'a\n', { 'Content-Type': 'text/csv; charset=utf-8' });
    const api = createApiClient({ fetch: fn });
    await api.exportData(SITE_ID, { kind: 'query_csv', endpoint: 'sections', from: '2026-11-01', to: '2026-11-07', path: '/order/:id' });
    await api.exportData(SITE_ID, { kind: 'query_csv', endpoint: 'transitions', from: '2026-11-01', to: '2026-11-07', path: '/a b?' });
    expect(calls[0]!.url).toBe(`${base}?kind=query_csv&endpoint=sections&from=2026-11-01&to=2026-11-07&path=%2Forder%2F%3Aid`);
    expect(new URL(calls[1]!.url, 'http://x').searchParams.get('path')).toBe('/a b?');
  });

  // t1tw: only a safe ASCII file name from enums + validated dates; never a server-chosen name, free text or page path.
  it.each([
    [{ kind: 'events', from: '2026-11-01', to: '2026-11-07' } as const, 'trackmaru-events-2026-11-01-2026-11-07.jsonl'],
    [{ kind: 'query_csv', endpoint: 'overview', from: '2026-11-01', to: '2026-11-07' } as const, 'trackmaru-query_csv-overview-2026-11-01-2026-11-07.csv'],
    [{ kind: 'query_csv', endpoint: 'sections', from: '2026-11-01', to: '2026-11-07', path: '/jane-doe/profile' } as const, 'trackmaru-query_csv-sections-2026-11-01-2026-11-07.csv'],
    [{ kind: 'query_csv', endpoint: 'transitions', from: '2026-11-01', to: '2026-11-07', path: '/order/:id' } as const, 'trackmaru-query_csv-transitions-2026-11-01-2026-11-07.csv'],
    [{ kind: 'config' } as const, 'trackmaru-config.json'],
  ])('file name is the agreed safe ASCII pattern whatever Content-Disposition says: %j', async (req, name) => {
    for (const cd of [undefined, 'attachment; filename="../../etc/passwd"', 'attachment; filename="trackmaru-sections-jane-doe-profile.csv"']) {
      const { fn, calls } = fileFetch(200, 'x', cd ? { 'Content-Disposition': cd } : {});
      const api = createApiClient({ fetch: fn });
      const { filename } = await api.exportData(SITE_ID, req);
      expect(filename).toBe(name);
      expect(filename).toMatch(/^[A-Za-z0-9._-]+$/);
      expect(filename).not.toMatch(/jane|doe|profile|order/);
      if (req.kind === 'config') expect(calls[0]!.url).toBe(`${base}?kind=config`);
    }
  });

  it.each([
    [401, 'unauthenticated'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [400, 'validation_failed'],
    [503, 'unavailable'],
  ])('%i %s → ApiRequestError (no file)', async (status, error) => {
    const { fn } = fileFetch(status, JSON.stringify({ error, fields: status === 400 ? ['/from'] : undefined }), { 'Content-Type': 'application/json' });
    const api = createApiClient({ fetch: fn });
    const err = (await api.exportData(SITE_ID, { kind: 'config' }).catch((e: unknown) => e)) as ApiRequestError;
    expect(err).toBeInstanceOf(ApiRequestError);
    expect([err.status, err.code]).toEqual([status, error]);
  });

  it('network failure → status 0', async () => {
    const fn = vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof fetch;
    const api = createApiClient({ fetch: fn });
    await expect(api.exportData(SITE_ID, { kind: 'config' })).rejects.toMatchObject({ status: 0 });
  });

  // t1xs: an events stream that fails after 200 drops the connection, possibly mid-line. A body read error is a
  // failure (status 0): no ExportFile, so the screen never saves a partial file.
  it('stream broken after 200 (body read error mid-line) → status 0, no partial file', async () => {
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(enc.encode('{"format":"trackmaru-events"}\n{"event_id":"0000'));
        c.error(new TypeError('network error'));
      },
    });
    const fn = vi.fn(async () => new Response(body, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } })) as unknown as typeof fetch;
    const api = createApiClient({ fetch: fn });
    await expect(api.exportData(SITE_ID, { kind: 'events', from: '2026-11-01', to: '2026-11-07' })).rejects.toMatchObject({ status: 0 });
  });
});
