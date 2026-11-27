// Server-side second line of defence for URL data (ingest-api §정제, constants privacy.sanitize, ADR-011).
// Same rules as the SDK; idempotent on SDK output. The server never decodes props.q values again.
import { EVENT, PRIVACY } from '@trackmaru/contracts/constants';

const S = PRIVACY.sanitize;
const SEGMENT_RULES = S.path_segment_rules.map((r) => ({ token: r.token, re: new RegExp(r.pattern) }));
const NESTED = new RegExp(S.nested_encoding_pattern);
const VALUE_DROP = Object.entries(PRIVACY.value_drop_rules)
  .filter(([k]) => k !== '$comment')
  .map(([, v]) => new RegExp(v as string));
const DEFAULT_QUERY_KEYS: readonly string[] = EVENT.query_allow_default;

export function maskSegment(seg: string): { seg: string; masked: boolean } {
  let decoded: string;
  try {
    decoded = decodeURIComponent(seg);
  } catch {
    return { seg: S.path_decode_failure_token, masked: true };
  }
  if (NESTED.test(decoded)) return { seg: S.path_decode_failure_token, masked: true };
  for (const r of SEGMENT_RULES) if (r.re.test(decoded)) return { seg: r.token, masked: true };
  return { seg, masked: false };
}

export function sanitizePath(raw: string): { path: string; masked: boolean } {
  const hash = raw.indexOf('#');
  const p = hash >= 0 ? raw.slice(0, hash) : raw;
  let masked = false;
  const out = p
    .split('/')
    .map((seg) => {
      if (seg === '') return seg;
      const m = maskSegment(seg);
      masked ||= m.masked;
      return m.seg;
    })
    .join('/');
  return { path: out || '/', masked };
}

// Keeps exactly the 5 default utm keys (R2-01: no utm_* prefix match) + the site's registered query_allow keys.
// OWNKEY-API01: contract keys (^[a-z0-9_]{1,32}$) can be `__proto__` / `constructor`. Write them as own data
// properties (a plain `o[k] = v` hits the __proto__ setter and loses the value) and look them up with Object.hasOwn.
export function putOwn<T>(o: Record<string, T>, k: string, v: T): void {
  Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
}

export function sanitizeQuery(q: Record<string, string>, siteAllow: readonly string[]): { q: Record<string, string>; masked: boolean } {
  const allowed = new Set([...DEFAULT_QUERY_KEYS, ...siteAllow]);
  const out: Record<string, string> = {};
  let masked = false;
  for (const [k, v] of Object.entries(q)) {
    if (!allowed.has(k)) continue;
    if (NESTED.test(v) || VALUE_DROP.some((re) => re.test(v))) {
      masked = true;
      continue;
    }
    putOwn(out, k, v);
  }
  return { q: out, masked };
}

export function sanitizeRef(ref: string | null, siteOrigins: readonly string[]): string | null {
  if (!ref) return null;
  const own = new Set(siteOrigins.map((o) => new URL(o).hostname));
  return own.has(ref) ? null : ref;
}
