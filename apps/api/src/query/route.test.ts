// Unit: query routes require a session; site access and SQL are covered in tests/query.
import { describe, expect, it } from 'vitest';
import { fakeDeps } from '../../tests/support/fake-deps.ts';
import { createApp } from '../app.ts';

describe('query routes', () => {
  it('overview without a session → 401 unauthenticated', async () => {
    const r = await createApp(fakeDeps()).request('/api/v1/sites/00000000-0000-4000-8000-000000000100/overview?from=2026-11-20&to=2026-11-20');
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: 'unauthenticated' });
  });
});
