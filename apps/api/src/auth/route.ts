// /api/v1/auth/* (admin-api 경로). Pre-session POSTs rotate the session on success (session fixation defence)
// and are rate-limited by HMAC(peer) and HMAC(login) buckets kept only in memory (R2-03).
import type { Context, Hono } from 'hono';
import type { Queryable } from '../db/pool.ts';
import { readJson } from '../http/json.ts';
import { sha256hex, uuid } from '../lib/crypto.ts';
import { apiError, noStore } from '../lib/http.ts';
import { trustList } from '../net/peer.ts';
import { createRateLimiter } from '../net/ratelimit.ts';
import { peerOf } from '../ingest/route.ts';
import type { AppDeps, Env } from '../types.ts';
import { requireUser } from './csrf.ts';
import { dummyVerify, hashPassword, verifyPassword } from './password.ts';
import { clearSessionCookie, createSession, destroySession, readSessionCookie, sessionCookie } from './session.ts';

export async function buildMe(q: Queryable, user: { userId: string; login: string }, csrf: string) {
  const memberships = await q.query<{ site_id: string; role: string }>(
    `select m.site_id, m.role from site_members m join sites s on s.site_id = m.site_id
     where m.user_id = $1 and s.deleted_at is null order by m.created_at, m.site_id`,
    [user.userId],
  );
  return { user: { user_id: user.userId, login: user.login }, csrf_token: csrf, memberships };
}

