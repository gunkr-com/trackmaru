// Server-side sessions (admin-api 공통 규칙, ADR-007). The cookie value is a random token; only its sha256 is stored.
import { AUTH } from '@trackmaru/contracts/constants';
import type { Queryable } from '../db/pool.ts';
import { randomToken, sha256hex } from '../lib/crypto.ts';
import type { SessionUser } from '../types.ts';

const NAME = AUTH.session_cookie;
const MAX_AGE_S = AUTH.session_absolute_ms / 1000;

export function sessionCookie(value: string, secure: boolean): string {
  return `${NAME}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${MAX_AGE_S}${secure ? '; Secure' : ''}`;
}
export function clearSessionCookie(secure: boolean): string {
  return `${NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}
export function readSessionCookie(header: string | undefined): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === NAME) return v.join('=') || undefined;
  }
  return undefined;
}

interface Row {
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
}
export function sessionState(r: Row, now: number): 'valid' | 'expired' {
  if (now > r.expires_at.getTime()) return 'expired';
  if (now - r.last_seen_at.getTime() > AUTH.session_idle_ms) return 'expired';
  return 'valid';
}

export async function createSession(q: Queryable, userId: string, now: number): Promise<{ cookie: string; csrf: string; hash: string }> {
  const cookie = randomToken();
  const csrf = randomToken();
  const hash = sha256hex(cookie);
  const at = new Date(now);
  await q.query(
    `insert into user_sessions(session_hash, user_id, csrf_token, created_at, last_seen_at, expires_at) values ($1, $2, $3, $4, $4, $5)`,
    [hash, userId, csrf, at, new Date(now + AUTH.session_absolute_ms)],
  );
  return { cookie, csrf, hash };
}

export async function loadSession(q: Queryable, cookie: string | undefined, now: number): Promise<SessionUser | undefined> {
  if (!cookie || cookie.length > 200) return undefined;
  const hash = sha256hex(cookie);
  const [r] = await q.query<Row & { user_id: string; login: string; csrf_token: string }>(
    `select s.created_at, s.last_seen_at, s.expires_at, s.user_id, s.csrf_token, u.login
     from user_sessions s join users u on u.user_id = s.user_id where s.session_hash = $1`,
    [hash],
  );
  if (!r) return undefined;
  if (sessionState(r, now) === 'expired') {
    await q.query('delete from user_sessions where session_hash = $1', [hash]);
    return undefined;
  }
  if (now - r.last_seen_at.getTime() > 60_000) {
    await q.query('update user_sessions set last_seen_at = $2 where session_hash = $1', [hash, new Date(now)]);
  }
  return { userId: r.user_id, login: r.login, sessionHash: hash, csrfToken: r.csrf_token };
}

export async function destroySession(q: Queryable, cookie: string | undefined): Promise<void> {
  if (cookie) await q.query('delete from user_sessions where session_hash = $1', [sha256hex(cookie)]);
}
