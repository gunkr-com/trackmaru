// OWNKEY-API01 on real HTTP + real PostgreSQL: contract-valid keys named like Object.prototype members
// (`__proto__`, `constructor`; pattern ^[a-z0-9_]{1,32}$) survive registration load (resolveKey), custom attrs
// filtering and query sanitising as own properties, and unregistered ones are counted as prop_unregistered.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/pool.ts';
import { resolveKey } from '../../src/ingest/store.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { envelope, seedSite, type SeededSite } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const R = Date.parse('2026-11-20T18:00:00Z');
const ORIGIN = 'https://site-one.example';

describe('OWNKEY-API01 prototype-named keys end to end', () => {
  let db: TestDb;
  let srv: TestServer;
  let reg: SeededSite;
  let bare: SeededSite;
  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { now: '2026-11-20T18:00:00Z' });
    reg = await seedSite(db, {
      tz: 'UTC', origins: [ORIGIN],
      custom_prop_keys: [{ key: '__proto__', type: 'slug' }, { key: 'constructor', type: 'bool' }],
    });
    await db.admin(`update trackmaru.sites set settings = $2::jsonb where site_id = $1`, [reg.siteId, JSON.stringify({ query_allow: ['__proto__', 'constructor'] })]);
    bare = await seedSite(db, { tz: 'UTC', origins: [ORIGIN], custom_prop_keys: [{ key: 'plan', type: 'slug' }] });
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  const send = (site: SeededSite, events: unknown[]) =>
    srv.req('POST', '/api/v1/collect', {
      headers: { 'content-type': 'text/plain;charset=UTF-8', origin: ORIGIN, 'user-agent': 'Mozilla/5.0' },
      body: envelope(site.key, R, events),
    });
  const ids = () => ({ anon: randomUUID(), idp: 'persistent', sess: randomUUID(), page: randomUUID() });
  const row = async (site: SeededSite, id: string) =>
    (await db.admin('select query, props from trackmaru.events where site_id = $1 and event_id = $2', [site.siteId, id])).rows[0] as
      { query: Record<string, unknown> | null; props: { attrs?: Record<string, unknown> } };
  const quality = async (site: SeededSite) =>
    (await db.admin('select counter, n::int as n from trackmaru.data_quality_counters where site_id = $1 order by counter', [site.siteId])).rows;

  it('resolveKey loads registered prototype-named keys as own properties', async () => {
    const app = createDb({ connectionString: db.appUrl, max: 1 });
    try {
      const k = await resolveKey(app, reg.key);
      expect(Object.hasOwn(k!.customKeys, '__proto__')).toBe(true);
      expect(Object.getOwnPropertyDescriptor(k!.customKeys, '__proto__')?.value).toBe('slug');
      expect(Object.hasOwn(k!.customKeys, 'constructor')).toBe(true);
      expect(k!.customKeys.constructor).toBe('bool');
      const b = await resolveKey(app, bare.key);
      expect(Object.keys(b!.customKeys)).toEqual(['plan']);
    } finally {
      await app.close();
    }
  });

  it('registered __proto__ / constructor attrs and allowed query keys are stored exactly; no drop counters', async () => {
    const b = ids();
    const pv = { ...b, id: randomUUID(), seq: 1, type: 'pageview', ts: R, path: '/', props: { q: JSON.parse('{"__proto__":"spring","constructor":"b","utm_source":"s"}'), ref: null, nav: 'initial', vw: 'lg' } };
    const cu = { ...b, id: randomUUID(), seq: 2, type: 'custom', ts: R, path: '/', props: { name: 'signup', attrs: JSON.parse('{"__proto__":"basic","constructor":true}') } };
    const res = await send(reg, [pv, cu]);
    expect(res.status).toBe(202);
    expect(res.json()).toEqual({ accepted: 2, rejected: [] });

    const q = (await row(reg, pv.id)).query!;
    expect(Object.hasOwn(q, '__proto__')).toBe(true);
    expect(Object.getOwnPropertyDescriptor(q, '__proto__')?.value).toBe('spring');
    expect(q.constructor).toBe('b');
    expect(q.utm_source).toBe('s');

    const attrs = (await row(reg, cu.id)).props.attrs!;
    expect(Object.hasOwn(attrs, '__proto__')).toBe(true);
    expect(Object.getOwnPropertyDescriptor(attrs, '__proto__')?.value).toBe('basic');
    expect(Object.hasOwn(attrs, 'constructor')).toBe(true);
    expect(attrs.constructor).toBe(true);
    expect(Object.keys(attrs).sort()).toEqual(['__proto__', 'constructor']);
    expect(await quality(reg)).toEqual([]);
  });

  it('unregistered __proto__ / constructor are dropped and counted as prop_unregistered (not prop_invalid)', async () => {
    const b = ids();
    const cu = { ...b, id: randomUUID(), seq: 1, type: 'custom', ts: R, path: '/', props: { name: 'signup', attrs: JSON.parse('{"__proto__":"x","constructor":"y","plan":"basic"}') } };
    const res = await send(bare, [cu]);
    expect(res.json()).toEqual({ accepted: 1, rejected: [] });
    expect(JSON.stringify((await row(bare, cu.id)).props.attrs)).toBe('{"plan":"basic"}');
    expect(await quality(bare)).toEqual([{ counter: 'prop_unregistered', n: 2 }]);
  });
});
