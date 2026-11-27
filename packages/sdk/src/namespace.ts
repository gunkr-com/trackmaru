// Storage namespace tm_<storage id>_ (sdk-api.md §5). Imports only stub constants (used by the inline stub).
import { STORAGE_PREFIX } from './stub-constants.ts';

export const namespacePrefix = (sid: string): string => `${STORAGE_PREFIX}${sid}_`;

/** consent('denied'): remove only this site's tm_<sid>_* keys, the visitor id (anon) first: other contexts of
 * this site read it to see that they are closed (P03-R1, ADR-009). Best effort per key; never throws. */
export function clearNamespace(getStorage: () => Storage, sid: string): void {
  try {
    const ls = getStorage();
    const prefix = namespacePrefix(sid);
    const doomed = [prefix + 'anon']; // first; listed again below when present, removing it twice is a no-op
    for (let i = ls.length; i--; ) {
      const key = ls.key(i);
      if (key?.startsWith(prefix)) doomed.push(key);
    }
    for (const key of doomed)
      try {
        ls.removeItem(key);
      } catch {
        /* keep removing the rest */
      }
  } catch {
    /* storage blocked: nothing was stored */
  }
}
