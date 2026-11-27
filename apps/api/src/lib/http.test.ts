import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { apiError, noStore } from './http.ts';
import { validator } from './contract.ts';

describe('apiError', () => {
  it('returns a contract ApiError body with the given status and optional fields', async () => {
    const app = new Hono();
    app.get('/a', (c) => apiError(c, 400, 'validation_failed', { fields: ['/name'] }));
    app.get('/b', (c) => apiError(c, 429, 'rate_limited', { retryAfterSec: 7 }));
    const a = await app.request('/a');
    expect(a.status).toBe(400);
    const body = await a.json();
    expect(body).toEqual({ error: 'validation_failed', fields: ['/name'] });
    expect(validator('common', 'ApiError')(body)).toBe(true);
    const b = await app.request('/b');
    expect(b.headers.get('retry-after')).toBe('7');
    expect(await b.json()).toEqual({ error: 'rate_limited' });
  });
});

describe('noStore (API-m02)', () => {
  it('sets Cache-Control: no-store on success and on errors returned later in the chain', async () => {
    const app = new Hono();
    app.get('/ok', noStore, (c) => c.json({ ok: true }));
    app.get('/err', noStore, (c) => apiError(c, 404, 'not_found'));
    expect((await app.request('/ok')).headers.get('cache-control')).toBe('no-store');
    const e = await app.request('/err');
    expect([e.status, e.headers.get('cache-control')]).toEqual([404, 'no-store']);
  });
});
