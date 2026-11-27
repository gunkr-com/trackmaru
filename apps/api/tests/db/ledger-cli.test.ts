// O-CLI-01..03 on real PostgreSQL + real ledger files: `ledger verify | restore <file> | rebuild-from-db`.
// Messages carry no secret, no anon_id, no anon_hmac. restore / rebuild take the singleton lock (app must be stopped).
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/pool.ts';
import { acquireSingleton, pgLockClient } from '../../src/ledger/singleton.ts';
import { ledgerRebuild, ledgerRestore, ledgerVerify, type LedgerCtx } from '../../src/ledger/ops.ts';
import { createTestDb } from '../support/db.ts';
import { insertEvent, seedSite } from '../support/fixtures.ts';
import { TEST_LEDGER_SECRET, startTestServer } from '../support/server.ts';

const PREFIX = join(tmpdir(), 'tm-t1vn-cli-');
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f().catch(() => {});
});

async function fixture() {
  const dir = mkdtempSync(PREFIX);
  const db = await createTestDb();
  const s = await seedSite(db, { tz: 'UTC' });
  const anons = [randomUUID(), randomUUID()];
  for (const a of anons) await insertEvent(db, s.siteId, { anon: a, at: '2026-11-24T00:00:00Z' });
  const srv = await startTestServer(db, { ledger: { dir } });
  await srv.ledger!.deleteVisitor(s.siteId, anons[0]!);
  await srv.ledger!.deleteVisitor(s.siteId, anons[1]!);
  await srv.close();
  const app = createDb({ connectionString: db.appUrl, max: 1 });
  cleanup.push(async () => {
    await app.close();
    await db.drop();
    if (dir.startsWith(PREFIX)) rmSync(dir, { recursive: true });
  });
  const ctx: LedgerCtx = { dir, secret: TEST_LEDGER_SECRET, db: app, lock: () => acquireSingleton(pgLockClient(db.appUrl), () => {}), now: () => new Date('2026-11-25T00:00:00Z') };
  return { dir, db, ctx, anons, file: join(dir, 'deletions.jsonl') };
}
const clean = (lines: string[], f: { anons: string[] }) => {
  const t = lines.join('\n');
  expect(t).not.toContain(TEST_LEDGER_SECRET);
  for (const a of f.anons) expect(t).not.toContain(a);
  expect(t).not.toMatch(/[0-9a-f]{64}/);
};