export function mountAuth(app: Hono<Env>, deps: AppDeps): void {
  const { db, clock, config } = deps;
  const trust = trustList(config.trustProxy);
  const perPeer = createRateLimiter({ limit: config.limits.authPerPeerPerMin, windowMs: 60_000, clock });
  const perLogin = createRateLimiter({ limit: config.limits.authPerLoginPerMin, windowMs: 60_000, clock });

  const tooMany = (c: Context<Env>, retryAfterSec: number): Response => {
    deps.logger.warn('auth_rate_limited', { route: c.req.path });
    return apiError(c, 429, 'rate_limited', { retryAfterSec });
  };
  // Every pre-session POST hits the peer bucket first, before the body is read (API-m01: same order on all three).
  const limited = (c: Context<Env>): Response | null => {
    const p = perPeer.hit(peerOf(c, trust));
    return p.ok ? null : tooMany(c, p.retryAfterSec);
  };
  // login only: the per-login bucket once the body names a login.
  const loginLimited = (c: Context<Env>, login: string): Response | null => {
    const l = perLogin.hit(login.toLowerCase());
    return l.ok ? null : tooMany(c, l.retryAfterSec);
  };

  // Always a fresh session; any session that came with the request is destroyed.
  const rotate = async (c: Context<Env>, user: { userId: string; login: string }, status: 200 | 201) => {
    await destroySession(db, readSessionCookie(c.req.header('cookie')));
    const s = await createSession(db, user.userId, clock.now().getTime());
    c.header('Set-Cookie', sessionCookie(s.cookie, config.cookieSecure));
    c.header('Cache-Control', 'no-store');
    return c.json(await buildMe(db, user, s.csrf), status);
  };

  app.get('/api/v1/auth/state', noStore, async (c) => {
    const [r] = await db.query<{ n: number }>('select count(*)::int as n from users');
    return c.json({ setup_required: (r?.n ?? 0) === 0, authenticated: !!c.get('user') });
  });

  app.post('/api/v1/auth/setup', async (c) => {
    const rl = limited(c);
    if (rl) return rl;
    const b = await readJson<{ setup_token: string; login: string; password: string }>(c, 'admin-api', 'SetupRequest');
    if (b instanceof Response) return b;
    const hash = await hashPassword(b.password);
    const out = await db.tx(async (q) => {
      await q.query(`select pg_advisory_xact_lock(hashtext('trackmaru:setup'))`);
      const [n] = await q.query<{ n: number }>('select count(*)::int as n from users');
      if ((n?.n ?? 0) > 0) return 'closed' as const;
      const used = await q.query(
        'update setup_tokens set used_at = $2 where token_hash = $1 and used_at is null returning token_hash',
        [sha256hex(b.setup_token), clock.now()],
      );
      if (used.length === 0) return 'bad_token' as const;
      const userId = uuid();
      await q.query('insert into users(user_id, login, password_hash) values ($1, $2, $3)', [userId, b.login, hash]);
      return { userId, login: b.login };
    });
    if (out === 'closed') return apiError(c, 409, 'setup_closed');
    if (out === 'bad_token') return apiError(c, 401, 'invalid_credentials');
    return rotate(c, out, 201);
  });

  app.post('/api/v1/auth/login', async (c) => {
    const rl = limited(c);
    if (rl) return rl;
    const b = await readJson<{ login: string; password: string }>(c, 'admin-api', 'LoginRequest');
    if (b instanceof Response) return b;
    const ll = loginLimited(c, b.login);
    if (ll) return ll;
    const [u] = await db.query<{ user_id: string; login: string; password_hash: string | null }>(
      'select user_id, login, password_hash from users where login = $1',
      [b.login],
    );
    const ok = u?.password_hash ? await verifyPassword(u.password_hash, b.password) : await dummyVerify(b.password);
    if (!u || !ok) return apiError(c, 401, 'invalid_credentials');
    return rotate(c, { userId: u.user_id, login: u.login }, 200);
  });

  app.post('/api/v1/auth/accept-invite', async (c) => {
    const rl = limited(c);
    if (rl) return rl;
    const b = await readJson<{ invite_token: string; password: string }>(c, 'admin-api', 'AcceptInviteRequest');
    if (b instanceof Response) return b;
    const now = clock.now();
    const [inv] = await db.query<{ invite_hash: string; site_id: string; user_id: string; role: string; login: string; password_hash: string | null }>(
      `select i.invite_hash, i.site_id, i.user_id, i.role, u.login, u.password_hash
       from site_invites i join users u on u.user_id = i.user_id join sites s on s.site_id = i.site_id
       where i.invite_hash = $1 and i.accepted_at is null and i.expires_at > $2 and s.deleted_at is null`,
      [sha256hex(b.invite_token), now],
    );
    if (!inv) {
      await dummyVerify(b.password);
      return apiError(c, 401, 'invalid_credentials');
    }
    let newHash: string | null = null;
    if (inv.password_hash) {
      if (!(await verifyPassword(inv.password_hash, b.password))) return apiError(c, 401, 'invalid_credentials');
    } else {
      newHash = await hashPassword(b.password);
    }
    const accepted = await db.tx(async (q) => {
      const r = await q.query('update site_invites set accepted_at = $2 where invite_hash = $1 and accepted_at is null returning invite_hash', [inv.invite_hash, now]);
      if (r.length === 0) return false;
      if (newHash) await q.query('update users set password_hash = $2 where user_id = $1 and password_hash is null', [inv.user_id, newHash]);
      await q.query(
        `insert into site_members(site_id, user_id, role) values ($1, $2, $3) on conflict (site_id, user_id) do nothing`,
        [inv.site_id, inv.user_id, inv.role],
      );
      return true;
    });
    if (!accepted) return apiError(c, 401, 'invalid_credentials');
    return rotate(c, { userId: inv.user_id, login: inv.login }, 200);
  });

  app.post('/api/v1/auth/logout', requireUser, async (c) => {
    await destroySession(db, readSessionCookie(c.req.header('cookie')));
    c.header('Set-Cookie', clearSessionCookie(config.cookieSecure));
    return c.body(null, 204);
  });

  app.get('/api/v1/auth/me', noStore, requireUser, async (c) => {
    const u = c.get('user')!;
    c.header('Cache-Control', 'no-store');
    return c.json(await buildMe(db, u, u.csrfToken));
  });
}
