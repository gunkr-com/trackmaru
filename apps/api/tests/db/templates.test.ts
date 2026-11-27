// I-TEST-01 (parent review): concurrent vitest invocations must not recreate or drop each other's templates.
// Each invocation gets its own prefix (project + pid + random); teardown removes only that prefix's databases.
import { afterAll, describe, expect, inject, it } from 'vitest';
import { createTestDb } from '../support/db.ts';
import { adminQuery, cleanupPrefix, newRunPrefix, prepareTemplates } from '../support/pg-templates.ts';

const listDbs = async (like: string) =>
  (await adminQuery('postgres', 'select datname from pg_database where datname like $1 order by 1', [`${like}%`])).rows.map((r) => r.datname);

describe('per-invocation template isolation', () => {
  const other = newRunPrefix('int');
  afterAll(() => cleanupPrefix(other));

  it('this run uses a unique prefix', () => {
    expect(inject('tplPrefix')).toMatch(/^tm_tpl_int_\d+_[0-9a-f]{8}$/);
    expect(other).not.toBe(inject('tplPrefix'));
  });

  it('clones are named under the run prefix', async () => {
    const db = await createTestDb();
    try {
      expect(db.name.startsWith(`${inject('tplPrefix')}_c`)).toBe(true);
    } finally {
      await db.drop();
    }
  });

  // I-TEST-02 (found 2026-11-14 with 3 concurrent `vitest run`s): init.sql's GRANT CONNECT ON DATABASE trackmaru updates
  // one shared pg_database row, so concurrent prepareTemplates from different runs failed with XX000
  // "tuple concurrently updated". Several runs preparing at the same moment must all succeed.
  // One round of 6 is enough: without the lock, every observed round of 6 failed 2–3 of them (11-itest02-red.txt and
  // the SDK stop hook at 21:22). More rounds only add DB load for other workers' parallel runs.
  it('concurrent prepareTemplates from several runs all succeed (no "tuple concurrently updated")', async () => {
    const prefixes = Array.from({ length: 6 }, () => newRunPrefix('int'));
    try {
      const results = await Promise.allSettled(prefixes.map((p) => prepareTemplates(p)));
      const errors = results.flatMap((r) => (r.status === 'rejected' ? [String((r.reason as Error).message)] : []));
      expect(errors).toEqual([]);
      for (const p of prefixes) expect(await listDbs(p)).toEqual([`${p}_base`, `${p}_mig`]);
    } finally {
      for (const p of prefixes) await cleanupPrefix(p);
    }
  }, 60_000);

  it("another run's prepare + cleanup leaves this run's templates and clones untouched", async () => {
    const mine = inject('tplPrefix');
    const live = await createTestDb();
    try {
      // Other test files of this run create clones concurrently, so check presence, not list equality.
      const mustSurvive = [`${mine}_base`, `${mine}_mig`, live.name];
      expect(await listDbs(mine)).toEqual(expect.arrayContaining(mustSurvive));
      await prepareTemplates(other);
      expect(await listDbs(other)).toEqual([`${other}_base`, `${other}_mig`]);
      await cleanupPrefix(other);
      expect(await listDbs(other)).toEqual([]);
      expect(await listDbs(mine)).toEqual(expect.arrayContaining(mustSurvive));
      expect((await live.admin('select 1 as ok')).rows[0]).toEqual({ ok: 1 });
    } finally {
      await live.drop();
    }
  });
});
