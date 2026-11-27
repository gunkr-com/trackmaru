// JSON body → contract schema; failures are 400 validation_failed with field locations (admin-api 공통 규칙).
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { readJson } from './json.ts';

const app = new Hono();
app.post('/x', async (c) => {
  const b = await readJson(c, 'admin-api', 'LoginRequest');
  if (b instanceof Response) return b;
  return c.json({ ok: true, login: (b as { login: string }).login });
});
const post = (body: string) => app.request('/x', { method: 'POST', body, headers: { 'content-type': 'application/json' } });

describe('readJson', () => {
  it('returns the parsed body when it matches the schema', async () => {
    expect(await (await post('{"login":"owner_one","password":"x"}')).json()).toEqual({ ok: true, login: 'owner_one' });
  });
  it('invalid JSON → 400 validation_failed', async () => {
    const r = await post('{');
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'validation_failed' });
  });
  it('a forbidden key rejected by the schema `not` rule → 400 forbidden_prop_key (admin-api 공통 규칙)', async () => {
    const a = new Hono();
    a.post('/s', async (c) => {
      const b = await readJson(c, 'admin-api', 'SiteUpdate');
      return b instanceof Response ? b : c.json({ ok: true });
    });
    const r = await a.request('/s', { method: 'POST', body: '{"settings":{"respect_signals":true,"query_allow":["session_id"]}}' });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toBe('forbidden_prop_key');
  });
  it('schema violation → 400 validation_failed with fields', async () => {
    const r = await post('{"login":"owner_one","password":"x","extra":1}');
    expect(r.status).toBe(400);
    const b = (await r.json()) as { error: string; fields: string[] };
    expect(b.error).toBe('validation_failed');
    expect(b.fields.length).toBeGreaterThan(0);
  });
});
