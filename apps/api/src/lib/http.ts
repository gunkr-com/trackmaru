// Contract ApiError responses (common.schema.json#/$defs/ApiError). Messages are never built from request data.
import type { Context, MiddlewareHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

export type ApiErrorCode =
  | 'malformed_batch' | 'key_or_origin' | 'too_large' | 'rate_limited' | 'quota_exceeded' | 'unavailable' | 'bad_request'
  | 'validation_failed' | 'unauthenticated' | 'csrf' | 'forbidden' | 'not_found' | 'conflict' | 'setup_closed'
  | 'invalid_credentials' | 'forbidden_prop_key' | 'internal';

// Session-bound auth / admin reads must never be cached by a browser or proxy (API-m02). Runs after the handler so
// error responses from later middleware (401/403/404) carry it too.
export const noStore: MiddlewareHandler = async (c, next) => {
  await next();
  c.res.headers.set('Cache-Control', 'no-store');
};

export function apiError(
  c: Context, status: ContentfulStatusCode, error: ApiErrorCode, extra: { fields?: string[]; message?: string; retryAfterSec?: number } = {},
): Response {
  if (extra.retryAfterSec) c.header('Retry-After', String(extra.retryAfterSec));
  const body: Record<string, unknown> = { error };
  if (extra.message) body.message = extra.message;
  if (extra.fields?.length) body.fields = extra.fields.slice(0, 50);
  return c.json(body, status);
}
