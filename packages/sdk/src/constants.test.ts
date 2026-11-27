// constants.ts reads contract values. The build replaces the contract modules with pruned
// copies (build/keep.ts). These tests run the modules against those pruned copies, so a path missing from a
// keep list shows up here as a wrong/undefined value instead of a broken bundle.
import { describe, expect, it, vi } from 'vitest';

vi.mock('@trackmaru/contracts/constants', async (orig) => {
  const { prune, KEEP_CORE } = await import('./build/keep.ts');
  const real = (await orig()) as { CONSTANTS: Record<string, unknown> };
  return { CONSTANTS: prune(real.CONSTANTS, KEEP_CORE) };
});

const real = (await vi.importActual('@trackmaru/contracts/constants')) as typeof import('@trackmaru/contracts/constants');
vi.mock('@trackmaru/contracts/schemas/common.schema.json', async (orig) => {
  const { prune, KEEP_COMMON } = await import('./build/keep.ts');
  const r = (await orig()) as { default: Record<string, unknown> };
  return { default: prune(r.default, KEEP_COMMON) };
});
const common = (await vi.importActual('@trackmaru/contracts/schemas/common.schema.json')) as {
  default: { $defs: Record<string, { pattern: string }> };
};
const C = real.CONSTANTS;
const K = await import('./constants.ts');

describe('core constants (pruned build view)', () => {
  it('ingest and transport values', () => {
    expect(K.CONTRACT_V).toBe(C.contract_version);
    expect(K.COLLECT_PATH).toBe(C.ingest.path);
    expect(K.MAX_BATCH_EVENTS).toBe(C.ingest.max_events_per_batch);
    expect(K.MAX_BODY_BYTES).toBe(C.ingest.max_body_bytes);
    expect(K.EXIT_FLUSH_MAX_BYTES).toBe(C.sdk.exit_flush_max_bytes);
    expect(K.TRANSPORT).toEqual({
      keepalive: C.sdk.transport.keepalive,
      mode: C.sdk.transport.mode,
      credentials: C.sdk.transport.credentials,
      referrerPolicy: C.sdk.transport.referrerPolicy,
      contentType: C.sdk.transport.content_type,
    });
    expect(C.sdk.transport.send_beacon).toBe(false);
  });

  it('event limits', () => {
    expect(K.QUERY_ALLOW_DEFAULT).toEqual(C.event.query_allow_default);
    expect(K.QUERY_ALLOW_DEFAULT).toHaveLength(5);
    expect(K.QUERY_MAX_KEYS).toBe(C.event.query_max_keys);
    expect(K.QUERY_VALUE_MAX).toBe(C.event.query_value_max);
    expect(K.MAX_SEQ).toBe(C.event.max_seq);
    expect(K.MAX_PATH_LENGTH).toBe(C.event.max_path_length);
    expect(K.SLUG_RE.source).toBe(C.event.slug_pattern);
    expect(K.SLUG_DIGIT_RUN).toBe(C.event.slug_forbidden_digit_run);
    expect(K.ATTR_KEY_RE.source).toBe(C.event.custom_attr_key_pattern);
    expect(K.MAX_ATTRS).toBe(C.event.custom_max_attrs);
    expect(K.SESSION_IDLE_MS).toBe(C.metrics.SESSION_IDLE_MS);
    expect(K.UUIDV4_RE.source).toBe(common.default.$defs.UuidV4!.pattern);
    expect(K.HOST_RE.source).toBe(common.default.$defs.Host!.pattern);
  });

  it('engagement metrics (M2-01)', () => {
    expect(K.IDLE_MS).toBe(C.metrics.IDLE_MS);
    expect(K.HEARTBEAT_MS).toBe(C.metrics.HEARTBEAT_MS);
    expect(K.POINTERMOVE_THROTTLE_MS).toBe(C.metrics.POINTERMOVE_THROTTLE_MS);
    expect(K.MAX_DURATION_MS).toBe((common.default.$defs.DurationMs as unknown as { maximum: number }).maximum);
    expect(K.MAX_DURATION_MS).toBe(86_400_000);
  });

  it('scroll sampling interval (metrics_version 2, SDK 0.2.0)', () => {
    expect(K.SCROLL_SAMPLE_MS).toBe(C.metrics.SCROLL_SAMPLE_MS);
    expect(K.SCROLL_SAMPLE_MS).toBe(100);
  });

  it('section metrics (M2-02)', () => {
    expect(K.EXPOSE_RATIO).toBe(C.metrics.EXPOSE_RATIO);
    expect(K.MAX_SECTIONS).toBe(C.event.max_sections);
    expect(K.MUTATION_DEBOUNCE_MS).toBe(C.metrics.MUTATION_DEBOUNCE_MS);
    expect(K.DOWNLOAD_EXTS).toEqual(C.event.download_extensions);
  });

  it('privacy rules compiled with no flags', () => {
    const P = C.privacy;
    const S = P.sanitize;
    expect(K.FORBIDDEN_KEYS).toEqual(P.forbidden_custom_prop_keys);
    expect(K.FORBIDDEN_ATTR_SEGMENT_RE.source).toBe(P.forbidden_key_segment_pattern);
    expect(K.FORBIDDEN_QUERY_SEGMENT_RE.source).toBe(P.forbidden_query_key_segment_pattern);
    const rules = Object.entries(P.value_drop_rules).filter(([k]) => !k.startsWith('$'));
    expect(K.VALUE_DROP_RES.map((r) => r.source)).toEqual(rules.map(([, v]) => v));
    expect(K.QUERY_KEY_RE.source).toBe(S.query_key_pattern);
    expect(K.QUERY_ALLOW_MAX).toBe(S.query_allow_max);
    expect(K.NESTED_RE.source).toBe(S.nested_encoding_pattern);
    expect(K.DECODE_FAIL_TOKEN).toBe(S.path_decode_failure_token);
    expect(K.PATH_RULES.map((r) => [r.token, r.re.source])).toEqual(S.path_segment_rules.map((r) => [r.token, r.pattern]));
    const all = [K.SLUG_RE, K.ATTR_KEY_RE, K.FORBIDDEN_ATTR_SEGMENT_RE, K.FORBIDDEN_QUERY_SEGMENT_RE, K.QUERY_KEY_RE, K.NESTED_RE, ...K.VALUE_DROP_RES, ...K.PATH_RULES.map((r) => r.re)];
    for (const re of all) expect(re.flags).toBe('');
  });
});
