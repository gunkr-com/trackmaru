// r2 (2026-11-15): contract major 2 and metrics_version 2. MET-16 is reported for one known scroll-sampling cohort,
// the previous envelope major is still accepted, and four different version numbers are kept apart
// (docs/ADR.md ADR-018, _workspace/implementation/sdk-sampling-compat-design.md).
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTRACTS_DIR, ID_PREFIX, check, listJson, readJson, schemaFiles } from './helpers';

const K = readJson<any>('constants.json');
const md = (f: string) => readFileSync(join(CONTRACTS_DIR, f), 'utf8');
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const defs = (f: string) => readJson<any>(f).$defs;

describe('r2 versions: four numbers with four meanings', () => {
  it('contract major 2, metrics_version 2, export format_version still 1', () => {
    expect(readFileSync(join(CONTRACTS_DIR, 'VERSION'), 'utf8').trim()).toBe('2');
    expect(K.contract_version).toBe(2);
    expect(K.metrics_version).toBe(2);
    expect(defs('export.schema.json').ExportHeader.properties.format_version.const).toBe(1);
  });
  it('current responses and export headers state contract 2', () => {
    expect(defs('query-api.schema.json').QueryMeta.properties.contract.const).toBe(2);
    expect(defs('export.schema.json').ExportHeader.properties.contract.const).toBe(2);
  });
  it('a response or header that still says contract 1 is rejected', () => {
    const pages = clone(readJson<any>('examples/query/PagesResponse.json'));
    pages.meta.contract = 1;
    expect(check('query-api.schema.json', 'PagesResponse', pages).length).toBeGreaterThan(0);
    const header = clone(readJson<any>('examples/export/ExportHeader.json'));
    header.contract = 1;
    expect(check('export.schema.json', 'ExportHeader', header).length).toBeGreaterThan(0);
  });
  it('every valid query example and the export header example carry contract 2 and metrics_version 2', () => {
    for (const f of listJson('examples/query').filter((n) => /Response(\.[a-z0-9-]+)?\.json$/.test(n) && !n.endsWith('.invalid.json'))) {
      const m = readJson<any>(`examples/query/${f}`).meta;
      expect([m.contract, m.metrics_version], f).toEqual([2, 2]);
    }
    const h = readJson<any>('examples/export/ExportHeader.json');
    expect([h.format_version, h.contract, h.metrics_version]).toEqual([1, 2, 2]);
  });
  it('a stored row keeps the major it was received with: ExportEventRow accepts contract_version 1 and 2', () => {
    const row = readJson<any>('examples/export/ExportEventRow.json');
    for (const [v, sdk] of [[1, '0.1.0'], [2, '0.2.0'], [1, '0.2.0'], [2, '0.1.0']] as const)
      expect(check('export.schema.json', 'ExportEventRow', { ...row, contract_version: v, sdk_version: sdk }), `${v} ${sdk}`).toEqual([]);
    expect(check('export.schema.json', 'ExportEventRow', { ...row, contract_version: 0 }).length).toBeGreaterThan(0);
  });
});

describe('r2 intake: envelope majors 1 and 2, unchanged event shapes', () => {
  const batch = () => clone(readJson<any>('examples/ingest/IngestBatch.json'));
  it.each([1, 2])('v = %i is accepted', (v) => {
    expect(check('ingest-api.schema.json', 'IngestBatch', { ...batch(), v })).toEqual([]);
  });
  it.each([0, 3, '2', '1', 1.5, null, true])('v = %j is rejected', (v) => {
    expect(check('ingest-api.schema.json', 'IngestBatch', { ...batch(), v }).length).toBeGreaterThan(0);
  });
  it('a missing v is rejected', () => {
    const b = batch();
    delete b.v;
    expect(check('ingest-api.schema.json', 'IngestBatch', b).length).toBeGreaterThan(0);
  });
  it('constants list the accepted majors: the current one and exactly one previous', () => {
    expect(K.ingest.accepted_contract_versions).toEqual([1, 2]);
    expect(defs('ingest-api.schema.json').IngestBatch.properties.v.enum).toEqual(K.ingest.accepted_contract_versions);
    expect(K.ingest.accepted_contract_versions).toEqual([K.contract_version - 1, K.contract_version]);
  });
  it('examples: the current SDK batch is v 2 / 0.2.0 and a previous-major batch is kept as a valid example', () => {
    const cur = readJson<any>('examples/ingest/IngestBatch.json');
    expect([cur.v, cur.sdk]).toEqual([2, '0.2.0']);
    expect(listJson('examples/ingest')).toContain('IngestBatch.v1.json');
    const old = readJson<any>('examples/ingest/IngestBatch.v1.json');
    expect([old.v, old.sdk]).toEqual([1, '0.1.0']);
    expect(listJson('examples/ingest')).toContain('IngestBatch.v3.invalid.json');
  });
  it('no new wire field: the envelope and the engagement props have exactly the r1 keys', () => {
    expect(Object.keys(defs('ingest-api.schema.json').IngestBatch.properties).sort()).toEqual(['events', 'k', 'sdk', 'sent_at', 'v']);
    const eng = Object.values<any>(defs('events.schema.json')).find((d) => d.properties?.scroll_pct);
    expect(Object.keys(eng.properties).sort()).toEqual(['active_ms', 'final', 'scroll_pct', 'sections', 'visible_ms']);
    expect(eng.properties.scroll_pct).toEqual({ type: 'integer', minimum: 0, maximum: 100 });
  });
});

