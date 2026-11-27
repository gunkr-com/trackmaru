// Contract values used by the inline stub (and reused by core). Keep reads in sync with build/keep.ts KEEP_STUB
// and KEEP_COMMON_STUB: anything added here is bundled into every inline snippet.
import { CONSTANTS as C } from '@trackmaru/contracts/constants';
import common from '@trackmaru/contracts/schemas/common.schema.json' with { type: 'json' };

const D = common.$defs;

export const PUBLIC_KEY_RE = /* @__PURE__ */ new RegExp(C.ingest.public_key_pattern);
/** Site UUID (common#/$defs/Uuid): lowercase only. */
export const STORAGE_ID_RE = /* @__PURE__ */ new RegExp(D.Uuid.pattern);
export const ORIGIN_RE = /* @__PURE__ */ new RegExp(D.Origin.pattern);
export const STORAGE_PREFIX: string = C.sdk.storage_prefix;
export const SCRIPT_PATH: string = C.sdk.major_path;
