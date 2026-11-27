// Unit: query_csv flattening (export.md; ADR-017 = interpretation E5b r2). Restoring the CSV back to the object is
// test-only (tests/export/support/csv-restore.ts) and proves the format is lossless for the cases the parent listed.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseCsv, restore } from '../../tests/export/support/csv-restore.ts';
import { validator } from '../lib/contract.ts';
import { CSV_ENDPOINTS, csvFor, guard, headerOf, planFor, planFromSchema, toCsv } from './csv.ts';

const RATIO = { $ref: 'urn:trackmaru:contracts:v1:common.schema.json#/$defs/NullableRatio' };
const r = (num: number, den: number, den_type = 'session') => ({ num, den, den_type, low_sample: den < 30, rate: den === 0 ? null : num / den });

describe('header (schema-driven, deterministic)', () => {
  it('CSV_ENDPOINTS = every ExportRequest endpoint (r1d: sections / transitions included)', () => {
    const schema = validator('export', 'ExportRequest').schema as { properties: { endpoint: { enum: string[] } } };
    expect([...CSV_ENDPOINTS].sort()).toEqual([...schema.properties.endpoint.enum].sort());
  });
  it('every csv endpoint: fixed columns first, names unique, same header whatever the data', () => {
    for (const ep of CSV_ENDPOINTS) {
      const h = headerOf(planFor(ep));
      expect(h.slice(0, 3), ep).toEqual(['table', 'key', 'parent_key']);
      expect(new Set(h).size, ep).toBe(h.length);
    }
  });
  it('overview / pages / sources / goal-metrics columns follow ADR-017 naming', () => {
    const ov = headerOf(planFor('overview'));
    expect(ov).toEqual(expect.arrayContaining([
      'session_basis.sessions', 'session_basis.bounce_num', 'session_basis.bounce_den', 'session_basis.bounce_den_type', 'session_basis.bounce_rate',
      'compare_present', 'compare.session_basis.engaged_num', 'series_rows', 'series.date', 'series_hourly_rows', 'series_hourly.label',
    ]));
    expect(ov).not.toContain('session_basis.bounce_low_sample'); // four Ratio columns only (low_sample = den < 30)
    expect(headerOf(planFor('pages'))).toEqual(expect.arrayContaining(['rows_rows', 'rows.path', 'rows.group', 'rows.group_is_null', 'rows.scroll.b100', 'total_rows']));
    expect(headerOf(planFor('sources')).filter((c) => c.endsWith('_is_null'))).toEqual(['utm.source_is_null', 'utm.medium_is_null', 'utm.campaign_is_null']);
    expect(headerOf(planFor('goal-metrics'))).toEqual(expect.arrayContaining(['goals_rows', 'goals.by_section_rows', 'goals.by_section.conversion_rate', 'goals.by_visited_page.path']));
  });
  it('the planner refuses what the format cannot express losslessly (scalar arrays, real unions)', () => {
    expect(() => planFromSchema({ type: 'object', properties: { a: { type: 'array', items: { type: 'string' } } } })).toThrow(/array/);
    expect(() => planFromSchema({ type: 'object', properties: { a: { anyOf: [{ type: 'string' }, { type: 'integer' }] } } })).toThrow(/union/);
  });
});