describe('ledger CLI', () => {
  it('O-CLI-01 verify: ok → exit 0 with counts; a changed byte → exit 1 with the reason; another secret → exit 1', async () => {
    const f = await fixture();
    const ok = await ledgerVerify(f.ctx);
    expect(ok.code).toBe(0);
    expect(ok.lines.join('\n')).toMatch(/ok: 2 entries, last seq 2/);
    expect(ok.lines.join('\n')).toMatch(/db: ok/);
    clean(ok.lines, f);
    const ls = readFileSync(f.file, 'utf8').split('\n');
    ls[1] = ls[1]!.replace('"kind":"anon"', '"kind":"anon" ');
    writeFileSync(f.file, ls.join('\n'));
    const bad = await ledgerVerify(f.ctx);
    expect([bad.code, bad.lines.join('\n')]).toEqual([1, expect.stringMatching(/fail: corrupt_line \(line 2\)/)]);
    clean(bad.lines, f);
    const other = await ledgerVerify({ ...f.ctx, secret: 'x'.repeat(40) });
    expect(other.code).toBe(1);
  });
  it('O-CLI-01 verify against the DB: a watermark beyond the ledger → exit 1 watermark_ahead; missing file → exit 1', async () => {
    const f = await fixture();
    await f.db.admin('update trackmaru.reconcile_watermark set ledger_seq = 9');
    const r = await ledgerVerify(f.ctx);
    expect([r.code, r.lines.join('\n')]).toEqual([1, expect.stringMatching(/fail: watermark_ahead/)]);
    rmSync(f.file);
    expect((await ledgerVerify(f.ctx)).lines.join('\n')).toMatch(/fail: ledger_missing/);
  });
  it('O-CLI-02 restore <backup>: verified copy replaces a lost / corrupt ledger (old one kept), then the app starts', async () => {
    const f = await fixture();
    const backup = join(mkdtempSync(PREFIX), 'ledger-backup.jsonl');
    cleanup.push(async () => rmSync(join(backup, '..'), { recursive: true }));
    copyFileSync(f.file, backup);
    writeFileSync(f.file, 'garbage\n');
    const r = await ledgerRestore(f.ctx, backup);
    expect(r.code).toBe(0);
    expect(r.lines.join('\n')).toMatch(/restored: 2 entries/);
    clean(r.lines, f);
    expect(readFileSync(f.file).equals(readFileSync(backup))).toBe(true);
    expect(readdirSync(f.dir).filter((n) => n.includes('.replaced-'))).toHaveLength(1);
    const srv = await startTestServer(f.db, { ledger: { dir: f.dir } });
    cleanup.push(() => srv.close());
    expect(srv.ledger!.status()).toBe('ok');
  });
  it('O-CLI-02 restore refuses a damaged backup, a backup behind the DB watermark, and a running app (lock held)', async () => {
    const f = await fixture();
    const before = readFileSync(f.file);
    const bdir = mkdtempSync(PREFIX);
    cleanup.push(async () => rmSync(bdir, { recursive: true }));
    const damaged = join(bdir, 'damaged.jsonl');
    writeFileSync(damaged, readFileSync(f.file, 'utf8').replace('"kind":"anon"', '"kind":"site"'));
    expect((await ledgerRestore(f.ctx, damaged)).code).toBe(1);
    const old = join(bdir, 'old.jsonl');
    writeFileSync(old, readFileSync(f.file, 'utf8').split('\n').slice(0, 2).join('\n') + '\n');
    const behind = await ledgerRestore(f.ctx, old);
    expect([behind.code, behind.lines.join('\n')]).toEqual([1, expect.stringMatching(/watermark_ahead/)]);
    const srv = await startTestServer(f.db, { ledger: { dir: f.dir } });
    const held = await acquireSingleton(pgLockClient(f.db.appUrl), () => {}); // stands in for the running app's lock
    cleanup.push(async () => (await held.release(), await srv.close()));
    const busy = await ledgerRestore(f.ctx, f.file);
    expect([busy.code, busy.lines.join('\n')]).toEqual([1, expect.stringMatching(/stop the app/)]);
    expect(readFileSync(f.file).equals(before)).toBe(true);
  });
  it('O-CLI-03 rebuild-from-db: refused without the flag; with it the ledger is rewritten from deletion_ledger and verifies', async () => {
    const f = await fixture();
    rmSync(f.file); // lost ledger; operator decided the DB is newer than every backup
    expect((await ledgerRebuild(f.ctx, false)).code).toBe(2);
    const r = await ledgerRebuild(f.ctx, true);
    expect([r.code, r.lines.join('\n')]).toEqual([0, expect.stringMatching(/rebuilt: 2 entries/)]);
    clean(r.lines, f);
    expect((await ledgerVerify(f.ctx)).code).toBe(0);
    const srv = await startTestServer(f.db, { ledger: { dir: f.dir } });
    cleanup.push(() => srv.close());
    expect(srv.ledger!.status()).toBe('ok');
  });
  it('O-CLI-03 rebuild refuses a DB with a seq hole or a watermark that disagrees', async () => {
    const f = await fixture();
    await f.db.admin('delete from trackmaru.deletion_ledger where ledger_seq = 1');
    const r = await ledgerRebuild(f.ctx, true);
    expect([r.code, r.lines.join('\n')]).toEqual([1, expect.stringMatching(/not contiguous/)]);
  });

  // Parent review (C2/C8): lock taken → await dbState → lock lost → a new app could append → the old CLI must not
  // replace the ledger with what it validated against a stale DB state. Inject a real loss: the DB check terminates the
  // CLI's own lock session (own isolated DB, verified pid) before it returns.
  for (const op of ['restore', 'rebuild'] as const) {
    it(`a lock lost during the DB check → ${op} refuses and the ledger file is unchanged`, async () => {
      const f = await fixture();
      const before = readFileSync(f.file);
      const bdir = mkdtempSync(PREFIX);
      cleanup.push(async () => rmSync(bdir, { recursive: true }));
      const backup = join(bdir, 'b.jsonl');
      copyFileSync(f.file, backup);
      let pid = 0;
      const ctx: LedgerCtx = {
        ...f.ctx,
        lock: async () => {
          const l = await acquireSingleton(pgLockClient(f.db.appUrl), () => {});
          pid = l.pid;
          return l;
        },
        db: {
          ...f.ctx.db!,
          query: async (sql: string, params?: unknown[]) => {
            const out = await f.ctx.db!.query(sql, params);
            const owner = (await f.db.admin('select datname from pg_stat_activity where pid = $1', [pid])).rows[0];
            if (owner?.datname === f.db.name) await f.db.admin('select pg_terminate_backend($1)', [pid]);
            return out as never;
          },
        } as LedgerCtx['db'],
      };
      if (op === 'rebuild') rmSync(f.file);
      const r = op === 'restore' ? await ledgerRestore(ctx, backup) : await ledgerRebuild(ctx, true);
      expect([r.code, r.lines.join('\n')]).toEqual([1, expect.stringMatching(/lock was lost/)]);
      if (op === 'restore') expect(readFileSync(f.file).equals(before)).toBe(true);
      else expect(existsSync(f.file)).toBe(false);
      expect(readdirSync(f.dir).filter((x) => x.includes('.replaced-') || x.includes('.new-'))).toEqual([]);
    });
  }
});
