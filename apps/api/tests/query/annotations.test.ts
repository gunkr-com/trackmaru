// M2-05 query side: GET …/annotations (I-CFG-04 read) on a stage 'M2' app. Rows are created by the backend admin API
// (manual) and by config changes (config_change, created_by null). Range = the site-local days [from, to] (DB bounds).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { addMember, createSite, setupOwner, type Client } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const valid = (body: unknown) => {
  const v = validator('query-api', 'AnnotationsResponse');
  if (!v(body)) throw new Error(`AnnotationsResponse invalid: ${JSON.stringify(v.errors)}`);
};

describe('annotations (stage M2)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  let site: string;
  const list = async (c: Client, qs: string) => {
    const r = await c.get(`/api/v1/sites/${site}/annotations?${qs}`);
    expect(r.status).toBe(200);
    valid(r.json());
    return r.json();
  };

  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { stage: 'M2' });
    owner = await setupOwner(srv, db);
    site = (await createSite(owner, { name: 'Notes', timezone: 'America/Los_Angeles' })).site.site_id;
    for (const [at, text] of [
      ['2026-11-21T07:00:00Z', 'late evening (11-20 23:00 PST)'],
      ['2026-11-20T18:00:00Z', 'Hero copy changed'],
      ['2026-11-21T09:00:00Z', 'next local day (11-21 01:00 PST)'],
      ['2026-11-20T08:00:00Z', 'local midnight'],
    ]) {
      expect((await owner.post(`/api/v1/sites/${site}/annotations`, { at, text })).status).toBe(201);
    }
    srv.setNow('2026-11-20T20:00:00Z'); // a config change inside the range → automatic annotation
    expect((await owner.post(`/api/v1/sites/${site}/goals`, { name: 'G', kind: 'intent', rule: { type: 'custom', name: 'x' } })).status).toBe(201);
    srv.setNow('2026-11-25T00:00:00Z');
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  it('only annotations inside the site-local days, ordered by at ↑; manual rows carry the author, automatic ones null', async () => {
    const b = await list(owner, 'from=2026-11-20&to=2026-11-20');
    const rows = b.data.annotations as { at: string; kind: string; text: string; created_by: string | null }[];
    expect(rows.map((a) => [a.at, a.kind])).toEqual([
      ['2026-11-20T08:00:00.000Z', 'manual'],
      ['2026-11-20T18:00:00.000Z', 'manual'],
      ['2026-11-20T20:00:00.000Z', 'config_change'],
      ['2026-11-21T07:00:00.000Z', 'manual'],
    ]);
    expect(rows.filter((a) => a.kind === 'manual').every((a) => typeof a.created_by === 'string')).toBe(true);
    expect(rows.find((a) => a.kind === 'config_change')!.created_by).toBeNull();
    expect(b.meta).toMatchObject({ stage: 'M2', unavailable: [], filters: { path_group: null, source: null, device: null } });
  });
  it('limit cuts after ordering; filters are accepted but not applied; viewers can read', async () => {
    expect((await list(owner, 'from=2026-11-20&to=2026-11-20&limit=1')).data.annotations.map((a: { text: string }) => a.text)).toEqual(['local midnight']);
    expect((await list(owner, 'from=2026-11-20&to=2026-11-20&device=mobile')).data.annotations).toHaveLength(4);
    const viewer = await addMember(owner, site, 'viewer_notes', 'viewer');
    expect((await list(viewer, 'from=2026-11-21&to=2026-11-21')).data.annotations.map((a: { text: string }) => a.text)).toEqual(['next local day (11-21 01:00 PST)']);
  });
  it('the default (M1) app has no annotations query route → JSON 404', async () => {
    const m1db = await createTestDb();
    const m1 = await startTestServer(m1db, { stage: 'M1' });
    try {
      const o = await setupOwner(m1, m1db);
      const s = (await createSite(o, { name: 'M1', timezone: 'UTC' })).site.site_id;
      expect((await o.get(`/api/v1/sites/${s}/annotations?from=2026-11-20&to=2026-11-20`)).status).toBe(404);
    } finally {
      await m1.close();
      await m1db.drop();
    }
  });
});
