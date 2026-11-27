// backend-test-plan §0b on the real HTTP server (raw request line byte-exact): I-QPATH-04..08 and S-STATIC-04a are
// rejected by the raw guard with 400 before routing, auth or any DB query, on both M1 and M2 apps. I-QPATH-09/10
// (404 site access, 401 without a cookie) are asserted in detail by tests/query (agreed with query t1xs).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../support/db.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';

describe('opaque page key guard over real HTTP (I-QPATH-04..08, S-STATIC-04a)', () => {
  let db: TestDb;
  let servers: TestServer[];
  beforeAll(async () => {
    db = await createTestDb();
    servers = [await startTestServer(db, { stage: 'M1' }), await startTestServer(db, { stage: 'M2' })];
  });
  afterAll(async () => {
    for (const s of servers) await s.close();
    await db.drop();
  });

  const bad = [
    `/api/v1/sites/${S1}/pages/%2F..%2F..%2Fapi%2Fv1%2Fsites/sections`, // 04
    `/api/v1/sites/${S1}/pages/%252Fprojects/sections`, // 05
    `/api/v1/sites/${S1}/pages/%2Fa%00/sections`, `/api/v1/sites/${S1}/pages/%2Fa%0A/sections`, // 06
    `/api/v1/sites/${S1}/pages/%2Fa%5Cb/sections`, `/api/v1/sites/${S1}/pages/%2Fa%E2%80%A8/sections`,
    `/api/v1/sites/${S1}/pages/%2F${'a'.repeat(512)}/sections`,
    `/api/v1/sites/${S1}/pages//projects/sections`, `/api/v1/sites/${S1}/pages/projects/sections`, // 07
    `/api%2Fv1%2Fsites/${S1}/pages/%2Fp/sections`, `/api/v1/sites/${S1}%2F..%2F${S2}/pages/%2Fp/sections`, // 08
    `/api/v1/sites/${S1}/pages/%2Fp/sections%2F..`,
    '/%2e%2e/secret', '/assets/..%2f..', '/%2Fapi/v1/sites', // S-STATIC-04a
  ];

  it('every malformed key or encoding outside the key → 400 bad_request on M1 and M2 apps', async () => {
    for (const srv of servers) {
      for (const p of bad) {
        const r = await srv.req('GET', p);
        expect([r.status, r.json()], p).toEqual([400, { error: 'bad_request' }]);
      }
    }
  });
  it('a well-formed key passes the guard: M1 app → JSON 404 (no route), M2 app → the query route (401 without a cookie)', async () => {
    const [m1, m2] = servers;
    for (const p of [`/api/v1/sites/${S1}/pages/%2Fprojects/sections`, `/api/v1/sites/${S1}/pages/%2F/transitions`]) {
      const a = await m1!.req('GET', p);
      expect([a.status, a.json()], p).toEqual([404, { error: 'not_found' }]);
      const b = await m2!.req('GET', p);
      expect([b.status, b.json()], p).toEqual([401, { error: 'unauthenticated' }]);
    }
  });
});
