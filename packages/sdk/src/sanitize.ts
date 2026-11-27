// URL / attribute sanitization before sending (contracts sdk-api.md §4a, constants privacy.sanitize).
// Decode exactly once with decodeURIComponent; never URLSearchParams. Default query keys come only from the
// contract list (exact match, no prefix matching — R2-01).
import {
  ATTR_KEY_RE,
  DECODE_FAIL_TOKEN,
  FORBIDDEN_ATTR_SEGMENT_RE,
  FORBIDDEN_KEYS,
  FORBIDDEN_QUERY_SEGMENT_RE,
  MAX_ATTRS,
  MAX_PATH_LENGTH,
  NESTED_RE,
  PATH_RULES,
  QUERY_ALLOW_DEFAULT,
  QUERY_ALLOW_MAX,
  QUERY_KEY_RE,
  QUERY_MAX_KEYS,
  QUERY_VALUE_MAX,
  SLUG_DIGIT_RUN,
  SLUG_RE,
  VALUE_DROP_RES,
} from './constants.ts';

export type AttrValue = string | number | boolean;
export interface UrlOptions {
  hashRouting: boolean;
  /** Effective extra keys from parseQueryAllow (already filtered). */
  queryAllow: readonly string[];
}
export interface SanitizedUrl {
  path: string;
  q: Record<string, string>;
}

const DIGIT_RUN_RE = /* @__PURE__ */ new RegExp(`[0-9]{${SLUG_DIGIT_RUN},}`);
const UNSAFE_PATH_CHAR_RE = /[\s?#]/;

export function isSlug(v: unknown): v is string {
  return typeof v === 'string' && SLUG_RE.test(v) && !DIGIT_RUN_RE.test(v);
}

function maskSegment(seg: string): string {
  if (seg === '') return seg;
  let d: string;
  try {
    d = decodeURIComponent(seg);
  } catch {
    return DECODE_FAIL_TOKEN;
  }
  if (NESTED_RE.test(d)) return DECODE_FAIL_TOKEN;
  for (const r of PATH_RULES) if (r.re.test(d)) return r.token;
  // SitePath forbids whitespace, '?' and '#'. Only reachable through a hash route; mask rather than send.
  return UNSAFE_PATH_CHAR_RE.test(seg) ? DECODE_FAIL_TOKEN : seg;
}

/** path_decode + path_segment_rules on a raw (percent-encoded) path. Always a valid SitePath. */
export function sanitizePath(raw: string): string {
  let p = raw.split('/').map((s, i) => (i === 0 ? s : maskSegment(s))).join('/');
  if (!p.startsWith('/')) p = `/${p}`;
  if (p.length > MAX_PATH_LENGTH) {
    p = p.slice(0, MAX_PATH_LENGTH);
    const cut = p.lastIndexOf('/');
    if (cut > 0) p = p.slice(0, cut);
  }
  return p;
}

function decodeQueryPart(s: string): string | null {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return null;
  }
}

function sanitizeQuery(search: string, allow: readonly string[]): Record<string, string> {
  // Null prototype: an allowed key such as "__proto__" stays an own key (OWNKEY-SDK01).
  const q: Record<string, string> = Object.create(null);
  const s = search.startsWith('?') ? search.slice(1) : search;
  if (s === '') return q;
  const seen = new Set<string>();
  let kept = 0;
  for (const pair of s.split('&')) {
    if (pair === '') continue;
    const eq = pair.indexOf('=');
    const key = decodeQueryPart(eq < 0 ? pair : pair.slice(0, eq));
    if (key === null) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!QUERY_ALLOW_DEFAULT.includes(key) && !allow.includes(key)) continue;
    const value = decodeQueryPart(eq < 0 ? '' : pair.slice(eq + 1));
    if (value === null || NESTED_RE.test(value) || Array.from(value).length > QUERY_VALUE_MAX) continue;
    if (VALUE_DROP_RES.some((re) => re.test(value))) continue;
    if (kept >= QUERY_MAX_KEYS) continue;
    q[key] = value;
    kept++;
  }
  return q;
}

/** Sanitize from location parts (pathname, search, hash as the browser gives them). */
export function sanitizeLocation(pathname: string, search: string, hash: string, o: UrlOptions): SanitizedUrl {
  let raw = pathname;
  if (o.hashRouting && hash.startsWith('#/')) {
    const route = hash.slice(1).split(/[?&=]/, 1)[0] ?? '';
    raw = (pathname.endsWith('/') ? pathname.slice(0, -1) : pathname) + route;
  }
  return { path: sanitizePath(raw), q: sanitizeQuery(search, o.queryAllow) };
}

export function sanitizeUrl(href: string, o: UrlOptions): SanitizedUrl {
  const u = new URL(href);
  return sanitizeLocation(u.pathname, u.search, u.hash, o);
}

/** click.dpath: pathname of the link through the path rules (no hash routing, no query). */
export function sanitizeDpath(href: string): string | null {
  try {
    return sanitizePath(new URL(href).pathname);
  } catch {
    return null;
  }
}

/** data-query-allow (comma string) or ESM queryAllow (array): trim → format/forbidden → dedupe → first 20.
 * `ignored` lists the non-empty entries that were dropped (for the debug console). */
export function parseQueryAllowDetailed(input: unknown): { keys: string[]; ignored: string[] } {
  const list: unknown[] = typeof input === 'string' ? input.split(',') : Array.isArray(input) ? input : [];
  const keys: string[] = [];
  const ignored: string[] = [];
  for (const item of list) {
    const k = typeof item === 'string' ? item.trim() : String(item);
    if (k === '') continue;
    if (typeof item !== 'string' || !QUERY_KEY_RE.test(k) || FORBIDDEN_KEYS.includes(k) || FORBIDDEN_QUERY_SEGMENT_RE.test(k)) {
      ignored.push(k);
      continue;
    }
    if (keys.includes(k)) continue;
    if (keys.length >= QUERY_ALLOW_MAX) ignored.push(k);
    else keys.push(k);
  }
  return { keys, ignored };
}

export function parseQueryAllow(input: unknown): string[] {
  return parseQueryAllowDetailed(input).keys;
}

/** track() attrs, first line of defence (sdk-api.md §3). Invalid entries do not count toward the cap. */
export function sanitizeAttrs(attrs: unknown): Record<string, AttrValue> {
  // Null prototype: a contract-valid key such as "__proto__" stays an own key (OWNKEY-SDK01).
  const out: Record<string, AttrValue> = Object.create(null);
  if (attrs === null || typeof attrs !== 'object' || Array.isArray(attrs)) return out;
  let n = 0;
  for (const [k, v] of Object.entries(attrs)) {
    if (n >= MAX_ATTRS) break;
    if (!ATTR_KEY_RE.test(k) || FORBIDDEN_KEYS.includes(k) || FORBIDDEN_ATTR_SEGMENT_RE.test(k)) continue;
    if ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean' || isSlug(v)) {
      out[k] = v;
      n++;
    }
  }
  return out;
}
