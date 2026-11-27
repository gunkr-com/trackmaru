// M3-05 static serving (ADR-013, V-11asset list re-run on the product app, architect boundary (2)): absolute roots,
// SDK only under /s/v1/ from an allow-list (tm.js, stub.min.js), dashboard files from a start-time snapshot (exact
// path, so case variants never match), SPA fallback for extension-less GET/HEAD paths only, API and ops paths first,
// dotfile segments 404, cache and CSP headers. Every request is sent byte-exact with http.request.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeDeps } from '../../tests/support/fake-deps.ts';
import { createApp } from '../app.ts';

const ROOT = mkdtempSync(join(tmpdir(), 'tm-t1vn-static-'));
const S = { index: 'INDEX-MARK-7f3a', asset: 'ASSET-MARK-19bd', sdk: 'SDK-MARK-tm', stub: 'STUB-MARK', secret: 'SENTINEL-SECRET-91c2', pkg: 'SDK-PACKAGE-JSON' };
const dash = join(ROOT, 'static/dashboard');
const sdk = join(ROOT, 'static/sdk');
let server: http.Server;
let port = 0;

beforeAll(async () => {
  mkdirSync(join(dash, 'assets'), { recursive: true });
  mkdirSync(sdk, { recursive: true });
  mkdirSync(join(ROOT, 'secret'));
  writeFileSync(join(dash, 'index.html'), `<!doctype html><title>${S.index}</title>`);
  writeFileSync(join(dash, 'assets/index-Bc1.js'), `console.log("${S.asset}")`);
  writeFileSync(join(dash, 'assets/index-Ca2.css'), 'body{}');
  writeFileSync(join(sdk, 'tm.js'), `/*${S.sdk}*/`);
  writeFileSync(join(sdk, 'stub.min.js'), `/*${S.stub}*/`);
  writeFileSync(join(sdk, 'package.json'), `{"x":"${S.pkg}"}`);
  for (const f of ['secret/config.json', 'secret/LEDGER_SECRET', 'secret/ledger.jsonl', '.env', 'static/.env']) writeFileSync(join(ROOT, f), S.secret);
  const app = createApp(fakeDeps({ static: { dashboard: dash, sdk } }));
  server = await new Promise<http.Server>((r) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => r(s as http.Server)) as http.Server;
  });
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  if (ROOT.startsWith(join(tmpdir(), 'tm-t1vn-static-'))) rmSync(ROOT, { recursive: true });
});

const req = (method: string, path: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; type: string; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode!, type: String(res.headers['content-type'] ?? ''), headers: res.headers, body }));
    });
    r.on('error', reject);
    r.end();
  });
const isIndex = (r: { body: string }) => r.body.includes(S.index);
const leaks = (r: { body: string }) => [S.secret, S.pkg].filter((s) => r.body.includes(s));
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

describe('static: dashboard', () => {
  it('/ and deep links serve index.html with no-cache, CSP and nosniff', async () => {
    for (const p of ['/', '/sites/6f1c1f2e-8a7b-4c3d-9e8f-0a1b2c3d4e5f/overview', '/login', '/sites']) {
      const r = await req('GET', p);
      expect([p, r.status, isIndex(r)]).toEqual([p, 200, true]);
      expect(r.type).toBe('text/html; charset=utf-8');
      expect(r.headers['cache-control']).toBe('no-cache');
      expect(r.headers['content-security-policy']).toBe(CSP);
      expect(r.headers['x-content-type-options']).toBe('nosniff');
    }
  });
  it('/index.html itself is the same document; HEAD has headers and no body', async () => {
    expect(isIndex(await req('GET', '/index.html'))).toBe(true);
    const h = await req('HEAD', '/');
    expect([h.status, h.body, h.type]).toEqual([200, '', 'text/html; charset=utf-8']);
  });
  it('hashed assets: immutable for a year, right types', async () => {
    const js = await req('GET', '/assets/index-Bc1.js');
    expect([js.status, js.type, js.headers['cache-control']]).toEqual([200, 'text/javascript; charset=utf-8', 'public, max-age=31536000, immutable']);
    expect(js.body).toContain(S.asset);
    expect((await req('GET', '/assets/index-Ca2.css')).type).toBe('text/css; charset=utf-8');
  });
  it('a missing file with an extension is 404 (not index); case variants of real files do not match', async () => {
    for (const p of ['/assets/missing.js', '/favicon.ico', '/Index.html', '/INDEX.HTML', '/assets/INDEX-BC1.JS', '/Assets/index-Bc1.js']) {
      const r = await req('GET', p);
      expect([p, r.status, isIndex(r)]).toEqual([p, 404, false]);
    }
  });
  it('non-GET methods on static paths are 404 JSON, never index', async () => {
    for (const m of ['POST', 'PUT', 'DELETE']) {
      const r = await req(m, '/sites/x', { 'content-type': 'text/plain' });
      expect([m, r.status, isIndex(r)]).toEqual([m, 404, false]);
    }
  });
});

