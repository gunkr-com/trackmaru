// M3-09 AGY review M1 (agy-m3-export-r1 §4.1): every export kind reads the site (existence, deletion state, timezone)
// and all of its data inside ONE read-only REPEATABLE READ snapshot — never the earlier site-access context.
// Changes are committed right after site access (the export's own DB calls are wrapped; site access keeps the
// pool it was mounted with), the window the review reproduced.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Db, Queryable } from '../../src/db/pool.ts';
import { planFor } from '../../src/export/csv.ts';
import { Client, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { deliver, loadFixture, type SeededSite } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';
import { restore } from './support/csv-restore.ts';

const fx = loadFixture('FX-01');
const RANGE = 'from=2026-11-20&to=2026-11-20';
const KINDS = ['kind=events&' + RANGE, 'kind=config', `kind=query_csv&endpoint=overview&${RANGE}`,
  `kind=query_csv&endpoint=sections&${RANGE}&path=%2F`];

describe('export snapshot: site state and data from one RR read-only transaction (all kinds)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  let real: Db;
  let n = 0;
  const exp = (siteId: string, qs: string) => srv.req('GET', `/api/v1/sites/${siteId}/export?${qs}`, { headers: { cookie: `tm_session=${owner.cookie}` } });

  async function seeded(): Promise<SeededSite> {
    const s = fx.sites![0]!;
    const r = await createSite(owner, { name: `S${++n}`, timezone: s.tz, origins: s.origins ?? [] });
    const site = { siteId: r.site.site_id, key: r.key.public_key, keyId: r.key.key_id, tz: s.tz, origins: s.origins ?? [] };
    for (const b of fx.batches!) expect((await deliver(srv, b, { S1: site })).status).toBe(202);
    srv.setNow(fx.now!);
    await owner.get('/api/v1/auth/me');
    return site;
  }

  // Patches the app's one pool object (session loading, site access and the export all call it). Calls are passed
  // through untouched until site access's own query (site_members) has returned; from then on every export DB call
  // is counted, and `onCall(i)` runs before the i-th one (0-based, autocommit and in-transaction alike) and may
  // commit through db.admin — i.e. strictly after site access, before or during the export's reads.
  let orig: Pick<Db, 'query' | 'tx'> | null = null;
  function wrap(onCall: (i: number) => Promise<void> = async () => {}) {
    const seen = { autocommit: 0, tx: 0, txFirst: [] as string[] };
    const o = (orig = { query: real.query, tx: real.tx });
    let armed = false;
    let i = 0;
    const step = () => onCall(i++);
    real.query = (async (sql: string, params?: unknown[]) => {
      if (!armed) {
        const rows = await o.query(sql, params);
        if (sql.includes('site_members')) armed = true;
        return rows;
      }
      await step();
      seen.autocommit++;
      return o.query(sql, params);
    }) as Db['query'];
    real.tx = ((fn: (q: Queryable) => Promise<unknown>) => {
      if (!armed) return o.tx(fn);
      seen.tx++;
      let first = true;
      return o.tx((q) => fn({
        async query(sql, params) {
          if (first) seen.txFirst.push(sql);
          first = false;
          await step();
          return q.query(sql, params);
        },
      }));
    }) as Db['tx'];
    return seen;
  }
  const unwrap = () => {
    if (orig) Object.assign(real, orig);
    orig = null;
  };

  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { stage: 'M2' });
    real = srv.deps.db;
    owner = await setupOwner(srv, db);
  });
  afterEach(unwrap);
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  it('every kind runs no autocommit read: exactly one transaction, opened with repeatable read, read only', async () => {
    const s = await seeded();
    for (const qs of KINDS) {
      const seen = wrap();
      const r = await exp(s.siteId, qs);
      expect(r.status, qs).toBe(200);
      expect({ qs, ...seen }).toEqual({ qs, autocommit: 0, tx: 1, txFirst: ['set transaction isolation level repeatable read, read only'] });
    }
  });

  it('query_csv: a timezone change committed after site access → the CSV uses the snapshot timezone (= the API after the change)', async () => {
    const s = await seeded();
    const before = (await owner.get(`/api/v1/sites/${s.siteId}/overview?${RANGE}`)).json().data;
    wrap(async (i) => {
      if (i === 0) await db.admin(`update trackmaru.sites set timezone = 'Pacific/Kiritimati' where site_id = $1`, [s.siteId]);
    });
    const r = await exp(s.siteId, `kind=query_csv&endpoint=overview&${RANGE}`);
    unwrap();
    const after = (await owner.get(`/api/v1/sites/${s.siteId}/overview?${RANGE}`)).json().data;
    expect(after).not.toEqual(before); // the timezone really moves the day (meaningful comparison)
    expect(r.status).toBe(200);
    expect(restore(planFor('overview'), r.text)).toEqual(after);
  });

  it('query_csv: a hard site delete committed after site access → 404 not_found (like events / config), no CSV', async () => {
    const s = await seeded();
    wrap(async (i) => {
      if (i === 0) await db.admin('delete from trackmaru.sites where site_id = $1', [s.siteId]);
    });
    const r = await exp(s.siteId, `kind=query_csv&endpoint=overview&${RANGE}`);
    expect(r.status).toBe(404);
    expect(r.json()).toEqual({ error: 'not_found' });
    expect(r.headers['content-disposition']).toBeUndefined();
  });

  it('every kind: deleted_at set after site access (deletion state, not only existence) → 404 not_found', async () => {
    const s = await seeded();
    for (const qs of KINDS) {
      await db.admin('update trackmaru.sites set deleted_at = null where site_id = $1', [s.siteId]);
      wrap(async (i) => {
        if (i === 0) await db.admin('update trackmaru.sites set deleted_at = now() where site_id = $1', [s.siteId]);
      });
      const r = await exp(s.siteId, qs);
      expect(r.status, qs).toBe(404);
      expect(r.json(), qs).toEqual({ error: 'not_found' });
    }
  });

  it('query_csv: data deleted mid-handler (after the snapshot started) is still in the CSV = the API before the delete', async () => {
    const s = await seeded();
    const before = (await owner.get(`/api/v1/sites/${s.siteId}/overview?${RANGE}`)).json().data;
    wrap(async (i) => {
      if (i === 3) await db.admin('delete from trackmaru.events where site_id = $1', [s.siteId]);
    });
    const r = await exp(s.siteId, `kind=query_csv&endpoint=overview&${RANGE}`);
    unwrap();
    const after = (await owner.get(`/api/v1/sites/${s.siteId}/overview?${RANGE}`)).json().data;
    expect(after).not.toEqual(before); // the delete really happened
    expect(r.status).toBe(200);
    expect(restore(planFor('overview'), r.text)).toEqual(before);
  });
});
