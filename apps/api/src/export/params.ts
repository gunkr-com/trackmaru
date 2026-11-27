// ExportRequest query parsing (export.schema.json r1d; ADR-017). Range rules are the query API's own
// (parseQueryParams: from ≤ to, max_range_days, valid dates), so both APIs answer the same 400 for the same range.
// r1d `path` (SitePath): required for query_csv + sections / transitions, forbidden in every other combination.
import { checkRawPath } from '../http/path-guard.ts';
import { errorFields, validator } from '../lib/contract.ts';
import { parseQueryParams } from '../query/params.ts';

export type CsvEndpoint = 'overview' | 'pages' | 'sources' | 'devices' | 'goal-metrics' | 'data-quality';
export type PageEndpoint = 'sections' | 'transitions';
export type ExportRequest =
  | { kind: 'events'; from: string; to: string }
  | { kind: 'config' }
  | { kind: 'query_csv'; endpoint: CsvEndpoint; from: string; to: string }
  | { kind: 'query_csv'; endpoint: PageEndpoint; from: string; to: string; path: string };
export type ParsedExport = { ok: true; value: ExportRequest } | { ok: false; fields: string[] };

const PAGE_ENDPOINTS = new Set(['sections', 'transitions']);

// AGY L4-B: `path` means exactly what the query API accepts as the pages/{key} SitePath — the raw guard's own
// checkRawPath on the same value as a key (decoded once; SitePath; no dot segment, '//', backslash or control
// character). The raw value must also be well-formed %-encoding, as the pages key must ('+' is a space in a query).
const KEY_PROBE = (key: string) => `/api/v1/sites/00000000-0000-4000-8000-000000000000/pages/${key}/sections`;
function samePagePath(rawQuery: string, decoded: string): boolean {
  for (const pair of rawQuery.split('&')) {
    const eq = pair.indexOf('=');
    if ([...new URLSearchParams(`${eq < 0 ? pair : pair.slice(0, eq)}=`).keys()][0] !== 'path') continue;
    try {
      if (decodeURIComponent((eq < 0 ? '' : pair.slice(eq + 1)).replace(/\+/g, ' ')) !== decoded) return false;
    } catch {
      return false;
    }
  }
  let key: string;
  try {
    key = encodeURIComponent(decoded);
  } catch {
    return false;
  }
  const r = checkRawPath(KEY_PROBE(key));
  return r.ok && r.pagePath === decoded;
}

// `rawQuery` is the request's raw query string (no '?'): the %-encoding of `path` is checked on it.
export function parseExportRequest(rawQuery: string): ParsedExport {
  const sp = new URLSearchParams(rawQuery);
  const obj: Record<string, string> = Object.create(null); // AGY L4-A: '__proto__' is a key like any other
  for (const k of new Set(sp.keys())) {
    const all = sp.getAll(k);
    if (all.length > 1) return { ok: false, fields: [`/${k}`] };
    obj[k] = all[0]!;
  }
  // The schema expresses the path rule with if/then/else, whose errors point at the object root; name the field here.
  const pathCase = obj.kind === 'query_csv' && obj.endpoint !== undefined && PAGE_ENDPOINTS.has(obj.endpoint);
  if (pathCase !== (obj.path !== undefined)) return { ok: false, fields: ['/path'] };
  const v = validator('export', 'ExportRequest');
  if (!v(obj)) return { ok: false, fields: errorFields(v.errors) };
  const { kind, endpoint, from, to, path } = obj as { kind: ExportRequest['kind']; endpoint?: string; from?: string; to?: string; path?: string };

  if (kind === 'config') {
    const extra = (['endpoint', 'from', 'to'] as const).filter((k) => obj[k] !== undefined);
    return extra.length ? { ok: false, fields: extra.map((k) => `/${k}`) } : { ok: true, value: { kind } };
  }
  if (kind === 'events' && endpoint !== undefined) return { ok: false, fields: ['/endpoint'] };
  if (kind === 'query_csv' && endpoint === undefined) return { ok: false, fields: ['/endpoint'] };
  const missing = (['from', 'to'] as const).filter((k) => obj[k] === undefined);
  if (missing.length) return { ok: false, fields: missing.map((k) => `/${k}`) };

  const range = parseQueryParams(new URLSearchParams({ from: from!, to: to! }), 'M2');
  if (!range.ok) return { ok: false, fields: range.fields };
  if (kind === 'events') return { ok: true, value: { kind, from: from!, to: to! } };
  if (pathCase && !samePagePath(rawQuery, path!)) return { ok: false, fields: ['/path'] };
  if (pathCase) return { ok: true, value: { kind, endpoint: endpoint as PageEndpoint, from: from!, to: to!, path: path! } };
  return { ok: true, value: { kind, endpoint: endpoint as CsvEndpoint, from: from!, to: to! } };
}