describe('static: SDK under /s/v1/ only, from the allow-list', () => {
  it('tm.js and stub.min.js are served as JavaScript with a short cache', async () => {
    for (const [p, mark] of [['/s/v1/tm.js', S.sdk], ['/s/v1/stub.min.js', S.stub]] as const) {
      const r = await req('GET', p);
      expect([p, r.status, r.type, r.headers['cache-control'], r.body.includes(mark)]).toEqual([p, 200, 'text/javascript; charset=utf-8', 'public, max-age=3600', true]);
      expect(r.headers['x-content-type-options']).toBe('nosniff');
    }
  });
  it('anything else under /s/ is 404 JSON — other files in the SDK root, other majors, the bare prefix', async () => {
    for (const p of ['/s/v1/package.json', '/s/v1/missing.js', '/s/v2/tm.js', '/s/v1/', '/s/v1', '/s/', '/s/tm.js', '/s/v1/TM.JS', '/s/v1/assets/index-Bc1.js']) {
      const r = await req('GET', p);
      expect([p, r.status, isIndex(r), leaks(r)]).toEqual([p, 404, false, []]);
    }
  });
});

describe('static: API and ops paths win', () => {
  it('missing /api paths and case variants are JSON 4xx, never index', async () => {
    for (const [m, p] of [['GET', '/api/v1/collect'], ['GET', '/api/v1/nope'], ['GET', '/api'], ['GET', '/api/'], ['GET', '/API/v1/nope'], ['GET', '/Api/V1/Sites'], ['DELETE', '/api/v1/nope'], ['GET', '/api/v1/nope.html']] as const) {
      const r = await req(m, p);
      expect([m, p, r.status >= 400 && r.status < 500, r.type.startsWith('application/json'), isIndex(r)]).toEqual([m, p, true, true, false]);
    }
  });
  it('/metrics on the API port is 404 JSON (not the SPA); /healthz stays JSON', async () => {
    const m = await req('GET', '/metrics');
    expect([m.status, isIndex(m)]).toEqual([404, false]);
    expect((await req('GET', '/healthz')).type).toMatch(/^application\/json/);
  });
});

describe('static: protected files and dot segments (V-11asset path attacks)', () => {
  const attacks = [
    '/../secret/config.json', '/%2e%2e/secret/config.json', '/%2E%2E/secret/config.json',
    '/assets/..%2f..%2fsecret%2fconfig.json', '/assets/%2e%2e%2f%2e%2e%2fsecret%2fconfig.json',
    '/..%5csecret%5cconfig.json', '/assets\\..\\..\\secret\\config.json', '/assets/..\\..\\secret\\ledger.jsonl',
    '//secret/config.json', '/secret/config.json', '/SECRET/config.json', '/srv/secret/backup.sql',
    '/.env', '/%2eenv', '/.ENV', '/assets/../.env', '/assets/%2e%2e/.env',
    '/s/v1/../../secret/config.json', '/s/v1/..%2f..%2fsecret/config.json', '/s/v1/%2e%2e/%2e%2e/secret/LEDGER_SECRET',
    '/s/v1/..\\..\\secret\\LEDGER_SECRET', '/index.html%00.json', '/%c0%ae%c0%ae/secret/config.json',
    '/../.env', '/static/.env', '/../static/sdk/package.json',
  ];
  for (const p of attacks) {
    it(`GET ${p} leaks nothing`, async () => {
      const r = await req('GET', p);
      expect(leaks(r)).toEqual([]);
      expect(r.status !== 200 || isIndex(r), `status ${r.status}`).toBe(true);
    });
  }
  it('a dot segment anywhere is 404, even for an extension-less path', async () => {
    for (const p of ['/.well-known/x', '/assets/.hidden', '/sites/.git/config', '/.git']) {
      const r = await req('GET', p);
      expect([p, r.status, isIndex(r)]).toEqual([p, 404, false]);
    }
  });
});

describe('static: off when no roots are configured', () => {
  it('without TM_DASHBOARD_DIR / TM_SDK_DIR the app keeps answering JSON 404 for / and /s/v1/tm.js', async () => {
    const app = createApp(fakeDeps());
    for (const p of ['/', '/s/v1/tm.js', '/sites/x']) {
      const r = await app.request(p);
      expect([p, r.status, await r.json()]).toEqual([p, 404, { error: 'not_found' }]);
    }
  });
});