describe('r2 stable names: URN, API path and script path name the family, not the negotiated major', () => {
  it('schema ids, the collect path and the script path are not renamed', () => {
    for (const f of schemaFiles()) expect(readJson<any>(f).$id).toBe(`${ID_PREFIX}${f}`);
    expect(ID_PREFIX).toBe('urn:trackmaru:contracts:v1:');
    expect(K.ingest.path).toBe('/api/v1/collect');
    expect(K.sdk.major_path).toBe('/s/v1/tm.js');
  });
  it('README states it', () => {
    const t = md('README.md');
    expect(t).toContain('urn:trackmaru:contracts:v1:');
    expect(t).toMatch(/계열/);
    expect(t).toMatch(/협상된 계약 major가 아니다/);
  });
});

describe('r2 scroll sampling registry (constants)', () => {
  it('SCROLL_SAMPLE_MS is 100', () => {
    expect(K.metrics.SCROLL_SAMPLE_MS).toBe(100);
  });
  it('exact registry: 0.1.0 → 1, 0.2.0 → 2, reported 2, nothing else', () => {
    expect(K.scroll_sampling).toEqual({ reported: 2, by_sdk_version: { '0.1.0': 1, '0.2.0': 2 } });
    expect(Object.values(K.scroll_sampling.by_sdk_version)).toContain(K.scroll_sampling.reported);
  });
  it('every registered version is a legal IngestBatch.sdk value; the dev value is not registered', () => {
    const re = new RegExp(defs('ingest-api.schema.json').IngestBatch.properties.sdk.pattern);
    for (const v of Object.keys(K.scroll_sampling.by_sdk_version)) expect(v).toMatch(re);
    expect(Object.hasOwn(K.scroll_sampling.by_sdk_version, '0.0.0-dev')).toBe(false);
  });
});

