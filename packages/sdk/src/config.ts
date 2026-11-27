// Effective SdkConfig from the snippet attributes or the ESM init object (one validation path for both).
// Disabled (whole no-op) only when key or storageId is missing/invalid, or api is given but is not an Origin.
// Any other bad optional value falls back to its default (architect Q2).
import { parseQueryAllowDetailed } from './sanitize.ts';
import { ORIGIN_RE, PUBLIC_KEY_RE, STORAGE_ID_RE } from './stub-constants.ts';

export interface Config {
  key: string;
  storageId: string;
  api: string;
  queryAllow: string[];
  hashRouting: boolean;
  sections: boolean;
  heartbeat: boolean;
  autoDetect: boolean;
  respectSignals: boolean;
  debug: boolean;
}
/** `warnings` are logged by the instance only when debug is on. */
export type ConfigResult = { ok: true; config: Config; warnings: string[] } | { ok: false; reason: string; debug: boolean };

interface Raw {
  key: unknown;
  storageId: unknown;
  /** undefined = omitted (use the default origin). */
  api: unknown;
  queryAllow: unknown;
  hashRouting: boolean;
  sections: boolean;
  heartbeat: boolean;
  autoDetect: boolean;
  respectSignals: boolean;
  debug: boolean;
}

function finish(r: Raw, defaultApi: string): ConfigResult {
  const fail = (reason: string): ConfigResult => ({ ok: false, reason, debug: r.debug });
  if (typeof r.key !== 'string' || !PUBLIC_KEY_RE.test(r.key)) return fail('key');
  if (typeof r.storageId !== 'string' || !STORAGE_ID_RE.test(r.storageId)) return fail('storageId');
  const api = r.api === undefined ? defaultApi : r.api;
  if (typeof api !== 'string' || !ORIGIN_RE.test(api)) return fail('api');
  const qa = parseQueryAllowDetailed(r.queryAllow);
  return {
    ok: true,
    warnings: qa.ignored.map((e) => `data-query-allow entry ignored: ${e}`),
    config: {
      key: r.key,
      storageId: r.storageId,
      api,
      queryAllow: qa.keys,
      hashRouting: r.hashRouting,
      sections: r.sections,
      heartbeat: r.heartbeat,
      autoDetect: r.autoDetect,
      respectSignals: r.respectSignals,
      debug: r.debug,
    },
  };
}

const bool = (v: unknown, dflt: boolean): boolean => (typeof v === 'boolean' ? v : dflt);

/** npm ESM init({ key, storageId, ... }). `defaultApi` = document origin (Q4). */
export function configFromObject(input: unknown, defaultApi: string): ConfigResult {
  const o = (input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  return finish(
    {
      key: o.key,
      storageId: o.storageId,
      api: o.api,
      queryAllow: Array.isArray(o.queryAllow) ? o.queryAllow : undefined,
      hashRouting: bool(o.hashRouting, false),
      sections: bool(o.sections, true),
      heartbeat: bool(o.heartbeat, true),
      autoDetect: bool(o.autoDetect, true),
      respectSignals: bool(o.respectSignals, true),
      debug: bool(o.debug, false),
    },
    defaultApi,
  );
}

/** Snippet / tm.js data-* attributes. `defaultApi` = the script origin (external stub src, else document). */
export function configFromAttributes(get: (name: string) => string | null, defaultApi: string): ConfigResult {
  const api = get('data-api');
  return finish(
    {
      key: get('data-key'),
      storageId: get('data-storage-id'),
      api: api === null ? undefined : api,
      queryAllow: get('data-query-allow') ?? '',
      hashRouting: get('data-hash-routing') === 'on',
      sections: get('data-sections') !== 'off',
      heartbeat: get('data-heartbeat') !== 'off',
      autoDetect: get('data-auto-detect') !== 'off',
      respectSignals: get('data-respect-signals') !== 'false',
      debug: get('data-debug') === 'on',
    },
    defaultApi,
  );
}
