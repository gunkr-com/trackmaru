// Q10 / ADR-015: the test server always passes a stage explicitly. Without the option it passes DEFAULT_STAGE (the
// single switch point, 'M1' until the parent-approved switch); M1-intent tests pin { stage: 'M1' } (contract: M2-only
// endpoints are 404 on an M1 server).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_STAGE, stageOf } from '../../src/types.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

describe('stage option on the test server', () => {
  let db: TestDb;
  let def: TestServer;
  let m1: TestServer;
  let m2: TestServer;
  beforeAll(async () => {
    db = await createTestDb();
    def = await startTestServer(db);
    m1 = await startTestServer(db, { stage: 'M1' });
    m2 = await startTestServer(db, { stage: 'M2' });
  });
  afterAll(async () => {
    await def.close();
    await m1.close();
    await m2.close();
    await db.drop();
  });

  it('without the option the server passes DEFAULT_STAGE explicitly in its AppDeps', () => {
    expect(def.deps.stage).toBe(DEFAULT_STAGE);
    expect(stageOf(def.deps)).toBe(DEFAULT_STAGE);
  });
  it("{ stage: 'M1' } builds an 'M1' app, { stage: 'M2' } an 'M2' app", () => {
    expect(m1.deps.stage).toBe('M1');
    expect(m2.deps.stage).toBe('M2');
  });
  it('the M1 server keeps an M2-only endpoint a JSON 404', async () => {
    const r = await m1.req('GET', '/api/v1/sites/00000000-0000-4000-8000-000000000001/pages/%2F/sections');
    expect(r.status).toBe(404);
    expect(r.json()).toEqual({ error: 'not_found' });
  });
});
