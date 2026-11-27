// M1-04 authentication: I-AUTH-01..04b, FX-12 pre-session CSRF matrix, session rotation, logout, expiry,
// R2-03 auth rate limit with memory-only HMAC keys and no IP/UA/login text in logs or DB.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { Client, ORIGIN, PASSWORD, cookieFrom, loginAs, setupOwner, setupToken } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { dumpDb } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const json = (o: unknown) => JSON.stringify(o);

describe('setup, login, session, CSRF (I-AUTH-01..04b, FX-12)', () => {
  let db: TestDb;
  let srv: TestServer;
  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db);
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  it('auth state before setup', async () => {
    const r = await new Client(srv).get('/api/v1/auth/state');
    expect(r.json()).toEqual({ setup_required: true, authenticated: false });
    expect(validator('admin-api', 'AuthState')(r.json())).toBe(true);
    expect(r.headers['cache-control'], 'API-m02').toBe('no-store');
  });

  it('I-AUTH-01 one-time setup token → 201 Me + cookie; second setup → 409 setup_closed; only the hash is stored', async () => {
    const token = await setupToken(db);
    const c = new Client(srv);
    const r = await c.post('/api/v1/auth/setup', { setup_token: token, login: 'owner_one', password: PASSWORD });
    expect(r.status).toBe(201);
    expect(validator('admin-api', 'Me')(r.json())).toBe(true);
    const set = r.headers['set-cookie']!.find((s) => s.startsWith('tm_session='))!;
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Strict/);
    expect(set).toMatch(/Path=\//);
    const again = await new Client(srv).post('/api/v1/auth/setup', { setup_token: await setupToken(db).catch(() => token), login: 'owner_two', password: PASSWORD });
    expect(again.status).toBe(409);
    expect(again.json()).toEqual({ error: 'setup_closed' });
    const dump = await dumpDb(db);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(PASSWORD);
    expect(dump).not.toContain(c.cookie!);
    expect((await c.get('/api/v1/auth/state')).json()).toEqual({ setup_required: false, authenticated: true });
  });

  it('I-AUTH-02 wrong password and unknown login give the same 401 invalid_credentials', async () => {
    const a = await new Client(srv).post('/api/v1/auth/login', { login: 'owner_one', password: 'wrong password!!' });
    const b = await new Client(srv).post('/api/v1/auth/login', { login: 'nobody_here', password: 'wrong password!!' });
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(a.text).toBe(b.text);
    expect(a.json()).toEqual({ error: 'invalid_credentials' });
  });

  describe('FX-12 pre-session POST rules (I-AUTH-04a)', () => {
    const body = json({ login: 'owner_one', password: PASSWORD });
    const login = (headers: Record<string, string>, b = body) => srv.req('POST', '/api/v1/auth/login', { headers, body: b });
    it('same Origin + application/json + no X-CSRF-Token → 200', async () => {
      const r = await login({ origin: ORIGIN, 'content-type': 'application/json' });
      expect(r.status).toBe(200);
    });
    it('Origin missing / null / foreign → 403 csrf', async () => {
      for (const h of [{}, { origin: 'null' }, { origin: 'https://evil.example' }] as Record<string, string>[]) {
        const r = await login({ ...h, 'content-type': 'application/json' });
        expect(r.status, JSON.stringify(h)).toBe(403);
        expect(r.json()).toEqual({ error: 'csrf' });
      }
    });
    it('Content-Type text/plain / form / missing → 400 validation_failed', async () => {
      for (const ct of ['text/plain', 'application/x-www-form-urlencoded', undefined]) {
        const h: Record<string, string> = { origin: ORIGIN };
        if (ct) h['content-type'] = ct;
        const r = await login(h);
        expect(r.status, String(ct)).toBe(400);
        expect(r.json().error).toBe('validation_failed');
      }
    });
    it('check order: Origin (403) before Content-Type (400) before body schema (400 with fields)', async () => {
      expect((await login({ origin: 'https://evil.example', 'content-type': 'text/plain' }, '{')).status).toBe(403);
      expect((await login({ origin: ORIGIN, 'content-type': 'text/plain' }, '{')).json()).toEqual({ error: 'validation_failed' });
      const s = await login({ origin: ORIGIN, 'content-type': 'application/json' }, json({ login: 'owner_one' }));
      expect(s.status).toBe(400);
      expect(s.json().error).toBe('validation_failed');
      expect(s.json().fields).toBeDefined();
    });
    it('an X-CSRF-Token on a pre-session POST is ignored', async () => {
      const r = await login({ origin: ORIGIN, 'content-type': 'application/json', 'x-csrf-token': 'whatever-value-here' });
      expect(r.status).toBe(200);
    });
  });

  it('login with an existing valid tm_session issues a new session + csrf and kills the old one', async () => {
    const first = await loginAs(srv, 'owner_one');
    const oldCookie = first.cookie!;
    const oldCsrf = first.csrf!;
    const r = await first.post('/api/v1/auth/login', { login: 'owner_one', password: PASSWORD });
    expect(r.status).toBe(200);
    expect(first.cookie).not.toBe(oldCookie);
    expect(first.csrf).not.toBe(oldCsrf);
    const stale = await srv.req('GET', '/api/v1/auth/me', { headers: { cookie: `tm_session=${oldCookie}` } });
    expect(stale.status).toBe(401);
    expect(stale.json()).toEqual({ error: 'unauthenticated' });
    expect((await first.get('/api/v1/auth/me')).status).toBe(200);
  });

  it('I-AUTH-04b logout needs X-CSRF-Token + same Origin; afterwards the cookie is dead (401)', async () => {
    const c = await loginAs(srv, 'owner_one');
    const noToken = await srv.req('POST', '/api/v1/auth/logout', { headers: { origin: ORIGIN, cookie: `tm_session=${c.cookie}` } });
    expect(noToken.status).toBe(403);
    expect(noToken.json()).toEqual({ error: 'csrf' });
    const foreign = await c.post('/api/v1/auth/logout', undefined, { origin: 'https://evil.example' });
    expect(foreign.status).toBe(403);
    const otherToken = await srv.req('POST', '/api/v1/auth/logout', { headers: { origin: ORIGIN, cookie: `tm_session=${c.cookie}`, 'x-csrf-token': 'a'.repeat(43) } });
    expect(otherToken.status).toBe(403);
    const ok = await c.post('/api/v1/auth/logout');
    expect(ok.status).toBe(204);
    expect(ok.headers['set-cookie']!.join()).toMatch(/tm_session=;.*Max-Age=0/);
    const after = await srv.req('GET', '/api/v1/auth/me', { headers: { cookie: `tm_session=${c.cookie}` } });
    expect(after.status).toBe(401);
  });

  it('unauthenticated access to protected routes → 401; a state change without a session → 401 after the Origin check', async () => {
    expect((await new Client(srv).get('/api/v1/sites')).status).toBe(401);
    expect((await new Client(srv).post('/api/v1/sites', { name: 'x', timezone: 'UTC', origins: [] })).status).toBe(401);
    expect((await new Client(srv).post('/api/v1/sites', { name: 'x' }, { origin: 'https://evil.example' })).status).toBe(403);
  });

  it('GET /auth/me returns Me with memberships and the session-bound csrf token', async () => {
    const c = await loginAs(srv, 'owner_one');
    const r = await c.get('/api/v1/auth/me');
    expect(validator('admin-api', 'Me')(r.json())).toBe(true);
    expect(r.json().csrf_token).toBe(c.csrf);
  });

  it('idle expiry: 12 h without requests → 401', async () => {
    const c = await loginAs(srv, 'owner_one');
    srv.setNow(Date.parse('2026-11-25T00:00:00Z') + 12 * 3_600_000 + 1000);
    try {
      expect((await c.get('/api/v1/auth/me')).status).toBe(401);
    } finally {
      srv.setNow('2026-11-25T00:00:00Z');
    }
  });

  it('admin and auth responses carry no CORS headers', async () => {
    const r = await srv.req('OPTIONS', '/api/v1/auth/login', { headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    const g = await new Client(srv).get('/api/v1/auth/state', { origin: 'https://evil.example' });
    expect(g.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('R2-03 pre-session rate limits (I-AUTH-02a)', () => {
  let db: TestDb;
  let srv: TestServer;
  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { limits: { authPerPeerPerMin: 6, authPerLoginPerMin: 3 } });
    await setupOwner(srv, db);
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });
  const attempt = (login: string, peer: string) =>
    srv.req('POST', '/api/v1/auth/login', {
      headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': peer, 'user-agent': 'UA-MARKER-xyz/1.0' },
      body: json({ login, password: 'wrong password!!' }),
    });

  it('per login id: the 4th attempt on one login (from different peers) → 429 + Retry-After', async () => {
    srv.setNow('2026-11-25T01:00:00Z');
    const st = [];
    for (let i = 1; i <= 4; i++) st.push(await attempt('owner_one', `192.0.2.${i}`));
    expect(st.slice(0, 3).map((r) => r.status)).toEqual([401, 401, 401]);
    expect(st[3]!.status).toBe(429);
    expect(st[3]!.json()).toEqual({ error: 'rate_limited' });
    expect(Number(st[3]!.headers['retry-after'])).toBeGreaterThan(0);
  });
  it('per peer: the 7th attempt from one peer (different logins) → 429', async () => {
    srv.setNow('2026-11-25T01:05:00Z');
    const st = [];
    for (let i = 1; i <= 7; i++) st.push((await attempt(`user_${i}`, '203.0.113.7')).status);
    expect(st.slice(0, 6).every((s) => s === 401)).toBe(true);
    expect(st[6]).toBe(429);
  });
  it('setup and accept-invite share the peer limit', async () => {
    srv.setNow('2026-11-25T01:10:00Z');
    const st = [];
    for (let i = 0; i < 7; i++) {
      st.push((await srv.req('POST', '/api/v1/auth/accept-invite', {
        headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.77' },
        body: json({ invite_token: 'x'.repeat(43), password: PASSWORD }),
      })).status);
    }
    expect(st[6]).toBe(429);
  });
  it('API-m01: malformed login bodies consume the peer limit like setup / accept-invite (peer check before body parse)', async () => {
    srv.setNow('2026-11-25T01:15:00Z');
    const bad = (body: string) =>
      srv.req('POST', '/api/v1/auth/login', {
        headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.88' }, body,
      });
    const st = [];
    for (let i = 0; i < 3; i++) st.push((await bad('{not json')).status);
    for (let i = 0; i < 3; i++) st.push((await bad(json({ login: 'x' }))).status);
    expect(st).toEqual([400, 400, 400, 400, 400, 400]);
    const seventh = await bad('{not json');
    expect(seventh.status).toBe(429);
    expect(Number(seventh.headers['retry-after'])).toBeGreaterThan(0);
    // a well-formed attempt from the same peer is limited too, before the login bucket or the password check
    expect((await attempt('owner_one', '198.51.100.88')).status).toBe(429);
  });
  it('no IP, UA or login text in logs or DB after failures and lockouts', async () => {
    const logs = srv.logs.join('\n');
    const dump = await dumpDb(db);
    for (const s of ['203.0.113.7', '192.0.2.', '198.51.100.77', '198.51.100.88', 'UA-MARKER', 'user_3']) {
      expect(logs, s).not.toContain(s);
      expect(dump, s).not.toContain(s);
    }
  });
  it('a successful login is not blocked once the window passes', async () => {
    srv.setNow('2026-11-25T02:00:00Z');
    const c = new Client(srv);
    const r = await c.post('/api/v1/auth/login', { login: 'owner_one', password: PASSWORD });
    expect(r.status).toBe(200);
    expect(cookieFrom(r)).toBeTruthy();
  });
});
