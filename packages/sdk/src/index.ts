// @trackmaru/sdk npm ESM entry. init(SdkConfig) returns an instance with the same consent and signal gate as
// the snippet; missing/invalid key or storageId (or a non-Origin api) → disabled no-op instance, never a throw.
import { configFromObject, type Config } from './config.ts';
import { createInstance, type ConsentState, type Instance } from './instance.ts';
import { SDK_VERSION } from './version.ts';

export type { Config, ConsentState, Instance };

export function init(config: unknown): Instance {
  let origin = 'null';
  try {
    origin = window.location.origin;
  } catch {
    /* no usable origin → disabled unless api is given */
  }
  try {
    return createInstance(configFromObject(config, origin), { win: window, sdk: SDK_VERSION });
  } catch {
    return createInstance({ ok: false, reason: 'environment', debug: false }, { win: undefined as unknown as Window }); // SSR: no window
  }
}
