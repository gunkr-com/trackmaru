// M3-09 I-EXP-04 through the REAL deletion path (backend M3-01): a real ledger in a temp dir, POST visitor-deletions
// and DELETE site (confirm_name). Deleted visitors / sites never appear in any export kind afterwards.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { deliver, loadFixture } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';
import { parseCsv } from './support/csv-restore.ts';

const fx = loadFixture('FX-01');
const RANGE = 'from=2026-11-20&to=2026-11-20';
const PREFIX = join(tmpdir(), 'tm-t1xs-export-del-');
const DELETED = '00000000-0000-4000-8000-000000000012'; // FX-01 visitor of session s22
const KEPT = '00000000-0000-4000-8000-000000000011';

describe('I-EXP-04 deletions via the real ledger and admin API', () => {
  let dir: string;
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  let s1: string;
  let s2: string;
  const exp = (site: string, qs: string) => srv.req('GET', `/api/v1/sites/${site}/export?${qs}`, { headers: { cookie: `tm_session=${owner.cookie}` } });
  const events = async (site: string) => {
    const t = (await exp(site, `kind=events&${RANGE}`)).text;
    return t.slice(0, -1).split('\n').slice(1).map((l) => JSON.parse(l) as { anon_id: string; session_id: string });
  };

  beforeAll(async () => {
    dir = mkdtempSync(PREFIX);
    db = await createTestDb();
    srv = await startTestServer(db, { stage: 'M2', ledger: { dir } });
    owner = await setupOwner(srv, db);
    const s = fx.sites![0]!;
    const a = await createSite(owner, { name: 'S1', timezone: s.tz, origins: s.origins ?? [] });
    const b = await createSite(owner, { name: 'S2', timezone: s.tz, origins: s.origins ?? [] });
    s1 = a.site.site_id;
    s2 = b.site.site_id;
    for (const [site, key] of [[s1, a.key.public_key], [s2, b.key.public_key]] as const) {
      for (const batch of fx.batches!) expect((await deliver(srv, batch, { S1: { siteId: site, key, keyId: '', tz: s.tz, origins: [] } })).status).toBe(202);
    }
    srv.setNow(fx.now!);
    await owner.get('/api/v1/auth/me');
  });
  afterAll(async () => {
    await srv.close().catch(() => {});
    await db.drop();
    if (dir.startsWith(PREFIX) && existsSync(dir)) rmSync(dir, { recursive: true });
  });

  it('before: the visitor is in the export (the deletion below is meaningful)', async () => {
    expect((await events(s1)).some((r) => r.anon_id === DELETED)).toBe(true);
  });

  it('POST visitor-deletions (202 after ledger fsync + DB commit) → absent from events and from query_csv numbers', async () => {
    const r = await owner.post(`/api/v1/sites/${s1}/visitor-deletions`, { anon_id: DELETED });
    expect(r.status).toBe(202);
    const rows = await events(s1);
    expect(rows.filter((x) => x.anon_id === DELETED)).toEqual([]);
    expect(rows.some((x) => x.anon_id === KEPT)).toBe(true);
    // FX-01 had 3 sessions / 2 visitors; without the deleted visitor (session s22): 2 sessions / 1 visitor.
    const csv = parseCsv((await exp(s1, `kind=query_csv&endpoint=overview&${RANGE}`)).text);
    const h = csv[0]!;
    expect([csv[1]![h.indexOf('session_basis.sessions')], csv[1]![h.indexOf('session_basis.visitors')]]).toEqual(['2', '1']);
    // the other site is untouched by a deletion scoped to S1
    expect((await events(s2)).some((x) => x.anon_id === DELETED)).toBe(true);
  });

  it('DELETE site (confirm_name) → every export kind answers 404 like an unknown site', async () => {
    const r = await owner.del(`/api/v1/sites/${s2}`, { 'content-type': 'application/json' });
    expect(r.status).toBe(400); // no body: the confirmation is required, nothing deleted yet
    const ok = await owner.call('DELETE', `/api/v1/sites/${s2}`, { confirm_name: 'S2' });
    expect(ok.status).toBeLessThan(300);
    for (const qs of [`kind=events&${RANGE}`, 'kind=config', `kind=query_csv&endpoint=overview&${RANGE}`]) {
      const g = await exp(s2, qs);
      expect(g.status, qs).toBe(404);
      expect(g.json()).toEqual({ error: 'not_found' });
    }
    expect(Number((await db.admin(`select count(*)::int as n from trackmaru.events where site_id = $1`, [s2])).rows[0]!.n)).toBe(0);
  });
});
