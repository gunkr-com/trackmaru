// kind=query_csv flattening (export.md; ADR-017 = interpretation E5b r2). The column set comes from the endpoint's
// response schema, never from the data, so an endpoint always has the same header.
// - Fixed columns `table`, `key`, `parent_key`. `data` is one row (table `data`, key ''); every array of objects is a
//   table named by its dotted path (`goals.by_section`), one row per element, key = ancestor indexes joined by '.'.
// - Leaf columns = dotted path from `data`. Ratio = <name>_num/_den/_den_type/_rate (den 0 → empty rate);
//   low_sample is den < LOW_SAMPLE_DEN. Arrays add <path>_rows (length; empty when null) on the parent row; nullable
//   objects add <path>_present; nullable strings that may also be "" add <path>_is_null.
// - String cells matching the formula trigger (see guard) get one leading ' (OWASP CSV injection; reversible). Numbers never.
// - RFC 4180: CRLF, quotes only when a cell has a comma, quote, CR or LF.
import { validator } from '../lib/contract.ts';

type ScalarType = 'integer' | 'number' | 'boolean' | 'string';
interface ScalarNode { kind: 'scalar'; name: string; col: string; type: ScalarType; nullable: boolean; isNullCol?: string }
interface RatioNode { kind: 'ratio'; name: string; col: string; nullable: boolean }
export interface ObjNode { kind: 'object'; name: string; col: string; nullable: boolean; presentCol?: string; children: PlanNode[] }
export interface ArrNode { kind: 'array'; name: string; col: string; nullable: boolean; rowsCol: string; item: ObjNode }
export type PlanNode = ScalarNode | RatioNode | ObjNode | ArrNode;
export type Plan = ObjNode;

type Schema = Record<string, unknown>;
const RATIO_KEYS = ['num', 'den', 'den_type', 'low_sample', 'rate'];
export const RATIO_SUFFIXES = ['_num', '_den', '_den_type', '_rate'] as const;

function deref(ref: string, file: string): { schema: Schema; file: string } {
  const m = /^(?:urn:trackmaru:contracts:v1:([a-z-]+)\.schema\.json)?#\/\$defs\/([A-Za-z0-9]+)$/.exec(ref);
  if (!m) throw new Error(`csv plan: unsupported $ref ${ref}`);
  const f = m[1] ?? file;
  return { schema: validator(f, m[2]!).schema as Schema, file: f };
}

// Follow $ref and single-branch nullable unions down to one concrete schema.
function concrete(node: Schema, file: string, where: string): { s: Schema; file: string; nullable: boolean } {
  let s = node;
  let f = file;
  let nullable = false;
  for (;;) {
    if (typeof s.$ref === 'string') {
      ({ schema: s, file: f } = deref(s.$ref, f));
      continue;
    }
    const alts = (s.anyOf ?? s.oneOf) as Schema[] | undefined;
    if (alts) {
      const real = alts.filter((a) => a.type !== 'null');
      if (real.length !== 1) throw new Error(`csv plan: union at ${where || 'data'}`);
      nullable ||= real.length < alts.length;
      s = real[0]!;
      continue;
    }
    return { s, file: f, nullable: nullable || (Array.isArray(s.type) && s.type.includes('null')) };
  }
}

function baseType(s: Schema, where: string): 'object' | 'array' | ScalarType | 'ratio' {
  const types = (Array.isArray(s.type) ? s.type : s.type === undefined ? [] : [s.type]).filter((t) => t !== 'null') as string[];
  if (types.length > 1) throw new Error(`csv plan: union type at ${where}`);
  const t = types[0];
  const props = s.properties as Schema | undefined;
  if (props && RATIO_KEYS.every((k) => k in props) && Object.keys(props).length === RATIO_KEYS.length) return 'ratio';
  if (t === 'object' || (!t && props)) return 'object';
  if (t === 'array') return 'array';
  if (t === 'integer' || t === 'number' || t === 'boolean' || t === 'string') return t;
  if (!t && (Array.isArray(s.enum) || typeof s.const === 'string' || typeof s.pattern === 'string' || typeof s.format === 'string')) return 'string';
  throw new Error(`csv plan: unsupported schema at ${where}`);
}

function canBeEmpty(s: Schema): boolean {
  if (typeof s.minLength === 'number' && s.minLength >= 1) return false;
  if (Array.isArray(s.enum)) return s.enum.includes('');
  if ('const' in s) return s.const === '';
  if (typeof s.format === 'string') return false;
  if (typeof s.pattern === 'string') return new RegExp(s.pattern, 'u').test('');
  return true;
}

const join = (prefix: string, name: string) => (prefix ? `${prefix}.${name}` : name);

function objectNode(s: Schema, file: string, name: string, col: string, nullable: boolean): ObjNode {
  const children: PlanNode[] = [];
  for (const [prop, raw] of Object.entries((s.properties ?? {}) as Record<string, Schema>)) {
    const at = join(col, prop);
    const c = concrete(raw, file, at);
    const bt = baseType(c.s, at);
    if (bt === 'ratio') children.push({ kind: 'ratio', name: prop, col: at, nullable: c.nullable });
    else if (bt === 'object') children.push(objectNode(c.s, c.file, prop, at, c.nullable));
    else if (bt === 'array') {
      const it = concrete(c.s.items as Schema, c.file, `${at}[]`);
      if (baseType(it.s, `${at}[]`) !== 'object' || it.nullable) throw new Error(`csv plan: array of non-objects at ${at}`);
      children.push({ kind: 'array', name: prop, col: at, nullable: c.nullable, rowsCol: `${at}_rows`, item: objectNode(it.s, it.file, prop, at, false) });
    } else {
      const n: ScalarNode = { kind: 'scalar', name: prop, col: at, type: bt, nullable: c.nullable };
      if (c.nullable && bt === 'string' && canBeEmpty(c.s)) n.isNullCol = `${at}_is_null`;
      children.push(n);
    }
  }
  const o: ObjNode = { kind: 'object', name, col, nullable, children };
  if (nullable) o.presentCol = `${col}_present`;
  return o;
}

