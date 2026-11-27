import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ajv, CONTRACTS_DIR, ID_PREFIX, readJson, schemaFiles } from './helpers';

const EXPECTED = [
  'admin-api.schema.json',
  'common.schema.json',
  'events.schema.json',
  'export.schema.json',
  'fixture.schema.json',
  'ingest-api.schema.json',
  'query-api.schema.json',
];

describe('schema files', () => {
  it('exist with the agreed file set', () => {
    expect(schemaFiles()).toEqual(EXPECTED);
  });

  it.each(EXPECTED)('%s declares draft 2020-12 and a URN $id equal to its file name', (f) => {
    const s = readJson<{ $schema: string; $id: string }>(f);
    expect(s.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(s.$id).toBe(`${ID_PREFIX}${f}`);
  });

  it('all compile together in Ajv strict mode', () => {
    for (const f of EXPECTED) expect(ajv().getSchema(`${ID_PREFIX}${f}`)).toBeTruthy();
  });

  it('every $def has a unique PascalCase title (type generation relies on it)', () => {
    const seen = new Map<string, string>();
    for (const f of EXPECTED) {
      const defs = readJson<{ $defs?: Record<string, { title?: string }> }>(f).$defs ?? {};
      for (const [name, d] of Object.entries(defs)) {
        expect(d.title, `${f}#/$defs/${name}`).toMatch(/^[A-Z][A-Za-z0-9]*$/);
        expect(seen.has(d.title!), `duplicate title ${d.title} in ${f} and ${seen.get(d.title!)}`).toBe(false);
        seen.set(d.title!, f);
      }
    }
  });

  it('every object schema closes additionalProperties (no silent extra fields)', () => {
    const open: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (!node || typeof node !== 'object') return;
      const n = node as Record<string, unknown>;
      if (n.type === 'object' && n.properties && n.additionalProperties === undefined && n.unevaluatedProperties === undefined) open.push(path);
      for (const [k, v] of Object.entries(n)) walk(v, `${path}/${k}`);
    };
    for (const f of EXPECTED) walk(readJson(f), f);
    expect(open).toEqual([]);
  });
});

describe('domain literals inside contracts/', () => {
  // FX-11 for the contract tree: only RFC 2606 reserved names, localhost and the JSON Schema meta URL.
  const allowed = [/^json-schema\.org$/, /(^|\.)example(\.(com|net|org))?$/, /\.test$/, /^localhost$/, /\.localhost$/, /\.invalid$/];
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (e === 'node_modules') continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(json|md|ts|mjs)$/.test(e)) files.push(p);
    }
  };
  walk(CONTRACTS_DIR);
  it.each(files.map((f) => relative(CONTRACTS_DIR, f)))('%s has no non-reserved domain literal', (rel) => {
    const text = readFileSync(join(CONTRACTS_DIR, rel), 'utf8').replace(/%[0-9A-Fa-f]{2}/g, ' ');
    const hosts = [...text.matchAll(/\b(?:https?:\/\/)?((?:[a-z0-9-]+\.)+(?:com|net|org|io|dev|ca|kr|app|co|ai|me))\b/gi)].map((m) => m[1].toLowerCase());
    const bad = hosts.filter((h) => !allowed.some((r) => r.test(h)));
    expect(bad).toEqual([]);
  });
});
