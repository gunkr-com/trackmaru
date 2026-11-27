// Raw request-path canonical check (V-11asset rule 3, ADR-013), evaluated on IncomingMessage.url because the
// WHATWG URL parser already turns "\" into "/" and resolves "..". The only exemption (backend-test-plan §0b) is the
// encoded {path} key of /api/v1/sites/{id}/pages/{key}/(sections|transitions): decoded exactly once, it must be a
// contract SitePath, and it reaches handlers only as c.var.pagePath (never via the route param).
import type { MiddlewareHandler } from 'hono';
import { validator } from '../lib/contract.ts';
import { apiError } from '../lib/http.ts';
import type { Env } from '../types.ts';

const BAD_RAW = [
  /\\/, /%5c/i, /%2f/i, /%2e/i, /%00/, /%0a/i, /%0d/i, /%09/, /%e2%80%a[89]/i, /%c0|%c1/i, /\/\//, /(^|\/)\.{1,2}(\/|$)/,
  /[\x00-\x1f\x7f]/,
];

export function isCanonicalRawPath(rawUrl: string): boolean {
  const p = rawUrl.split('?')[0] ?? '';
  return p.startsWith('/') && !BAD_RAW.some((re) => re.test(p));
}

// The id segment may not contain '%' (no encoding outside the key); everything but the key is checked as usual.
const PAGE_KEY_ROUTE = /^\/api\/v1\/sites\/([^/%]+)\/pages\/([^/]+)\/(sections|transitions)$/;
const DOT_SEGMENT = /(^|\/)\.{1,2}(\/|$)/;
const UNSAFE_DECODED = new RegExp('[\\x00-\\x1f\\x7f\\\\\\u2028\\u2029]');

function decodedSitePath(key: string): string | null {
  let d: string;
  try {
    d = decodeURIComponent(key);
  } catch {
    return null;
  }
  if (DOT_SEGMENT.test(d) || UNSAFE_DECODED.test(d) || d.includes('//')) return null;
  return (validator('common', 'SitePath')(d) as boolean) ? d : null;
}

export type RawPathCheck = { ok: true; pagePath?: string } | { ok: false };

export function checkRawPath(rawUrl: string): RawPathCheck {
  const path = rawUrl.split('?')[0] ?? '';
  const m = PAGE_KEY_ROUTE.exec(path);
  if (!m) return isCanonicalRawPath(rawUrl) ? { ok: true } : { ok: false };
  if (!isCanonicalRawPath(`/api/v1/sites/${m[1]}/pages/key/${m[3]}`)) return { ok: false };
  const pagePath = decodedSitePath(m[2]!);
  return pagePath === null ? { ok: false } : { ok: true, pagePath };
}

export const rawPathGuard: MiddlewareHandler<Env> = async (c, next) => {
  const incoming = (c.env as { incoming?: { url?: string } } | undefined)?.incoming;
  const raw = incoming?.url ?? (() => {
    const u = new URL(c.req.url);
    return u.pathname + u.search;
  })();
  const r = checkRawPath(raw);
  if (!r.ok) return apiError(c, 400, 'bad_request');
  if (r.pagePath !== undefined) c.set('pagePath', r.pagePath);
  return next();
};
