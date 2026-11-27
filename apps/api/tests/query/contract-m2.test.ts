// I-CONTRACT-M2 gate (backend-test-plan §3 공통): on a stage 'M2' app every query endpoint answers a contract-valid
// response with meta.stage 'M2' and an EMPTY meta.unavailable, and the overview M2 fields are filled (non-null where a
// value exists). This is the precondition for the single default-stage switch (agreed with the parent; not done here).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { createSite, setupOwner, type Client } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { deliver, loadFixture } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const ENDPOINTS: [string, string][] = [
  ['overview', 'OverviewResponse'],
  ['pages', 'PagesResponse'],
  ['pages/%2F/sections', 'SectionsResponse'],
  ['pages/%2F/transitions', 'TransitionsResponse'],
  ['sources', 'SourcesResponse'],
  ['devices', 'DevicesResponse'],
  ['goal-metrics', 'GoalMetricsResponse'],
  ['data-quality', 'DataQualityResponse'],
  ['annotations', 'AnnotationsResponse'],
];

describe('I-CONTRACT-M2', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  let site: string;
  const fx = loadFixture('FX-01');

  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { stage: 'M2' });
    owner = await setupOwner(srv, db);
    const r = await createSite(owner, { name: 'S1', timezone: fx.sites![0]!.tz, origins: fx.sites![0]!.origins });
    site = r.site.site_id;
    const seeded = { siteId: site, key: r.key.public_key, keyId: r.key.key_id, tz: fx.sites![0]!.tz, origins: fx.sites![0]!.origins ?? [] };
    for (const b of fx.batches!) expect((await deliver(srv, b, { S1: seeded })).status).toBe(202);
    srv.setNow(fx.now!);
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  it.each(ENDPOINTS)('%s → %s, stage M2, unavailable []', async (ep, def) => {
    for (const qs of ['from=2026-11-20&to=2026-11-20', 'from=2026-11-20&to=2026-11-20&compare=previous&interval=hour']) {
      const r = await owner.get(`/api/v1/sites/${site}/${ep}?${qs}`);
      expect(r.status, `${ep}?${qs}`).toBe(200);
      const v = validator('query-api', def);
      if (!v(r.json())) throw new Error(`${ep}: ${JSON.stringify(v.errors)}`);
      expect(r.json().meta).toMatchObject({ stage: 'M2', unavailable: [] });
      expect(r.json().meta.coverage.engagement_coverage).not.toBeNull();
    }
  });
  it('overview M2 fields are values, not placeholders', async () => {
    const b = (await owner.get(`/api/v1/sites/${site}/overview?from=2026-11-20&to=2026-11-20&compare=previous`)).json();
    for (const f of ['engaged', 'session_active_ms_median', 'memory_id']) expect(b.data.session_basis[f], f).not.toBeNull();
    expect(b.data.compare).not.toBeNull();
    expect(b.meta.compare).toEqual({ from: '2026-11-19', to: '2026-11-19' });
  });
});
