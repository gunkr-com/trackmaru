// CSRF + request-format gate for every /api/v1 route except collect (admin-api 공통 규칙, ADR-007).
// Order: Origin → session → X-CSRF-Token → Content-Type (body schema is checked by each handler).
import type { MiddlewareHandler } from 'hono';
import { AUTH, INGEST } from '@trackmaru/contracts/constants';
import { safeEqual } from '../lib/crypto.ts';
import { apiError } from '../lib/http.ts';
import type { AppDeps, Env } from '../types.ts';
import { loadSession, readSessionCookie } from './session.ts';

const PRE_SESSION = new Set<string>(AUTH.pre_session_endpoints);

export function requestKind(method: string, path: string): 'safe' | 'pre_session' | 'state_change' {
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'HEAD') return 'safe';
  return PRE_SESSION.has(`${m} ${path}`) ? 'pre_session' : 'state_change';
}

export const isJsonType = (t: string | undefined | null): boolean => !!t && /^\s*application\/json\s*(;\s*charset\s*=\s*"?utf-8"?\s*)?$/i.test(t);

export function hasBody(h: Headers): boolean {
  const len = Number(h.get('content-length') ?? '0');
  return (Number.isFinite(len) && len > 0) || h.has('transfer-encoding');
}

export function authGate(deps: AppDeps): MiddlewareHandler<Env> {
  return async (c, next) => {
    if (c.req.path === INGEST.path) return next();
    const user = await loadSession(deps.db, readSessionCookie(c.req.header('cookie')), deps.clock.now().getTime());
    c.set('user', user);
    const kind = requestKind(c.req.method, c.req.path);
    if (kind === 'safe') return next();
    if (c.req.header('origin') !== deps.config.publicOrigin) return apiError(c, 403, 'csrf');
    if (kind === 'pre_session') {
      if (!isJsonType(c.req.header('content-type'))) return apiError(c, 400, 'validation_failed');
      return next();
    }
    if (!user) return apiError(c, 401, 'unauthenticated');
    if (!safeEqual(c.req.header(AUTH.csrf_header), user.csrfToken)) return apiError(c, 403, 'csrf');
    if (hasBody(c.req.raw.headers) && !isJsonType(c.req.header('content-type'))) return apiError(c, 400, 'validation_failed');
    return next();
  };
}

export const requireUser: MiddlewareHandler<Env> = async (c, next) => {
  if (!c.get('user')) return apiError(c, 401, 'unauthenticated');
  return next();
};
