// RC1 r1d regression tests (M3-09 export, architect 2026-11-14; ADR-017, privacy M3P-01).
// E5c: ExportRequest.path (SitePath) is required for endpoint sections|transitions and forbidden otherwise.
// M3P-01: CSV formula protection (string cells only, reversible) and the three common export response headers.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTRACTS_DIR, check, readJson } from './helpers';
import { csvProtect, csvUnprotect } from './csv-ref';

const md = (f: string) => readFileSync(join(CONTRACTS_DIR, f), 'utf8');
const req = (o: Record<string, unknown>) => check('export.schema.json', 'ExportRequest', o);
const R = { from: '2026-11-01', to: '2026-11-30' };

describe('E5c: ExportRequest.path', () => {
  it('sections and transitions require path', () => {
    for (const endpoint of ['sections', 'transitions']) {
      expect(req({ kind: 'query_csv', endpoint, ...R, path: '/projects' })).toEqual([]);
      expect(req({ kind: 'query_csv', endpoint, ...R }).length).toBeGreaterThan(0);
    }
  });

  it('path is forbidden for the other six endpoints and for events/config', () => {
    for (const endpoint of ['overview', 'pages', 'sources', 'devices', 'goal-metrics', 'data-quality']) {
      expect(req({ kind: 'query_csv', endpoint, ...R })).toEqual([]);
      expect(req({ kind: 'query_csv', endpoint, ...R, path: '/projects' }).length).toBeGreaterThan(0);
    }
    expect(req({ kind: 'events', ...R, path: '/projects' }).length).toBeGreaterThan(0);
    expect(req({ kind: 'config', path: '/projects' }).length).toBeGreaterThan(0);
  });

  it('path is forbidden for events/config even together with endpoint sections|transitions (parent counterexample r2)', () => {
    for (const endpoint of ['sections', 'transitions']) {
      expect(req({ kind: 'events', endpoint, ...R, path: '/projects' }).length).toBeGreaterThan(0);
      expect(req({ kind: 'config', endpoint, path: '/projects' }).length).toBeGreaterThan(0);
    }
  });

  it('existing combinations without path keep their pre-r1d schema result (E2 rules stay descriptive)', () => {
    for (const endpoint of ['sections', 'transitions']) {
      expect(req({ kind: 'events', endpoint, ...R })).toEqual([]);
      expect(req({ kind: 'config', endpoint })).toEqual([]);
    }
    expect(req({ kind: 'config' })).toEqual([]);
    expect(req({ kind: 'events', ...R })).toEqual([]);
  });

  it('path is a SitePath (leading slash, no query, fragment or whitespace)', () => {
    for (const bad of ['projects', '/a?b=1', '/a#x', '/a b', '', '/' + 'x'.repeat(512)]) {
      expect(req({ kind: 'query_csv', endpoint: 'sections', ...R, path: bad }).length).toBeGreaterThan(0);
    }
    expect(req({ kind: 'query_csv', endpoint: 'transitions', ...R, path: '/' })).toEqual([]);
  });

  it('export.md documents path and the single-path endpoint mapping', () => {
    const t = md('export.md');
    expect(t).toContain('`path`');
    expect(t).toContain('pages/{path}/sections');
    expect(t).toContain('pages/{path}/transitions');
  });
});

describe('M3P-01: CSV formula protection', () => {
  type Case = { id: string; value: string; cell: string };
  const cases = readJson<{ cases: Case[] }>('cases/csv_protect.json').cases;

  it('cases/csv_protect.json matches fixture.schema.json#/$defs/CsvProtectCases', () => {
    expect(check('fixture.schema.json', 'CsvProtectCases', readJson('cases/csv_protect.json'))).toEqual([]);
  });

  it('covers every trigger and the leading-whitespace/BOM regressions', () => {
    const v = cases.map((c) => c.value);
    for (const first of ['=', '+', '-', '@', '\t', '\r', '\n', "'"]) expect(v.some((x) => x.startsWith(first))).toBe(true);
    for (const lead of [' =', '﻿=', ' \t@', '\n+']) expect(v.some((x) => x.startsWith(lead))).toBe(true);
    expect(v).toContain(' plain');
    expect(v).toContain('﻿plain');
    expect(v).toContain('');
  });

  it.each(cases)('$id', (c) => {
    expect(csvProtect(c.value)).toBe(c.cell);
    expect(csvUnprotect(c.cell)).toBe(c.value);
  });

  it('protection is reversible for every case and never changes an unprotected value', () => {
    for (const c of cases) {
      if (c.cell !== c.value) expect(c.cell).toBe(`'${c.value}`);
    }
  });

  it('export.md states the rule, string-only scope and the numeric-equality exception', () => {
    const t = md('export.md');
    expect(t).toContain('수식');
    expect(t).toContain('문자열');
    expect(t).toContain('숫자');
    expect(t).toContain('cases/csv_protect.json');
  });
});

describe('M3P-01: common export response headers', () => {
  it('export.md lists attachment, no-store and nosniff for every kind', () => {
    const t = md('export.md');
    for (const h of ['Content-Disposition: attachment', 'Cache-Control: no-store', 'X-Content-Type-Options: nosniff']) expect(t).toContain(h);
  });
});

describe('r1d did not change the export format', () => {
  // r1d also pinned contract_version 1, metrics_version 1 and VERSION 1. Those were the values at r1d; r2 moved the
  // contract major and metrics_version to 2 on purpose, and tests/r2.test.ts pins the current values. What r1d
  // decided and still holds is the export record layout.
  it('export format_version is still 1', () => {
    const h = readJson<any>('export.schema.json').$defs.ExportHeader.properties.format_version;
    expect(h.const).toBe(1);
  });
});
