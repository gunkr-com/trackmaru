// A DB connection lost inside Db.tx (backend terminated, network drop) must surface only as that call's rejection:
// no uncaught 'error' event from the checked-out pg client, the broken client is destroyed (not returned to the
// pool), and the pool keeps serving. Found by QA t1z6 through I-DEL-07 ('Connection terminated unexpectedly').
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/db/pool.ts';
import { createTestDb, type TestDb } from '../support/db.ts';

describe('Db.tx with a terminated backend', () => {
  let db: TestDb;
  let app: Db;
  const uncaught: unknown[] = [];
  const onUncaught = (e: unknown) => uncaught.push(e);
  beforeAll(async () => {
    db = await createTestDb();
    app = createDb({ connectionString: db.appUrl, max: 1 });
    process.on('uncaughtException', onUncaught);
  });
  afterAll(async () => {
    process.off('uncaughtException', onUncaught);
    await app.close();
    await db.drop();
  });

  it('rejects the tx, emits nothing uncaught, and the single-connection pool still answers afterwards', async () => {
    let pid = 0;
    await expect(
      app.tx(async (q) => {
        const [me] = await q.query<{ pid: number; d: string }>('select pg_backend_pid() as pid, current_database() as d');
        expect(me!.d).toBe(db.name); // own isolated DB only
        pid = me!.pid;
        await q.query('select pg_terminate_backend(pg_backend_pid())');
      }),
    ).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 200)); // let any late 'error' / 'end' events fire
    expect(uncaught).toEqual([]);
    const [r] = await app.query<{ pid: number }>('select pg_backend_pid() as pid');
    expect(r!.pid).not.toBe(pid); // a fresh connection, not the broken one
  });
});
