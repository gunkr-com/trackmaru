// Unit: collect steps 1–6 that finish before any event is stored (ingest-api processing order).
// Full DB behaviour (FX-07, FX-06, FX-08, CORS, rate limit, scan) is in tests/ingest/collect.test.ts.
import { describe, expect, it } from 'vitest';
import { fakeDb, fakeDeps } from '../../tests/support/fake-deps.ts';
import { createApp } from '../app.ts';
import { createLogger } from '../lib/log.ts';

const KEY = 'pk_AAAAAAAAAAAAAAAAAAAAAAAA';
const env = (events: unknown[] = [{}]) => JSON.stringify({ k: KEY, v: 1, sdk: '0.1.0', sent_at: 1795197600000, events });
const post = (app: ReturnType<typeof createApp>, body: string | Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) =>
  app.request('/api/v1/collect', { method: 'POST', body, headers: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://site-one.example', ...headers } });

describe('POST /api/v1/collect early exits', () => {
  it('1. ledger fail-closed → 503 unavailable before reading anything', async () => {
    const deps = fakeDeps({ ledger: { ready: () => false } });
    const r = await post(createApp(deps), env());
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: 'unavailable' });
  });
  it('2. body over 32 KiB → 413 too_large', async () => {
    const r = await post(createApp(fakeDeps()), 'x'.repeat(32 * 1024 + 1));
    expect(r.status).toBe(413);
    expect(await r.json()).toEqual({ error: 'too_large' });
  });
  it('other content types → 400 malformed_batch', async () => {
    for (const ct of ['application/x-www-form-urlencoded', 'text/html']) {
      const r = await post(createApp(fakeDeps()), env(), { 'content-type': ct });
      expect(r.status, ct).toBe(400);
      expect(await r.json()).toEqual({ error: 'malformed_batch' });
    }
  });
  it('3. invalid JSON / invalid UTF-8 → 400 malformed_batch', async () => {
    expect((await post(createApp(fakeDeps()), '{nope')).status).toBe(400);
    expect((await post(createApp(fakeDeps()), new Uint8Array([0x7b, 0xff, 0x7d]))).status).toBe(400);
  });
  it('4. 51 events → 413 too_large (before envelope validation)', async () => {
    const r = await post(createApp(fakeDeps()), env(Array.from({ length: 51 }, () => ({}))));
    expect(r.status).toBe(413);
  });
  it('5. envelope with an extra field (e.g. storage_id) or missing k → 400 malformed_batch', async () => {
    const app = createApp(fakeDeps());
    const withStorage = JSON.stringify({ ...JSON.parse(env()), storage_id: '00000000-0000-4000-8000-000000000100' });
    expect((await post(app, withStorage)).status).toBe(400);
    const { k: _k, ...noKey } = JSON.parse(env());
    expect((await post(app, JSON.stringify(noKey))).status).toBe(400);
  });
  it('6. unknown key → 403 key_or_origin, nothing inserted', async () => {
    const db = fakeDb(() => []);
    const r = await post(createApp(fakeDeps({ db })), env());
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'key_or_origin' });
    expect(db.calls.some((s) => /insert into events/.test(s))).toBe(false);
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
  });
});

// BE-M2-CIDR01 fail-closed: an internal range the parser cannot read (not expected from a PostgreSQL cidr column) must
// not become a 500 or a silent mismatch. The request is refused with 503 unavailable before quota or storage, the
// browser gets CORS for the verified Origin (SDK retries once, ingest-api.md), and only the site id is logged.
describe('POST /api/v1/collect with an unparsable stored internal range', () => {
  it('→ 503 unavailable, nothing stored or counted, warn internal_range_invalid', async () => {
    const SITE = '00000000-0000-4000-8000-000000000100';
    const db = fakeDb((sql) =>
      /from site_keys/.test(sql)
        ? [{ site_id: SITE, key_id: '00000000-0000-4000-8000-000000000200', timezone: 'UTC', settings: {}, origins: ['https://site-one.example'], ranges: ['not-a-cidr'], ckeys: {} }]
        : [],
    );
    const lines: string[] = [];
    const deps = fakeDeps({ db, stage: 'M2', logger: createLogger((l) => lines.push(l)) });
    const r = await post(createApp(deps), env());
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: 'unavailable' });
    expect(r.headers.get('access-control-allow-origin')).toBe('https://site-one.example');
    expect(db.calls.some((s) => /insert into|site_daily_usage|ingest_rejections/.test(s))).toBe(false);
    const warn = lines.map((l) => JSON.parse(l)).filter((j) => j.event === 'internal_range_invalid');
    expect(warn).toHaveLength(1);
    expect(Object.keys(warn[0]).sort()).toEqual(['event', 'level', 'site_id', 't']);
    expect(warn[0]).toMatchObject({ level: 'warn', site_id: SITE });
    expect(lines.join('\n')).not.toContain('not-a-cidr');
  });
});
