// QueryParams parsing (query-api 공통, query-api.schema.json#/$defs/QueryParams).
import { QUERY } from '@trackmaru/contracts/constants';
import { errorFields, validator } from '../lib/contract.ts';
import type { Stage } from '../types.ts';

export interface Params {
  from: string;
  to: string;
  interval: 'day' | 'hour';
  compare: 'previous' | null;
  limit?: number;
  top?: number;
  // M2 only (ADR-015 Q1). Absent on an M1 app, where any filter parameter is a 400.
  filters?: { path_group: string | null; source: string | null; device: string | null };
}

export type Parsed = { ok: true; value: Params } | { ok: false; fields: string[]; message?: string };

const M1_UNAVAILABLE_FILTERS = ['path_group', 'source', 'device'];
const DAY = 86_400_000;
const days = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY + 1;

export function parseQueryParams(sp: URLSearchParams, stage: Stage = 'M1'): Parsed {
  const obj: Record<string, unknown> = {};
  for (const k of new Set(sp.keys())) {
    const all = sp.getAll(k);
    if (all.length > 1) return { ok: false, fields: [`/${k}`] };
    obj[k] = k === 'limit' || k === 'top' ? (/^\d+$/.test(all[0]!) ? Number(all[0]) : all[0]) : all[0];
  }
  const v = validator('query-api', 'QueryParams');
  if (!v(obj)) return { ok: false, fields: errorFields(v.errors) };
  const p = obj as { from: string; to: string; interval?: 'day' | 'hour'; compare?: 'previous'; limit?: number; top?: number; path_group?: string; source?: string; device?: string };
  const span = days(p.from, p.to);
  if (!Number.isFinite(span) || span < 1) return { ok: false, fields: ['/to'] };
  if (span > QUERY.max_range_days) return { ok: false, fields: ['/to'] };
  if (p.interval === 'hour' && span > 7) return { ok: false, fields: ['/interval'] };
  const filters = M1_UNAVAILABLE_FILTERS.filter((f) => f in obj);
  if (stage === 'M1' && filters.length) return { ok: false, fields: filters.map((f) => `/${f}`), message: 'filters are not available at stage M1' };
  const value: Params = { from: p.from, to: p.to, interval: p.interval ?? 'day', compare: p.compare ?? null };
  if (p.limit !== undefined) value.limit = p.limit;
  if (p.top !== undefined) value.top = p.top;
  if (stage === 'M2') value.filters = { path_group: p.path_group ?? null, source: p.source ?? null, device: p.device ?? null };
  return { ok: true, value };
}
