// M2-08 options of the synthetic static server: History SPA fallback (SYN-B), same-origin stub file install +
// extra HTML headers such as a strict CSP (SYN-C, install path 2), %%VAR%% substitution (cross-origin iframe
// origin), and a delayed POST endpoint for the async inquiry form (SYN-B). Request bodies are never recorded.
import { expect, test } from '@playwright/test';
import { startSyntheticSite } from './synthetic.ts';

const ATTRS = { 'data-key': 'pk_AbCdEfGhIjKlMnOpQrStUvWx', 'data-storage-id': '00000000-0000-4000-8000-000000000100', 'data-api': 'http://api.localhost:1' };

test('spa: extension-less paths without a file serve the root index.html; real files and directories win', async () => {
  const s = await startSyntheticSite('syn-b', 'syn-b.localhost', ATTRS, { spa: true });
  try {
    const get = (p: string) => fetch(`http://127.0.0.1:${s.port}${p}`);
    const root = await (await get('/')).text();
    for (const p of ['/a', '/b?utm_source=x', '/deep/route']) {
      const r = await get(p);
      expect(r.status, p).toBe(200);
      expect(await r.text(), p).toBe(root);
    }
    expect(root).toContain(`data-api="http://api.localhost:1">${s.stubCode}</script>`);
    const away = await (await get('/away/')).text();
    expect(away).not.toBe(root); // a real directory keeps its own document (bfcache step leaves the SPA)
    expect((await get('/missing.js')).status).toBe(404); // a path with an extension never falls back
  } finally {
    await s.close();
  }
});

test('without spa a missing route is still 404 (SYN-A behaviour unchanged)', async () => {
  const s = await startSyntheticSite('syn-a', 'syn-a.localhost', ATTRS);
  try {
    expect((await fetch(`http://127.0.0.1:${s.port}/a`)).status).toBe(404);
  } finally {
    await s.close();
  }
});

test('install file: snippet is a same-origin <script src="/tm-stub.js" data-…>, no inline stub; /tm-stub.js is the built stub', async () => {
  const s = await startSyntheticSite('syn-c', 'syn-c.localhost', ATTRS, { install: 'file' });
  try {
    const html = await (await fetch(`http://127.0.0.1:${s.port}/`)).text();
    expect(html).toContain('<script src="/tm-stub.js" data-key="pk_AbCdEfGhIjKlMnOpQrStUvWx" data-storage-id="00000000-0000-4000-8000-000000000100" data-api="http://api.localhost:1"></script>');
    expect(html).not.toContain(s.stubCode);
    const js = await fetch(`http://127.0.0.1:${s.port}/tm-stub.js`);
    expect(js.headers.get('content-type')).toContain('javascript');
    expect(await js.text()).toBe(s.stubCode);
  } finally {
    await s.close();
  }
});

test('headers apply to HTML responses only and can change between runs; vars replace %%NAME%% in HTML', async () => {
  const s = await startSyntheticSite('syn-c', 'syn-c.localhost', ATTRS, { install: 'file', headers: { 'Content-Security-Policy': "script-src 'self'" }, vars: { FRAME_ORIGIN: 'http://w.localhost:9' } });
  try {
    const page = await fetch(`http://127.0.0.1:${s.port}/`);
    expect(page.headers.get('content-security-policy')).toBe("script-src 'self'");
    const html = await page.text();
    expect(html).not.toContain('%%FRAME_ORIGIN%%');
    expect(html).toContain('http://w.localhost:9');
    expect((await fetch(`http://127.0.0.1:${s.port}/tm-stub.js`)).headers.get('content-security-policy')).toBeNull();
    s.headers = { 'Content-Security-Policy': "default-src 'none'" };
    expect((await fetch(`http://127.0.0.1:${s.port}/`)).headers.get('content-security-policy')).toBe("default-src 'none'");
  } finally {
    await s.close();
  }
});

test('posts: POST /inquiry answers 200 {"ok":true} after the delay; the body is not recorded', async () => {
  const s = await startSyntheticSite('syn-b', 'syn-b.localhost', ATTRS, { spa: true, posts: { '/inquiry': 300 } });
  try {
    s.records = [];
    const t0 = Date.now();
    const r = await fetch(`http://127.0.0.1:${s.port}/inquiry`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"message":"SENTINEL_BODY"}' });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(280);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect(s.records.map((x) => [x.method, x.path, x.body])).toEqual([['POST', '/inquiry', '']]);
    expect((await fetch(`http://127.0.0.1:${s.port}/other`, { method: 'POST' })).status).toBe(404);
  } finally {
    await s.close();
  }
});

test('assets: generated files (e.g. the bundled React app) are served from memory with their type', async () => {
  const s = await startSyntheticSite('syn-b', 'syn-b.localhost', ATTRS, { spa: true, assets: { '/app.js': 'window.__app = 1;' } });
  try {
    const r = await fetch(`http://127.0.0.1:${s.port}/app.js`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('javascript');
    expect(await r.text()).toBe('window.__app = 1;');
  } finally {
    await s.close();
  }
});
