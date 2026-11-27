// Unit: auth routes up to the DB boundary (full flows in tests/auth/auth.test.ts).
import { describe, expect, it } from 'vitest';
import { fakeDb, fakeDeps } from '../../tests/support/fake-deps.ts';
import { createApp } from '../app.ts';

const O = 'http://localhost:8787';

describe('auth routes', () => {
  it('GET /auth/state reports setup_required when no user exists', async () => {
    const db = fakeDb((sql) => (/count/.test(sql) ? [{ n: 0 }] : []));
    const r = await createApp(fakeDeps({ db })).request('/api/v1/auth/state');
    expect(await r.json()).toEqual({ setup_required: true, authenticated: false });
  });
  it('pre-session POST: foreign Origin → 403 csrf before reading the body', async () => {
    const r = await createApp(fakeDeps()).request('/api/v1/auth/login', {
      method: 'POST', body: '{', headers: { origin: 'https://evil.example', 'content-type': 'text/plain' },
    });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'csrf' });
  });
  it('pre-session POST: schema violation → 400 validation_failed', async () => {
    const r = await createApp(fakeDeps()).request('/api/v1/auth/login', {
      method: 'POST', body: '{"login":"x"}', headers: { origin: O, 'content-type': 'application/json' },
    });
    expect(r.status).toBe(400);
  });
  it('GET /auth/me without a session → 401 unauthenticated', async () => {
    const r = await createApp(fakeDeps()).request('/api/v1/auth/me');
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: 'unauthenticated' });
  });
  it('unknown login → 401 invalid_credentials (dummy verification still runs)', async () => {
    const r = await createApp(fakeDeps()).request('/api/v1/auth/login', {
      method: 'POST', body: '{"login":"nobody_x","password":"whatever-long-pass"}', headers: { origin: O, 'content-type': 'application/json' },
    });
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: 'invalid_credentials' });
  });
});
