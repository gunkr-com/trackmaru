// Site access (admin-api 권한): non-member / missing / malformed id → the same 404; viewer on owner route → 403.
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { fakeDb } from '../../tests/support/fake-deps.ts';
import type { Env } from '../types.ts';
import { siteAccess } from './access.ts';

const SITE = '00000000-0000-4000-8000-000000000100';
function app(role: string | null) {
  const db = fakeDb(() => (role ? [{ site_id: SITE, timezone: 'UTC', settings: { respect_signals: true, query_allow: [] }, role }] : []));
  const a = new Hono<Env>();
  a.use('*', async (c, next) => {
    c.set('user', { userId: 'u', login: 'l', sessionHash: 'h', csrfToken: 't' });
    return next();
  });
  a.get('/s/:id', siteAccess(db, 'viewer'), (c) => c.json(c.get('site')));
  a.get('/o/:id', siteAccess(db, 'owner'), (c) => c.json({ ok: true }));
  return { a, db };
}

describe('siteAccess', () => {
  it('sets the site context for a member', async () => {
    const r = await app('viewer').a.request(`/s/${SITE}`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ siteId: SITE, tz: 'UTC', role: 'viewer', settings: { respect_signals: true, query_allow: [] } });
  });
  it('viewer on an owner-only route → 403 forbidden', async () => {
    const r = await app('viewer').a.request(`/o/${SITE}`);
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'forbidden' });
  });
  it('non-member → 404 not_found; malformed id → 404 without a DB query', async () => {
    expect((await app(null).a.request(`/s/${SITE}`)).status).toBe(404);
    const { a, db } = app('owner');
    const r = await a.request('/s/NOT-A-UUID');
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: 'not_found' });
    expect(db.calls).toHaveLength(0);
  });
});
