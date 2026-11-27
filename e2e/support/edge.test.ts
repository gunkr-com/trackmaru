// e2e-only edge in front of the real API (production layout: one origin serves /s/v1/tm.js and /api/*).
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { startEdge, type Edge } from './edge.ts';

let upstreamHits: { method: string; url: string; headers: IncomingMessage['headers']; body: string }[] = [];
const upstream = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    upstreamHits.push({ method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString() });
    res.setHeader('Set-Cookie', ['a=1; HttpOnly', 'b=2']);
    res.writeHead(req.url === '/api/v1/teapot' ? 418 : 200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'http://x.localhost:1' });
    res.end('{"ok":true}');
  });
});
let edge: Edge;
test.beforeAll(async () => {
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  edge = await startEdge(`http://127.0.0.1:${(upstream.address() as AddressInfo).port}`);
});
test.afterAll(async () => {
  await edge.close();
  await new Promise<void>((r) => upstream.close(() => r()));
});
test.beforeEach(() => {
  upstreamHits = [];
  edge.records = [];
});
const at = (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${edge.port}${p}`, init);

test('origin is http://localhost:<port>', () => expect(edge.origin).toMatch(/^http:\/\/localhost:\d+$/));

test('serves the built tm.js itself (not forwarded)', async () => {
  const r = await at('/s/v1/tm.js');
  expect(r.status).toBe(200);
  expect(r.headers.get('content-type')).toContain('javascript');
  expect(await r.text()).toContain('no-referrer');
  expect(upstreamHits).toEqual([]);
  expect(edge.records.map((x) => x.path)).toEqual(['/s/v1/tm.js']);
});

test('forwards /api, /healthz, /readyz with method, raw path, body, Origin, Cookie, CSRF; keeps status and every Set-Cookie', async () => {
  const r = await at('/api/v1/sites?x=%2F', { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json', origin: 'http://x.localhost:1', cookie: 'tm_session=s', 'x-csrf-token': 't' } });
  expect(r.status).toBe(200);
  expect(r.headers.getSetCookie()).toEqual(['a=1; HttpOnly', 'b=2']);
  expect(r.headers.get('access-control-allow-origin')).toBe('http://x.localhost:1');
  const [h] = upstreamHits;
  expect(h).toMatchObject({ method: 'POST', url: '/api/v1/sites?x=%2F', body: '{"a":1}' });
  expect(h!.headers).toMatchObject({ origin: 'http://x.localhost:1', cookie: 'tm_session=s', 'x-csrf-token': 't', 'content-type': 'application/json', 'content-length': '7' });
  expect(h!.headers['x-forwarded-for']).toBeUndefined();
  expect((await at('/api/v1/teapot')).status).toBe(418);
  expect((await at('/healthz')).status).toBe(200);
  expect((await at('/readyz')).status).toBe(200);
});

test('anything else is 404 at the edge', async () => {
  expect((await at('/other')).status).toBe(404);
  expect(upstreamHits).toEqual([]);
});

test('each forwarded record carries the upstream status and response body (diagnostics: which collect was rejected)', async () => {
  await at('/api/v1/teapot');
  await at('/api/v1/sites');
  await expect.poll(() => edge.records.map((x) => [x.path, x.status, x.response])).toEqual([
    ['/api/v1/teapot', 418, '{"ok":true}'],
    ['/api/v1/sites', 200, '{"ok":true}'],
  ]);
});
