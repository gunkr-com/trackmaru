// Test collector/site server (node:http, no deps). Runs without a browser.
import { expect, test } from '@playwright/test';
import { startServer, type TestServer } from './server.ts';

let site: TestServer;
let api: TestServer;
test.beforeAll(async () => {
  site = await startServer('site', 'syn-a.localhost');
  api = await startServer('api', 'api.localhost');
});
test.afterAll(async () => {
  await site.close();
  await api.close();
});
test.beforeEach(() => {
  site.reset();
  api.reset();
});

// Node's fetch resolves *.localhost to loopback like browsers do (V-07); fall back to 127.0.0.1 + Host header.
const get = (s: TestServer, path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${s.port}${path}`, init);

test('origin uses the *.localhost host name and a free port', () => {
  expect(site.origin).toMatch(/^http:\/\/syn-a\.localhost:\d+$/);
  expect(api.origin).toMatch(/^http:\/\/api\.localhost:\d+$/);
});

test('inline page embeds the built stub verbatim with the configured attributes and Referrer-Policy', async () => {
  site.page = { install: 'inline', attrs: { 'data-key': 'pk_AbCdEfGhIjKlMnOpQrStUvWx', 'data-api': api.origin }, referrerPolicy: 'unsafe-url' };
  const r = await get(site, '/any/path?x=1');
  const html = await r.text();
  expect(r.headers.get('referrer-policy')).toBe('unsafe-url');
  expect(html).toContain(`data-api="${api.origin}">${site.stubCode}</script>`);
  expect(site.records.map((x) => [x.method, x.path])).toEqual([['GET', '/any/path?x=1']]);
});

test('file install and ESM install pages', async () => {
  site.page = { install: 'file', attrs: { 'data-key': 'k' } };
  expect(await (await get(site, '/')).text()).toContain('<script src="/tm-stub.js" data-key="k"></script>');
  site.page = { install: 'esm', esmInit: { key: 'k' } };
  expect(await (await get(site, '/')).text()).toContain(`import { init } from '/esm/index.js'; window.tmEsm = init({"key":"k"});`);
});

test('serves the built SDK files', async () => {
  for (const [p, needle] of [['/s/v1/tm.js', 'no-referrer'], ['/tm-stub.js', 'trackmaru'], ['/esm/index.js', 'export']] as const) {
    const r = await get(api, p);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('javascript');
    expect(await r.text()).toContain(needle);
  }
});

test('collect: records body and headers, echoes Origin for CORS, uses queued statuses then 202', async () => {
  api.collectStatus = [503];
  const post = () => get(api, '/api/v1/collect', { method: 'POST', body: '{"events":[{}]}', headers: { 'content-type': 'text/plain;charset=UTF-8', origin: site.origin } });
  const a = await post();
  const b = await post();
  expect([a.status, b.status]).toEqual([503, 202]);
  expect(b.headers.get('access-control-allow-origin')).toBe(site.origin);
  expect(api.collects().map((c) => c.body)).toEqual(['{"events":[{}]}', '{"events":[{}]}']);
  expect(api.collects()[0]!.headers['content-type']).toBe('text/plain;charset=UTF-8');
});

test('OPTIONS and unknown paths are recorded', async () => {
  await get(api, '/api/v1/collect', { method: 'OPTIONS' });
  await get(api, '/away');
  expect(api.records.map((x) => x.method)).toEqual(['OPTIONS', 'GET']);
});

test('/link?to=<url> renders a single anchor (cross-origin navigation with a real document.referrer)', async () => {
  const to = 'http://syn-a.localhost:1/u/x?utm_source=a';
  const htmlText = await (await get(api, `/link?to=${encodeURIComponent(to)}`)).text();
  expect(htmlText).toContain(`<a id="go" href="${to}">go</a>`);
});

test('HTML pages are bfcache-eligible (no-cache, never no-store); SDK files and collect are no-store', async () => {
  site.page = { install: 'none' };
  expect((await get(site, '/a')).headers.get('cache-control')).toBe('no-cache');
  expect((await get(site, '/away')).headers.get('cache-control')).toBe('no-cache');
  expect((await get(site, '/s/v1/tm.js')).headers.get('cache-control')).toBe('no-store');
});

test('page.body replaces the default synthetic body content (section fixtures, M2-02)', async () => {
  site.page = { install: 'none', body: '<div data-tm-section="hero" style="height:300px"></div>' };
  const html = await (await get(site, '/')).text();
  expect(html).toContain('<body><div data-tm-section="hero" style="height:300px"></div></body>');
  expect(html).not.toContain('SENTINEL_TEXT');
  site.page = { install: 'none' };
  expect(await (await get(site, '/')).text()).toContain('SENTINEL_TEXT');
});