describe('r2 PageRow: MET-16 for one known cohort, exclusions on the row', () => {
  const row = () => clone(readJson<any>('examples/query/PagesResponse.json').data.rows[0]);
  const invariant = (r: any) => r.scroll.den + r.scroll_excluded.sampling_1 + r.scroll_excluded.unknown === r.engagement_coverage.num;

  it('schema: both keys required, identity fixed to the reported sampling, exclusions closed', () => {
    const P = defs('query-api.schema.json').PageRow;
    expect(P.required).toEqual(expect.arrayContaining(['scroll', 'scroll_sampling', 'scroll_excluded']));
    expect(P.properties.scroll_sampling.const).toBe(K.scroll_sampling.reported);
    expect(P.properties.scroll_excluded.additionalProperties).toBe(false);
    expect(P.properties.scroll_excluded.required).toEqual(['sampling_1', 'unknown']);
  });
  it('the example row is valid and each broken variant is rejected', () => {
    expect(check('query-api.schema.json', 'PageRow', row())).toEqual([]);
    const broken: Array<[string, (r: any) => void]> = [
      ['no scroll_sampling', (r) => delete r.scroll_sampling],
      ['no scroll_excluded', (r) => delete r.scroll_excluded],
      ['scroll_sampling 1', (r) => (r.scroll_sampling = 1)],
      ['scroll_sampling "2"', (r) => (r.scroll_sampling = '2')],
      ['negative unknown', (r) => (r.scroll_excluded.unknown = -1)],
      ['fractional sampling_1', (r) => (r.scroll_excluded.sampling_1 = 0.5)],
      ['missing sampling_1', (r) => delete r.scroll_excluded.sampling_1],
      ['extra exclusion key', (r) => (r.scroll_excluded.sampling_3 = 0)],
    ];
    for (const [name, f] of broken) {
      const r = row();
      f(r);
      expect(check('query-api.schema.json', 'PageRow', r).length, name).toBeGreaterThan(0);
    }
  });
  it('FX-01 example (synthetic replay stamped 0.2.0): everything counted, nothing excluded, invariant holds', () => {
    const rows = readJson<any>('examples/query/PagesResponse.json').data.rows;
    for (const r of rows) {
      expect(r.scroll_sampling, r.path).toBe(2);
      expect(r.scroll_excluded, r.path).toEqual({ sampling_1: 0, unknown: 0 });
      expect(invariant(r), r.path).toBe(true);
    }
  });
  it('mixed example: old-only path has den 0 with exclusions; a missing snapshot is not unknown provenance', () => {
    expect(listJson('examples/query')).toContain('PagesResponse.mixed.json');
    const rows: any[] = readJson<any>('examples/query/PagesResponse.mixed.json').data.rows;
    for (const r of rows) expect(invariant(r), r.path).toBe(true);
    const oldOnly = rows.find((r) => r.scroll.den === 0 && r.scroll_excluded.sampling_1 > 0);
    expect(oldOnly, 'a path with no sampling-2 data but excluded sampling-1 instances').toBeTruthy();
    expect(oldOnly.engagement_coverage.num).toBeGreaterThan(0); // snapshots exist: this is not "no snapshot"
    const mixed = rows.find((r) => r.scroll.den > 0 && r.scroll_excluded.sampling_1 > 0 && r.scroll_excluded.unknown > 0);
    expect(mixed, 'a path with all three cohorts').toBeTruthy();
    expect(mixed.engagement_coverage.den - mixed.engagement_coverage.num).toBeGreaterThan(0); // an instance without a snapshot
  });
});

describe('r2 documents', () => {
  it('metrics.md is version 2 and defines the sampling cohorts and the accepted losses', () => {
    const t = md('metrics.md');
    expect(t.split('\n')[0]).toContain('`metrics_version` 2');
    for (const s of ['SCROLL_SAMPLE_MS', 'scroll_sampling', 'by_sdk_version', '0.1.0', '0.2.0', '마지막 위치', '검증된 값이 아니다']) expect(t, s).toContain(s);
  });
  it('query-api.md states the row invariant and that MET-10 is not a sampling-2 coverage', () => {
    const t = md('query-api.md');
    expect(t).toContain('scroll.den + scroll_excluded.sampling_1 + scroll_excluded.unknown = engagement_coverage.num');
    expect(t).toContain('scroll_sampling');
    expect(t).toMatch(/\| `contract`, `metrics_version` \| 2, 2 \|/);
  });
  it('export.md: CSV columns, row provenance, format_version 1', () => {
    const t = md('export.md');
    for (const s of ['scroll_sampling', 'scroll_excluded.sampling_1', 'scroll_excluded.unknown', 'sdk_version', 'by_sdk_version']) expect(t, s).toContain(s);
    expect(t.split('\n')[0]).toContain('format_version 1');
  });
  it('ingest-api.md: both majors accepted, the received major is stored', () => {
    const t = md('ingest-api.md');
    expect(t).toContain('accepted_contract_versions');
    expect(t).toMatch(/받은 `v`/);
  });
  it('sdk-api.md: sampling rule and the version rule', () => {
    const t = md('sdk-api.md');
    for (const s of ['SCROLL_SAMPLE_MS', '0.2.0', '`v`']) expect(t, s).toContain(s);
  });
  it('CHANGELOG opens with the major 2 entry', () => {
    expect(md('CHANGELOG.md').split('\n').find((l) => l.startsWith('## '))).toMatch(/^## 2 — /);
  });
  it('no document describes the sampling as a maximum interval', () => {
    for (const f of ['metrics.md', 'sdk-api.md', 'query-api.md', 'export.md', 'ingest-api.md', 'README.md', 'CHANGELOG.md']) expect(md(f), f).not.toMatch(/최대 100 ?ms/);
  });
});
