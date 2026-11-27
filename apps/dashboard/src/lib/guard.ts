// Global reactions to client errors for a signed-in user (DSH-M2-AUTH01).
// 401 from any call except the auth flow itself → onUnauthorized (login with next, CSRF/session reset).
// 404 → onSiteNotFound only for site-level lookups, so a hidden site is not revealed; a 404 on a sub-item
// (goal, prop key, member, annotation, …) is left to the screen ("항목 없음").
import { ApiRequestError, type ApiClient } from '../api/client.ts';

type Method = keyof ApiClient;

/** Auth flow and token accessors: login 401 means wrong credentials; boot handles authState/me itself. */
export const UNGUARDED_METHODS: readonly Method[] = ['authState', 'me', 'setup', 'login', 'logout', 'setCsrf', 'getCsrf'];
/** Site-level lookups whose 404 means "this site is not visible to you". */
export const SITE_NOT_FOUND_METHODS: readonly Method[] = ['getSite', 'installStatus', 'overview'];

export function guardClient(api: ApiClient, on: { onUnauthorized: () => void; onSiteNotFound: () => void }): ApiClient {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(api) as Method[]) {
    const value = api[key];
    if (typeof value !== 'function' || UNGUARDED_METHODS.includes(key)) {
      out[key] = value;
      continue;
    }
    const fn = value as (...a: unknown[]) => Promise<unknown>;
    const siteLevel = SITE_NOT_FOUND_METHODS.includes(key);
    out[key] = async (...a: unknown[]) => {
      try {
        return await fn(...a);
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 401) on.onUnauthorized();
        else if (siteLevel && err instanceof ApiRequestError && err.status === 404) on.onSiteNotFound();
        throw err;
      }
    };
  }
  return out as unknown as ApiClient;
}
