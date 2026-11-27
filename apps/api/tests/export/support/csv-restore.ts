// TEST-ONLY: parse a query_csv export (RFC 4180) and rebuild the `data` object from the ADR-017 columns, to prove the
// flattening is lossless. Never imported by src/ (product import is M5).
import { METRICS } from '@trackmaru/contracts/constants';
import type { ArrNode, ObjNode, Plan } from '../../../src/export/csv.ts';

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let i = 0;
  let quoted = false;
  while (i < text.length) {
    const ch = text[i]!;
    let step = 1;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        step = 2;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      step = 2;
    } else if (ch === '\r' || ch === '\n') throw new Error(`bare line break at ${i} outside quotes`);
    else cell += ch;
    i += step;
  }
  if (cell !== '' || row.length) throw new Error('missing final CRLF');
  return rows;
}

type Row = Record<string, string>;
const unguard = (s: string) => (s.startsWith("'") ? s.slice(1) : s);

function build(o: ObjNode, row: Row, byParent: Map<string, Row[]>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of o.children) {
    if (c.kind === 'scalar') {
      const v = row[c.col]!;
      const isNull = c.isNullCol ? row[c.isNullCol] === 'true' : c.nullable && v === '';
      out[c.name] = isNull ? null : c.type === 'string' ? unguard(v) : c.type === 'boolean' ? v === 'true' : Number(v);
    } else if (c.kind === 'ratio') {
      const dt = row[`${c.col}_den_type`]!;
      if (dt === '') {
        if (!c.nullable) throw new Error(`${c.col}: empty non-nullable ratio`);
        out[c.name] = null;
        continue;
      }
      const den = Number(row[`${c.col}_den`]);
      const rate = row[`${c.col}_rate`]!;
      out[c.name] = { num: Number(row[`${c.col}_num`]), den, den_type: dt, low_sample: den < METRICS.LOW_SAMPLE_DEN, rate: rate === '' ? null : Number(rate) };
    } else if (c.kind === 'object') {
      out[c.name] = c.presentCol && row[c.presentCol] === 'false' ? null : build(c, row, byParent);
    } else {
      out[c.name] = rowsOf(c, row, byParent);
    }
  }
  return out;
}

function rowsOf(a: ArrNode, parent: Row, byParent: Map<string, Row[]>): unknown[] | null {
  const n = parent[a.rowsCol]!;
  if (n === '') return null;
  const kids = (byParent.get(`${a.col}|${parent.key}`) ?? []).slice();
  if (kids.length !== Number(n)) throw new Error(`${a.col}: ${kids.length} rows, ${n} declared`);
  kids.forEach((k, i) => {
    const want = parent.key === '' ? String(i) : `${parent.key}.${i}`;
    if (k.key !== want) throw new Error(`${a.col}: key ${k.key}, expected ${want}`);
  });
  return kids.map((k) => build(a.item, k, byParent));
}

export function restore(plan: Plan, csv: string): unknown {
  const [header, ...rest] = parseCsv(csv);
  const rows = rest.map((r) => Object.fromEntries(header!.map((h, i) => [h, r[i] ?? ''])) as Row);
  const roots = rows.filter((r) => r.table === 'data');
  if (roots.length !== 1 || roots[0]!.key !== '' || roots[0]!.parent_key !== '') throw new Error('exactly one data row expected');
  const byParent = new Map<string, Row[]>();
  const seen = new Set<string>();
  for (const r of rows) {
    const id = `${r.table}|${r.key}`;
    if (seen.has(id)) throw new Error(`duplicate row ${id}`);
    seen.add(id);
    if (r.table === 'data') continue;
    const k = `${r.table}|${r.parent_key}`;
    byParent.set(k, [...(byParent.get(k) ?? []), r]);
  }
  return build(plan, roots[0]!, byParent);
}