describe('rows and restore (parent conditions 1–4)', () => {
  const DEEP = planFromSchema({
    type: 'object', properties: {
      a: { type: 'array', items: { type: 'object', properties: {
        id: { type: 'string', minLength: 1 },
        b: { type: 'array', items: { type: 'object', properties: {
          c: { type: 'array', items: { type: 'object', properties: { n: { type: 'integer' } } } },
        } } },
      } } },
    },
  });
  it('1+2: depth 3 — (table, key) unique, parent_key names exactly one parent even when indexes repeat under different parents', () => {
    const data = { a: [{ id: 'x', b: [{ c: [{ n: 1 }, { n: 2 }] }] }, { id: 'y', b: [{ c: [{ n: 3 }] }, { c: [] }] }] };
    const rows = parseCsv(toCsv(DEEP, data));
    const body = rows.slice(1).map((x) => [x[0], x[1], x[2]]);
    expect(body).toEqual([
      ['data', '', ''], ['a', '0', ''], ['a.b', '0.0', '0'], ['a.b.c', '0.0.0', '0.0'], ['a.b.c', '0.0.1', '0.0'],
      ['a', '1', ''], ['a.b', '1.0', '1'], ['a.b.c', '1.0.0', '1.0'], ['a.b', '1.1', '1'],
    ]);
    const keys = body.map(([t, k]) => `${t}|${k}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(restore(DEEP, toCsv(DEEP, data))).toEqual(data);
  });
  it('3: empty array vs null array vs null object vs nullable string null / "" all come back exactly', () => {
    const plan = planFromSchema({
      type: 'object', properties: {
        list: { anyOf: [{ type: 'array', items: { type: 'object', properties: { v: { type: 'integer' } } } }, { type: 'null' }] },
        obj: { anyOf: [{ type: 'object', properties: { s: { type: ['string', 'null'] }, k: { type: 'integer' } } }, { type: 'null' }] },
        group: { type: ['string', 'null'], maxLength: 100 },
        flag: { type: 'boolean' },
      },
    });
    expect(headerOf(plan)).toEqual(['table', 'key', 'parent_key', 'list_rows', 'list.v', 'obj_present', 'obj.s', 'obj.s_is_null', 'obj.k', 'group', 'group_is_null', 'flag']);
    for (const data of [
      { list: [], obj: null, group: null, flag: false },
      { list: null, obj: { s: '', k: 0 }, group: '', flag: true },
      { list: [{ v: 7 }], obj: { s: null, k: 2 }, group: 'blog', flag: false },
    ]) expect(restore(plan, toCsv(plan, data))).toEqual(data);
  });
  it('4: Ratio is exactly four columns; rate restored from its own cell, den 0 → empty rate → null, low_sample = den < 30', () => {
    const plan = planFromSchema({ type: 'object', properties: { a: RATIO, b: RATIO, c: RATIO, d: RATIO } });
    const data = { a: r(1, 3), b: r(0, 0), c: null, d: r(30, 45) };
    const csv = toCsv(plan, data);
    expect(parseCsv(csv)[1]!.slice(3)).toEqual(['1', '3', 'session', '0.3333333333333333', '0', '0', 'session', '', '', '', '', '', '30', '45', 'session', '0.6666666666666666']);
    const back = restore(plan, csv) as typeof data;
    expect(back).toEqual(data);
    expect(back.d.low_sample).toBe(false);
    expect(back.a.rate).toBe(1 / 3); // exact, from the cell
  });
});

// Frozen r1d case table (contracts/cases/csv_protect.json, run by the contract tests too).
const CSV_PROTECT: { id: string; value: string; cell: string }[] = JSON.parse(
  readFileSync(fileURLToPath(import.meta.resolve('@trackmaru/contracts/cases/csv_protect.json')), 'utf8'),
).cases;

describe('formula guard (export.md r1d CSV 수식 보호)', () => {
  it('every case of cases/csv_protect.json: value → cell, and the reverse drops exactly one leading \'', () => {
    expect(CSV_PROTECT.length).toBeGreaterThanOrEqual(22);
    const plan = planFromSchema({ type: 'object', properties: { s: { type: 'string' } } });
    for (const c of CSV_PROTECT) {
      expect(guard(c.value), c.id).toBe(c.cell);
      expect(restore(plan, toCsv(plan, { s: c.value })), c.id).toEqual({ s: c.value });
    }
  });
  it('leading LF / TAB / CR / space / BOM before a formula char are protected (ADR-017 regression request)', () => {
    for (const s of ['\n=1', '\t+1', '\r-1', ' @x', '﻿=1', ' \n=1', '﻿ \t+1']) expect(guard(s), JSON.stringify(s)).toBe(`'${s}`);
  });
  it('numbers are never guarded (negative values stay numeric); guarded strings restore to the original', () => {
    const plan = planFromSchema({ type: 'object', properties: { n: { type: 'integer' }, s: { type: 'string' } } });
    for (const s of ['=HYPERLINK("x")', "'a", "''", '-', '\t=1']) {
      const csv = toCsv(plan, { n: -5, s });
      expect(parseCsv(csv)[1]![3]).toBe('-5');
      expect(restore(plan, csv)).toEqual({ n: -5, s });
    }
  });
});

describe('RFC 4180', () => {
  it('CRLF rows, header row first, quotes only when needed, embedded comma / quote / newline round-trip', () => {
    const plan = planFromSchema({ type: 'object', properties: { s: { type: 'string' } } });
    const csv = toCsv(plan, { s: 'a,"b"\r\nc' });
    expect(csv).toBe('table,key,parent_key,s\r\ndata,,,"a,""b""\r\nc"\r\n');
    expect(restore(plan, csv)).toEqual({ s: 'a,"b"\r\nc' });
  });
});

describe('csvFor', () => {
  it('flattens `data` only; meta goes to headers by the caller', () => {
    const csv = csvFor('devices', { device_type: [{ value: 'desktop', sessions: 3 }], browser: [], os: [], viewport: [] });
    expect(parseCsv(csv)[0]).toEqual(['table', 'key', 'parent_key', 'device_type_rows', 'device_type.value', 'device_type.sessions',
      'browser_rows', 'browser.value', 'browser.sessions', 'os_rows', 'os.value', 'os.sessions', 'viewport_rows', 'viewport.value', 'viewport.sessions']);
    expect(parseCsv(csv).slice(1)).toEqual([
      ['data', '', '', '1', '', '', '0', '', '', '0', '', '', '0', '', ''],
      ['device_type', '0', '', '', 'desktop', '3', '', '', '', '', '', '', '', '', ''],
    ]);
  });
});
