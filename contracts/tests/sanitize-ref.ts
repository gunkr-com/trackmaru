// Reference implementation of the shared SDK + server sanitization rules (constants.json privacy.sanitize).
// TEST-ONLY: it exists to prove that the written rules are complete and unambiguous by executing
// cases/sanitize.json. Product modules implement the same rules themselves; they must not import this file.
import { readJson } from './helpers';

type K = {
  event: {
    query_allow_default: string[];
    query_max_keys: number;
    query_value_max: number;
    slug_pattern: string;
    slug_forbidden_digit_run: number;
    custom_attr_key_pattern: string;
    custom_max_attrs: number;
  };
  privacy: {
    forbidden_custom_prop_keys: string[];
    forbidden_key_segment_pattern: string;
    forbidden_query_key_segment_pattern: string;
    value_drop_rules: Record<string, string>;
    sanitize: {
      query_key_pattern: string;
      query_allow_max: number;
      nested_encoding_pattern: string;
      path_segment_rules: { token: string; pattern: string }[];
      path_decode_failure_token: string;
    };
  };
};

const C = readJson<K>('constants.json');
// Fallbacks only keep this module importable when the constants are absent (red phase); every case then fails.
const S = C.privacy.sanitize ?? { query_key_pattern: '(?!)', query_allow_max: 0, nested_encoding_pattern: '(?!)', path_segment_rules: [], path_decode_failure_token: '' };
const re = (src: string) => new RegExp(src); // no flags, partial match via .test()
const NESTED = re(S.nested_encoding_pattern);
const DROP = Object.entries(C.privacy.value_drop_rules)
  .filter(([k]) => k !== '$comment')
  .map(([, v]) => re(v));
const SEG = S.path_segment_rules.map((r) => ({ token: r.token, re: re(r.pattern) }));
const QKEY = re(S.query_key_pattern);
const FORBIDDEN = new Set(C.privacy.forbidden_custom_prop_keys);
const FORBIDDEN_Q_SEG = re(C.privacy.forbidden_query_key_segment_pattern);
const FORBIDDEN_SEG = re(C.privacy.forbidden_key_segment_pattern);
const ATTR_KEY = re(C.event.custom_attr_key_pattern);
const SLUG = re(C.event.slug_pattern);
const SLUG_DIGITS = new RegExp(`[0-9]{${C.event.slug_forbidden_digit_run},}`);

function decodeOnce(s: string, form: boolean): string | null {
  try {
    return decodeURIComponent(form ? s.replace(/\+/g, ' ') : s);
  } catch {
    return null;
  }
}

/** raw path (percent-encoded) → normalized path. Same function for SDK path, SDK dpath and server re-mask. */
export function maskPath(raw: string): { path: string; masked: boolean } {
  let masked = false;
  const out = raw.split('/').map((seg, i) => {
    if (i === 0 || seg === '') return seg;
    const d = decodeOnce(seg, false);
    if (d === null || NESTED.test(d)) {
      masked = true;
      return S.path_decode_failure_token;
    }
    for (const r of SEG) {
      if (r.re.test(d)) {
        masked = true;
        return r.token;
      }
    }
    return seg; // unmasked segments keep their raw (percent-encoded) text
  });
  return { path: out.join('/'), masked };
}

/** data-query-allow attribute → effective extra keys (forbidden or malformed keys ignored). */
export function parseQueryAllow(attr: string): string[] {
  const out: string[] = [];
  for (const k of attr.split(',').map((x) => x.trim())) {
    if (!QKEY.test(k) || FORBIDDEN.has(k) || FORBIDDEN_Q_SEG.test(k) || out.includes(k)) continue;
    out.push(k);
  }
  return out.slice(0, S.query_allow_max);
}

export function sdkUrl(url: string, cfg: { query_allow?: string; hash_routing?: boolean }): { path: string; q: Record<string, string> } {
  const u = new URL(url);
  let path = u.pathname;
  if (cfg.hash_routing && u.hash.startsWith('#/')) {
    const frag = u.hash.slice(1);
    const cut = frag.search(/[?&=]/);
    path = path.replace(/\/+$/, '') + (cut === -1 ? frag : frag.slice(0, cut));
  }
  const allow = new Set([...C.event.query_allow_default, ...parseQueryAllow(cfg.query_allow ?? '')]);
  const q: Record<string, string> = {};
  const seen = new Set<string>();
  const search = u.search.startsWith('?') ? u.search.slice(1) : u.search;
  for (const pair of search ? search.split('&') : []) {
    if (!pair) continue;
    const i = pair.indexOf('=');
    const k = decodeOnce(i === -1 ? pair : pair.slice(0, i), true);
    const v = decodeOnce(i === -1 ? '' : pair.slice(i + 1), true);
    if (k === null) continue;
    if (seen.has(k)) continue; // first occurrence decides
    seen.add(k);
    if (!allow.has(k) || v === null) continue;
    if (NESTED.test(v) || v.length > C.event.query_value_max || DROP.some((r) => r.test(v))) continue;
    if (Object.keys(q).length >= C.event.query_max_keys) break;
    q[k] = v;
  }
  return { path: maskPath(path).path, q };
}

export function sdkDpath(href: string): string {
  return maskPath(new URL(href).pathname).path;
}

export function sdkAttrs(attrs: Record<string, unknown>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (Object.keys(out).length >= C.event.custom_max_attrs) break;
    if (!ATTR_KEY.test(k) || FORBIDDEN.has(k) || FORBIDDEN_SEG.test(k)) continue;
    if (typeof v === 'string') {
      if (!SLUG.test(v) || SLUG_DIGITS.test(v)) continue;
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) continue;
    } else if (typeof v !== 'boolean') continue;
    out[k] = v;
  }
  return out;
}

/** Server: q arrives as decoded JSON strings. Never decode again. */
export function serverQ(q: Record<string, string>, siteAllow: string[]): { q: Record<string, string>; masked: boolean } {
  const allow = new Set([...C.event.query_allow_default, ...siteAllow]);
  const out: Record<string, string> = {};
  let masked = false;
  for (const [k, v] of Object.entries(q)) {
    if (!allow.has(k)) continue;
    if (NESTED.test(v) || DROP.some((r) => r.test(v))) {
      masked = true;
      continue;
    }
    out[k] = v;
  }
  return { q: out, masked };
}
