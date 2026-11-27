// Build-time pruning of contract JSON. Since O1-A the bundles get constants.ts / stub-constants.ts as evaluated
// literals (serialize.ts), so no bundled module imports the contract JSON today; the prune plugin stays as the guard
// for any future direct contract import (it would still get only these paths, not the full CONSTANTS object).
// constants.test.ts / stub-constants.test.ts still run the source modules against these pruned copies, so the
// lists document exactly what the SDK reads; serialize.test.ts checks the bundled values equal the evaluated ones.

/** Paths read by src/stub-constants.ts (inline stub). Must stay a subset of KEEP_CORE. */
export const KEEP_STUB: readonly string[] = ['ingest.public_key_pattern', 'sdk.storage_prefix', 'sdk.major_path'];

/** Paths read by src/constants.ts + src/stub-constants.ts (tm.js and ESM). */
export const KEEP_CORE: readonly string[] = [
  ...KEEP_STUB,
  'contract_version',
  'ingest.path',
  'ingest.max_events_per_batch',
  'ingest.max_body_bytes',
  'event.query_allow_default',
  'event.query_max_keys',
  'event.query_value_max',
  'event.max_seq',
  'event.max_path_length',
  'event.slug_pattern',
  'event.slug_forbidden_digit_run',
  'event.custom_attr_key_pattern',
  'event.custom_max_attrs',
  'metrics.SESSION_IDLE_MS',
  'metrics.IDLE_MS',
  'metrics.HEARTBEAT_MS',
  'metrics.POINTERMOVE_THROTTLE_MS',
  'metrics.SCROLL_SAMPLE_MS',
  'metrics.EXPOSE_RATIO',
  'event.max_sections',
  'metrics.MUTATION_DEBOUNCE_MS',
  'event.download_extensions',
  'sdk.transport.keepalive',
  'sdk.transport.mode',
  'sdk.transport.credentials',
  'sdk.transport.referrerPolicy',
  'sdk.transport.content_type',
  'sdk.exit_flush_max_bytes',
  'privacy.forbidden_custom_prop_keys',
  'privacy.forbidden_key_segment_pattern',
  'privacy.forbidden_query_key_segment_pattern',
  'privacy.value_drop_rules',
  'privacy.sanitize.query_key_pattern',
  'privacy.sanitize.query_allow_max',
  'privacy.sanitize.nested_encoding_pattern',
  'privacy.sanitize.path_decode_failure_token',
  'privacy.sanitize.path_segment_rules',
];

/** Paths read from common.schema.json by src/stub-constants.ts (stub bundle). Subset of KEEP_COMMON. */
export const KEEP_COMMON_STUB: readonly string[] = ['$defs.Uuid.pattern', '$defs.Origin.pattern'];

/** Paths read from common.schema.json (tm.js / ESM). */
export const KEEP_COMMON: readonly string[] = ['$defs.Uuid.pattern', '$defs.UuidV4.pattern', '$defs.Origin.pattern', '$defs.Host.pattern', '$defs.DurationMs.maximum'];

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

function stripComments(v: Json): Json {
  if (Array.isArray(v)) return v.map(stripComments);
  if (v !== null && typeof v === 'object') {
    const out: { [k: string]: Json } = {};
    for (const [k, x] of Object.entries(v)) if (k !== '$comment') out[k] = stripComments(x);
    return out;
  }
  return v;
}

/** Copy of `src` holding only the dotted `paths` (whole subtree at each path, `$comment` keys removed). */
export function prune(src: unknown, paths: readonly string[]): Record<string, unknown> {
  const out: { [k: string]: Json } = {};
  for (const path of paths) {
    const parts = path.split('.');
    let from: unknown = src;
    for (const p of parts) {
      if (from === null || typeof from !== 'object' || !Object.hasOwn(from, p)) throw new Error(`prune: missing path ${path}`);
      from = (from as Record<string, unknown>)[p];
    }
    let to = out;
    parts.forEach((p, i) => {
      if (i === parts.length - 1) to[p] = stripComments(from as Json);
      else to = (to[p] ??= {}) as { [k: string]: Json };
    });
  }
  return out;
}