function columnsOf(o: ObjNode, out: string[]): string[] {
  if (o.presentCol) out.push(o.presentCol);
  for (const c of o.children) {
    if (c.kind === 'scalar') out.push(c.col, ...(c.isNullCol ? [c.isNullCol] : []));
    else if (c.kind === 'ratio') out.push(...RATIO_SUFFIXES.map((x) => c.col + x));
    else if (c.kind === 'object') columnsOf(c, out);
    else out.push(c.rowsCol, ...columnsOf(c.item, []));
  }
  return out;
}

export function headerOf(plan: Plan): string[] {
  return ['table', 'key', 'parent_key', ...columnsOf(plan, [])];
}

export function planFromSchema(schema: Schema, file = 'query-api'): Plan {
  const c = concrete(schema, file, '');
  if (baseType(c.s, 'data') !== 'object') throw new Error('csv plan: data must be an object');
  const plan = objectNode(c.s, c.file, '', '', false);
  const h = headerOf(plan);
  const dup = h.find((x, i) => h.indexOf(x) !== i);
  if (dup) throw new Error(`csv plan: duplicate column ${dup}`);
  return plan;
}

const DEFS = {
  overview: 'OverviewData', pages: 'PagesData', sources: 'SourcesData', devices: 'DevicesData', 'goal-metrics': 'GoalMetricsData',
  'data-quality': 'DataQualityData', sections: 'SectionsData', transitions: 'TransitionsData',
} as const;
export const CSV_ENDPOINTS = ['overview', 'pages', 'sections', 'transitions', 'sources', 'devices', 'goal-metrics', 'data-quality'] as const;
const plans = new Map<string, Plan>();
export function planFor(endpoint: keyof typeof DEFS): Plan {
  let p = plans.get(endpoint);
  if (!p) plans.set(endpoint, (p = planFromSchema({ $ref: `#/$defs/${DEFS[endpoint]}` })));
  return p;
}

// export.md r1d CSV 수식 보호 (cases/csv_protect.json): a formula char, TAB/CR/LF or ' first, or space/BOM then only
// whitespace/BOM then a formula char.
const FORMULA = /^(?:[=+\-@\t\r\n']|[ ﻿][ \t\r\n﻿]*[=+\-@])/u;
export function guard(s: string): string {
  return FORMULA.test(s) ? `'${s}` : s;
}

type Cells = Map<string, string>;
type Json = Record<string, unknown>;

function scalarCell(n: ScalarNode, v: unknown): string {
  if (v === null) return '';
  if (n.type === 'string' && typeof v === 'string') return guard(v);
  if (n.type === 'boolean' && typeof v === 'boolean') return v ? 'true' : 'false';
  if ((n.type === 'integer' || n.type === 'number') && typeof v === 'number' && Number.isFinite(v)) return String(v);
  throw new Error(`csv: ${n.col} is not a ${n.type}`);
}

function present(col: string, v: unknown, nullable: boolean): boolean {
  if (v === undefined) throw new Error(`csv: ${col} missing`);
  if (v === null && !nullable) throw new Error(`csv: ${col} is null`);
  return v !== null;
}

function fill(o: ObjNode, v: Json, cells: Cells, kids: { a: ArrNode; list: Json[] }[]): void {
  for (const c of o.children) {
    const x = v[c.name];
    const has = present(c.col, x, c.nullable);
    if (c.kind === 'scalar') {
      cells.set(c.col, scalarCell(c, has ? x : null));
      if (c.isNullCol) cells.set(c.isNullCol, has ? 'false' : 'true');
    } else if (c.kind === 'ratio') {
      if (!has) continue;
      const q = x as { num: number; den: number; den_type: string; rate: number | null };
      cells.set(`${c.col}_num`, String(q.num)).set(`${c.col}_den`, String(q.den)).set(`${c.col}_den_type`, q.den_type);
      cells.set(`${c.col}_rate`, q.rate === null ? '' : String(q.rate));
    } else if (c.kind === 'object') {
      if (c.presentCol) cells.set(c.presentCol, has ? 'true' : 'false');
      if (has) fill(c, x as Json, cells, kids);
    } else {
      cells.set(c.rowsCol, has ? String((x as unknown[]).length) : '');
      if (has) kids.push({ a: c, list: x as Json[] });
    }
  }
}

function emit(header: string[], table: string, key: string, parent: string, o: ObjNode, v: Json, out: string[][]): void {
  const cells: Cells = new Map([['table', table], ['key', key], ['parent_key', parent]]);
  const kids: { a: ArrNode; list: Json[] }[] = [];
  fill(o, v, cells, kids);
  out.push(header.map((h) => cells.get(h) ?? ''));
  for (const { a, list } of kids) list.forEach((el, i) => emit(header, a.col, key === '' ? String(i) : `${key}.${i}`, key, a.item, el, out));
}

const cell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export function toCsv(plan: Plan, data: unknown): string {
  const header = headerOf(plan);
  const rows: string[][] = [header];
  emit(header, 'data', '', '', plan, data as Json, rows);
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function csvFor(endpoint: (typeof CSV_ENDPOINTS)[number], data: unknown): string {
  return toCsv(planFor(endpoint), data);
}
