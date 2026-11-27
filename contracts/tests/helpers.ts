// Shared helpers for contract self-tests. Loads every *.schema.json into one Ajv 2020 instance
// (strict mode) so cross-file `$ref`s by URN resolve exactly as the API will resolve them.
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONTRACTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
export const ID_PREFIX = 'urn:trackmaru:contracts:v1:';

export function readJson<T = unknown>(rel: string): T {
  return JSON.parse(readFileSync(join(CONTRACTS_DIR, rel), 'utf8')) as T;
}

export function schemaFiles(): string[] {
  return readdirSync(CONTRACTS_DIR).filter((f) => f.endsWith('.schema.json')).sort();
}

export function listJson(relDir: string): string[] {
  return readdirSync(join(CONTRACTS_DIR, relDir)).filter((f) => f.endsWith('.json')).sort();
}

let cached: InstanceType<typeof Ajv2020> | undefined;
export function ajv(): InstanceType<typeof Ajv2020> {
  if (cached) return cached;
  const a = new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true });
  addFormats(a);
  for (const f of schemaFiles()) a.addSchema(readJson(f));
  cached = a;
  return a;
}

/** Validate `data` against `<file-stem>#/$defs/<def>` and return the error list (empty = valid). */
export function check(file: string, def: string, data: unknown): string[] {
  const id = `${ID_PREFIX}${file}`;
  const v = ajv().getSchema(`${id}#/$defs/${def}`);
  if (!v) throw new Error(`schema not found: ${id}#/$defs/${def}`);
  return v(data) ? [] : (v.errors ?? []).map((e) => `${e.instancePath} ${e.message} ${JSON.stringify(e.params)}`);
}
