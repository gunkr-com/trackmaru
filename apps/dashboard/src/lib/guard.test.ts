// DSH-M2-AUTH01: every client call made for a signed-in user reacts to 401 (UX 상태표: 401 → 로그인 후 원래 URL로 복귀).
// 404 → "not found" only for site-level lookups (does not reveal whether the site exists); a 404 on a sub-item
// (goal, prop key, member, annotation, …) keeps its own meaning and is handled by the screen.
import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../api/client.ts';
import { apiError, fakeApi } from '../test-support/fake-client.ts';
import { guardClient, SITE_NOT_FOUND_METHODS, UNGUARDED_METHODS } from './guard.ts';

type Method = keyof ApiClient;
const methodsOf = (api: ApiClient) => (Object.keys(api) as Method[]).filter((k) => typeof api[k] === 'function');

function rejectingAll(status: number, error: string) {
  const base = fakeApi();
  const over: Partial<Record<Method, unknown>> = {};
  for (const m of methodsOf(base)) if (m !== 'setCsrf' && m !== 'getCsrf') over[m] = vi.fn(async () => Promise.reject(apiError(status, error)));
  return fakeApi(over as Partial<ApiClient>);
}

async function callWithDummyArgs(api: ApiClient, m: Method) {
  const fn = api[m] as (...a: unknown[]) => Promise<unknown>;
  return fn('s', 'x', { from: '2026-11-01', to: '2026-11-02' });
}

describe('guardClient (DSH-M2-AUTH01)', () => {
  it('401 from every method except the auth flow itself calls onUnauthorized, and the error is rethrown', async () => {
    const api = rejectingAll(401, 'unauthenticated');
    const onUnauthorized = vi.fn();
    const onSiteNotFound = vi.fn();
    const g = guardClient(api, { onUnauthorized, onSiteNotFound });
    const guardedMethods = methodsOf(api).filter((m) => !UNGUARDED_METHODS.includes(m));
    // The M2 query and admin methods named in the QA report must be among them.
    for (const m of ['pages', 'sections', 'goalMetrics', 'updateSite', 'putOrigins', 'rotateKey', 'createGoal', 'deleteAnnotation', 'listMembers'] as Method[])
      expect(guardedMethods).toContain(m);
    for (const m of guardedMethods) {
      onUnauthorized.mockClear();
      await expect(callWithDummyArgs(g, m), m).rejects.toMatchObject({ status: 401 });
      expect(onUnauthorized, m).toHaveBeenCalledOnce();
    }
    expect(onSiteNotFound).not.toHaveBeenCalled();
  });

  it('auth-flow methods are not redirected (login 401 = wrong credentials, boot handles its own 401)', async () => {
    expect([...UNGUARDED_METHODS].sort()).toEqual(['authState', 'getCsrf', 'login', 'logout', 'me', 'setCsrf', 'setup']);
    const api = rejectingAll(401, 'unauthenticated');
    const onUnauthorized = vi.fn();
    const g = guardClient(api, { onUnauthorized, onSiteNotFound: vi.fn() });
    for (const m of ['authState', 'me', 'setup', 'login', 'logout'] as Method[]) await expect(callWithDummyArgs(g, m)).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('404 → onSiteNotFound only for site-level lookups; sub-item 404s keep their meaning', async () => {
    expect([...SITE_NOT_FOUND_METHODS].sort()).toEqual(['getSite', 'installStatus', 'overview']);
    const api = rejectingAll(404, 'not_found');
    const onSiteNotFound = vi.fn();
    const onUnauthorized = vi.fn();
    const g = guardClient(api, { onUnauthorized, onSiteNotFound });
    for (const m of methodsOf(api).filter((k) => !UNGUARDED_METHODS.includes(k))) {
      onSiteNotFound.mockClear();
      await expect(callWithDummyArgs(g, m), m).rejects.toMatchObject({ status: 404 });
      expect(onSiteNotFound.mock.calls.length, m).toBe(SITE_NOT_FOUND_METHODS.includes(m) ? 1 : 0);
    }
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('success and other errors pass through untouched; csrf accessors still reach the base client', async () => {
    const api = fakeApi({ updateSite: vi.fn(async () => Promise.reject(apiError(403, 'csrf'))) });
    const onUnauthorized = vi.fn();
    const onSiteNotFound = vi.fn();
    const g = guardClient(api, { onUnauthorized, onSiteNotFound });
    await expect(g.pages('s', { from: '2026-11-01', to: '2026-11-02' })).resolves.toEqual(await api.pages('s', { from: '2026-11-01', to: '2026-11-02' }));
    await expect(g.updateSite('s', { name: 'x' })).rejects.toMatchObject({ status: 403, code: 'csrf' });
    g.setCsrf('t');
    expect(api.getCsrf()).toBe('t');
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(onSiteNotFound).not.toHaveBeenCalled();
  });
});
