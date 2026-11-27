// Same-origin test bridge (real-API e2e): serves the built dashboard and forwards /api/* and health checks to the
// API process byte-for-byte, so Origin, cookies and CSRF are exercised exactly as in production (no CORS, no
// relaxed checks). Runs in Node (vitest environment node).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBridge } from './bridge.ts';

type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; body: string };

let api: http.Server;
let bridge: http.Server;
let base: string;
let apiPort: number;
const seen: Seen[] = [];

const listen = (s: http.Server) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
const close = (s: http.Server) => new Promise<void>((r) => s.close(() => r()));

function raw(path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  // http.request (not fetch) so the request path bytes are sent exactly as given.
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const u = new URL(base);
    const req = http.request({ host: u.hostname, port: u.port, path, method: init.method ?? 'GET', headers: init.headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}

beforeAll(async () => {
  api = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c: string) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      res.statusCode = req.url === '/api/v1/missing' ? 404 : 201;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Set-Cookie', ['tm_session=abc; Path=/; HttpOnly; SameSite=Strict', 'tm_other=1; Path=/']);
      res.end(JSON.stringify({ ok: true }));
    });
  });
  apiPort = await listen(api);

  const dist = mkdtempSync(join(tmpdir(), 'tm-bridge-dist-'));
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>tm</title>');
  writeFileSync(join(dist, 'assets', 'app.js'), 'console.log(1)');
  writeFileSync(join(dist, '..', 'outside-secret.txt'), 'secret');

  bridge = createBridge({ distDir: dist, apiOrigin: `http://127.0.0.1:${apiPort}` });
  base = `http://localhost:${await listen(bridge)}`;
});

afterAll(async () => {
  await close(bridge);
  await close(api);
});

describe('bridge: static dashboard', () => {
  it('serves assets with their type and falls back to index.html for app routes', async () => {
    const js = await raw('/assets/app.js');
    expect(js.status).toBe(200);
    expect(js.headers['content-type']).toMatch(/^text\/javascript/);
    const route = await raw('/sites/00000000-0000-4000-8000-000000000100/overview');
    expect(route.status).toBe(200);
    expect(route.headers['content-type']).toMatch(/^text\/html/);
    expect(route.body).toContain('<title>tm</title>');
  });

  it('never serves files outside the dist directory', async () => {
    for (const p of ['/../outside-secret.txt', '/%2e%2e/outside-secret.txt', '/assets/../../outside-secret.txt']) {
      const r = await raw(p);
      expect(r.body).not.toContain('secret');
    }
  });
});

describe('bridge: API forwarding (same origin, nothing relaxed)', () => {
  it('forwards method, raw path, body and Origin/Cookie/CSRF/Content-Type; keeps Host; adds no X-Forwarded-*', async () => {
    seen.length = 0;
    const r = await raw('/api/v1/sites?x=1', {
      method: 'POST',
      headers: {
        Origin: base,
        Cookie: 'tm_session=old',
        'X-CSRF-Token': 'tok',
        'Content-Type': 'application/json',
      },
      body: '{"name":"a"}',
    });
    expect(r.status).toBe(201);
    const s = seen[0]!;
    expect(s.method).toBe('POST');
    expect(s.url).toBe('/api/v1/sites?x=1');
    expect(s.body).toBe('{"name":"a"}');
    expect(s.headers.origin).toBe(base);
    expect(s.headers.cookie).toBe('tm_session=old');
    expect(s.headers['x-csrf-token']).toBe('tok');
    expect(s.headers['content-type']).toBe('application/json');
    expect(s.headers.host).toBe(new URL(base).host);
    expect(Object.keys(s.headers).filter((h) => h.startsWith('x-forwarded'))).toEqual([]);
  });

  it('returns the API status, body and every Set-Cookie unchanged', async () => {
    const r = await raw('/api/v1/missing');
    expect(r.status).toBe(404);
    expect(JSON.parse(r.body)).toEqual({ ok: true });
    expect(r.headers['set-cookie']).toEqual(['tm_session=abc; Path=/; HttpOnly; SameSite=Strict', 'tm_other=1; Path=/']);
  });

  it('does not normalise the raw path (the API path guard must see the original bytes)', async () => {
    seen.length = 0;
    await raw('/api/v1/sites/%2e%2e/x');
    await raw('/API/v1/sites');
    expect(seen.map((s) => s.url)).toEqual(['/api/v1/sites/%2e%2e/x', '/API/v1/sites']);
  });

  it('forwards health checks and collect', async () => {
    seen.length = 0;
    await raw('/healthz');
    await raw('/readyz');
    await raw('/api/v1/collect', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['GET /healthz', 'GET /readyz', 'POST /api/v1/collect']);
  });

  it('keeps Content-Length and never switches to chunked: body-less POST (logout) and sized POST', async () => {
    seen.length = 0;
    const u = new URL(base);
    const send = (head: string) =>
      new Promise<void>((resolve, reject) => {
        const sock = net.connect(Number(u.port), '127.0.0.1', () => sock.end(head));
        sock.on('data', () => undefined);
        sock.on('close', () => resolve());
        sock.on('error', reject);
      });
    await send(`POST /api/v1/auth/logout HTTP/1.1\r\nHost: ${u.host}\r\nX-CSRF-Token: t\r\nConnection: close\r\n\r\n`);
    await send(`POST /api/v1/sites HTTP/1.1\r\nHost: ${u.host}\r\nContent-Type: application/json\r\nContent-Length: 12\r\nConnection: close\r\n\r\n{"name":"a"}`);
    expect(seen).toHaveLength(2);
    expect(seen[0]!.headers['transfer-encoding']).toBeUndefined();
    expect(seen[0]!.body).toBe('');
    expect(seen[1]!.headers['transfer-encoding']).toBeUndefined();
    expect(seen[1]!.headers['content-length']).toBe('12');
    expect(seen[1]!.body).toBe('{"name":"a"}');
  });

  it('API down → 502 JSON, never the dashboard HTML', async () => {
    const dead = createBridge({ distDir: tmpdir(), apiOrigin: 'http://127.0.0.1:1' });
    const port = await listen(dead);
    const r = await new Promise<{ status: number; body: string }>((resolve) => {
      http.get({ host: '127.0.0.1', port, path: '/api/v1/auth/state' }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
    });
    await close(dead);
    expect(r.status).toBe(502);
    expect(r.body).not.toContain('<!doctype');
  });
});
