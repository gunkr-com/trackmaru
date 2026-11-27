// Contract values used by tm.js / ESM. Keep reads in sync with build/keep.ts KEEP_CORE.
// Every privacy pattern is compiled with no flags (constants privacy.sanitize.regex).
import { CONSTANTS as C } from '@trackmaru/contracts/constants';
import common from '@trackmaru/contracts/schemas/common.schema.json' with { type: 'json' };

const E = C.event;
const P = C.privacy;
const S = P.sanitize;
const T = C.sdk.transport;

export const CONTRACT_V: number = C.contract_version;
export const COLLECT_PATH: string = C.ingest.path;
export const MAX_BATCH_EVENTS: number = C.ingest.max_events_per_batch;
export const MAX_BODY_BYTES: number = C.ingest.max_body_bytes;
export const EXIT_FLUSH_MAX_BYTES: number = C.sdk.exit_flush_max_bytes;
export const TRANSPORT = {
  keepalive: T.keepalive,
  mode: T.mode,
  credentials: T.credentials,
  referrerPolicy: T.referrerPolicy,
  contentType: T.content_type,
} as const;

export const QUERY_ALLOW_DEFAULT: readonly string[] = E.query_allow_default;
export const QUERY_MAX_KEYS: number = E.query_max_keys;
export const QUERY_VALUE_MAX: number = E.query_value_max;
export const MAX_SEQ: number = E.max_seq;
export const MAX_PATH_LENGTH: number = E.max_path_length;
export const SLUG_RE = /* @__PURE__ */ new RegExp(E.slug_pattern);
export const SLUG_DIGIT_RUN: number = E.slug_forbidden_digit_run;
export const ATTR_KEY_RE = /* @__PURE__ */ new RegExp(E.custom_attr_key_pattern);
export const MAX_ATTRS: number = E.custom_max_attrs;
export const SESSION_IDLE_MS: number = C.metrics.SESSION_IDLE_MS;
export const IDLE_MS: number = C.metrics.IDLE_MS;
export const HEARTBEAT_MS: number = C.metrics.HEARTBEAT_MS;
export const POINTERMOVE_THROTTLE_MS: number = C.metrics.POINTERMOVE_THROTTLE_MS;
/** Minimum time between two scroll geometry reads of one page (metrics_version 2, scroll sampling 2). */
export const SCROLL_SAMPLE_MS: number = C.metrics.SCROLL_SAMPLE_MS;
export const EXPOSE_RATIO: number = C.metrics.EXPOSE_RATIO;
export const MAX_SECTIONS: number = E.max_sections;
export const MUTATION_DEBOUNCE_MS: number = C.metrics.MUTATION_DEBOUNCE_MS;
export const DOWNLOAD_EXTS: readonly string[] = E.download_extensions;
/** common#/$defs/DurationMs maximum (engagement / section durations). */
export const MAX_DURATION_MS: number = common.$defs.DurationMs.maximum;
/** SDK-generated ids (common#/$defs/UuidV4). */
export const UUIDV4_RE = /* @__PURE__ */ new RegExp(common.$defs.UuidV4.pattern);
export const HOST_RE = /* @__PURE__ */ new RegExp(common.$defs.Host.pattern);

export const FORBIDDEN_KEYS: readonly string[] = P.forbidden_custom_prop_keys;
export const FORBIDDEN_ATTR_SEGMENT_RE = /* @__PURE__ */ new RegExp(P.forbidden_key_segment_pattern);
export const FORBIDDEN_QUERY_SEGMENT_RE = /* @__PURE__ */ new RegExp(P.forbidden_query_key_segment_pattern);
export const VALUE_DROP_RES: readonly RegExp[] = /* @__PURE__ */ Object.entries(P.value_drop_rules)
  .filter(([k]) => !k.startsWith('$'))
  .map(([, v]) => new RegExp(v));
export const QUERY_KEY_RE = /* @__PURE__ */ new RegExp(S.query_key_pattern);
export const QUERY_ALLOW_MAX: number = S.query_allow_max;
export const NESTED_RE = /* @__PURE__ */ new RegExp(S.nested_encoding_pattern);
export const DECODE_FAIL_TOKEN: string = S.path_decode_failure_token;
export const PATH_RULES: readonly { token: string; re: RegExp }[] = /* @__PURE__ */ S.path_segment_rules.map((r) => ({
  token: r.token,
  re: new RegExp(r.pattern),
}));
