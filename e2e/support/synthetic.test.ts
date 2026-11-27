// Static server for examples/synthetic/<site>: injects the built inline stub where <!-- TM_SNIPPET --> is.
import { expect, test } from '@playwright/test';
import { startSyntheticSite, type SyntheticSite } from './synthetic.ts';

let syn: SyntheticSite;
test.beforeAll(async () => {
  syn = await startSyntheticSite('syn-a', 'syn-a.localhost', { 'data-key': 'pk_AbCdEfGhIjKlMnOpQrStUvWx', 'data-storage-id': '00000000-0000-4000-8000-000000000100', 'data-api': 'http://api.localhost:1' });
});
test.afterAll(() => syn.close());
const get = (p: string) => fetch(`http://127.0.0.1:${syn.port}${p}`);

test('directory paths serve index.html with the stub injected verbatim', async () => {
  for (const p of ['/', '/about/', '/projects/', '/contact/']) {
    const r = await get(p);
    expect(r.status, p).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/html');
    const html = await r.text();
    expect(html).not.toContain('<!-- TM_SNIPPET -->');
    expect(html).toContain(`data-api="http://api.localhost:1">${syn.stubCode}</script>`);
  }
});

test('assets with their types; missing files 404; no directory escape', async () => {
  expect((await get('/cmp.js')).headers.get('content-type')).toContain('javascript');
  expect((await get('/files/resume.pdf')).headers.get('content-type')).toBe('application/pdf');
  expect((await get('/nope/')).status).toBe(404);
  expect((await get('/..%2f..%2fpackage.json')).status).toBe(404);
});

test('requests are recorded', async () => {
  syn.records = [];
  await get('/about/?utm_source=x');
  expect(syn.records.map((r) => r.path)).toEqual(['/about/?utm_source=x']);
});
