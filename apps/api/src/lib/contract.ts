// Runtime contract validation: all frozen contracts/*.schema.json in one Ajv 2020 instance (contracts/README.md).
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import ajvFormats from 'ajv-formats';
import type { IngestRejectReason } from '@trackmaru/contracts/ingest';

const contractsDir = dirname(fileURLToPath(import.meta.resolve('@trackmaru/contracts/package.json')));
const ajv = new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true });
ajvFormats.default(ajv);
for (const f of readdirSync(contractsDir).filter((n) => n.endsWith('.schema.json'))) {
  ajv.addSchema(JSON.parse(readFileSync(join(contractsDir, f), 'utf8')));
}

const cache = new Map<string, ValidateFunction>();
export function validator(file: string, def: string): ValidateFunction {
  const id = `urn:trackmaru:contracts:v1:${file}.schema.json#/$defs/${def}`;
  let v = cache.get(id);
  if (!v) {
    v = ajv.getSchema(id);
    if (!v) throw new Error(`unknown contract definition ${file}:${def}`);
    cache.set(id, v);
  }
  return v;
}

export function errorFields(errors: ErrorObject[] | null | undefined): string[] {
  return [...new Set((errors ?? []).map((e) => e.instancePath || '/'))].slice(0, 50);
}

const EVENT_DEFS: Record<string, string> = {
  pageview: 'PageviewEvent', engagement: 'EngagementEvent', click: 'ClickEvent', form: 'FormEvent', custom: 'CustomEvent',
};
const eventsSchema = JSON.parse(readFileSync(join(contractsDir, 'events.schema.json'), 'utf8'));
const CLICK_KINDS: string[] = eventsSchema.$defs.ClickProps.oneOf.map((b: { properties: { kind: { const: string } } }) => b.properties.kind.const);

// Map an invalid event to the contract reason. The event is checked against the branch named by its `type`
// (and, for clicks, the props branch named by `kind`) so errors from other union branches do not leak in.
export function eventRejectReason(e: unknown): IngestRejectReason | null {
  if (typeof e !== 'object' || e === null || Array.isArray(e)) return 'invalid_value';
  const t = (e as { type?: unknown }).type;
  if (t === undefined) return 'missing_field';
  const def = typeof t === 'string' ? EVENT_DEFS[t] : undefined;
  if (!def) return 'invalid_value';
  const v = validator('events', def);
  if (v(e)) return null;
  let errs = v.errors ?? [];
  if (t === 'click') {
    const kind = (e as { props?: { kind?: unknown } }).props?.kind;
    const idx = CLICK_KINDS.indexOf(String(kind));
    if (idx < 0 && kind !== undefined) return 'invalid_value';
    errs = errs.filter((x) => {
      const m = /ClickProps\/oneOf\/(\d+)\//.exec(x.schemaPath);
      return !m || Number(m[1]) === idx;
    });
  }
  errs = errs.filter((x) => x.keyword !== 'oneOf' && x.keyword !== 'anyOf');
  if (errs.some((x) => x.keyword === 'additionalProperties')) return 'unknown_field';
  if (errs.some((x) => x.keyword === 'required')) return 'missing_field';
  return 'invalid_value';
}
