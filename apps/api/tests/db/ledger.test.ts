// M3-02 start check on real PostgreSQL + real ledger files (backend-test-plan §4.3): O-START-01..08 (FX-13, FX-15(c)–(g)),
// DB-row cross-check, I-DEL-09 (append-only through +37 / +400 days), parent P03 (restore → replay → one retention
// pass before ready) and a real lost singleton lock (the lock session's own backend, verified by DB name and pid).
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/pool.ts';
import { SingletonHeld, acquireSingleton, pgLockClient } from '../../src/ledger/singleton.ts';
import { runRetention } from '../../src/retention/job.ts';
import { replaceLedger } from '../../src/ledger/file.ts';
import { createTestDb, snapshotDb, type TestDb } from '../support/db.ts';
import { envelope, insertEvent, seedSite } from '../support/fixtures.ts';
import { startTestServer, type TestLedger, type TestServer } from '../support/server.ts';

const PREFIX = join(tmpdir(), 'tm-t1vn-start-');
const NOW = '2026-11-25T00:00:00.000Z';
const DAY = 86_400_000;
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f().catch(() => {});
});

async function env() {
  const dir = mkdtempSync(PREFIX);
  const db = await createTestDb();
  cleanup.push(async () => {
    await db.drop();
    if (dir.startsWith(PREFIX)) rmSync(dir, { recursive: true });
  });
  return { dir, db, file: join(dir, 'deletions.jsonl') };
}
async function boot(db: TestDb, dir: string, extra: Omit<TestLedger, 'dir'> = {}, now = NOW): Promise<TestServer> {
  const srv = await startTestServer(db, { now, ledger: { dir, ...extra } });
  cleanup.push(() => srv.close());
  return srv;
}
const close = async (srv: TestServer) => {
  await srv.close();
};
const n = async (db: TestDb, sql: string, p: unknown[] = []) => Number((await db.admin(sql, p)).rows[0]!.n);
const ids = async (db: TestDb) => (await db.admin('select event_id::text id from trackmaru.events order by 1')).rows.map((r) => r.id as string);
const lines = (file: string) => readFileSync(file, 'utf8').split('\n').filter(Boolean);

async function expectFailClosed(srv: TestServer, code: string) {
  expect(srv.ledger!.status()).toBe('fail_closed');
  const r = await srv.req('GET', '/readyz');
  expect([r.status, r.json().checks.ledger]).toEqual([503, 'fail_closed']);
  for (const [m, p] of [['GET', '/api/v1/auth/state'], ['GET', '/api/v1/sites'], ['POST', '/api/v1/collect'], ['GET', `/api/v1/sites/${randomUUID()}/export?kind=config`]] as const) {
    const res = await srv.req(m, p, m === 'POST' ? { headers: { 'content-type': 'text/plain;charset=UTF-8' }, body: envelope('pk_x', Date.now(), []) } : {});
    expect([m, p, res.status, res.json()]).toEqual([m, p, 503, { error: 'unavailable' }]);
  }
  expect((await srv.req('GET', '/healthz')).status).toBe(200);
  expect(srv.logs.some((l) => l.includes('"event":"ledger_fail_closed"') && l.includes(`"code":"${code}"`)), srv.logs.join('\n')).toBe(true);
}

// Two deletions (seq 1 site S3, seq 2 visitor A5 on S1) on a fresh pair; returns what each case needs.
async function twoDeletions() {
  const e = await env();
  const s1 = await seedSite(e.db, { tz: 'UTC', origins: ['https://s1.example'] });
  const s3 = await seedSite(e.db, { tz: 'UTC', origins: ['https://s3.example'] });
  const a5 = randomUUID();
  for (let i = 0; i < 2; i++) await insertEvent(e.db, s1.siteId, { anon: a5, at: '2026-11-24T00:00:00Z' });
  await insertEvent(e.db, s1.siteId, { at: '2026-11-24T00:00:00Z' });
  await insertEvent(e.db, s3.siteId, { at: '2026-11-24T00:00:00Z' });
  const first = await boot(e.db, e.dir);
  await close(first);
  const t0 = await snapshotDb(e.db); // DB backup at t0 (ledger: header only)
  cleanup.push(() => t0.drop());
  const srv = await boot(e.db, e.dir);
  expect(await srv.ledger!.deleteSite(s3.siteId)).toBe(1);
  expect(await srv.ledger!.deleteVisitor(s1.siteId, a5)).toBe(2);
  await close(srv);
  return { ...e, s1, s3, a5, t0 };
}

describe('O-START-01 / FX-13 restore an older DB backup → replay before serving', () => {
  it('watermark 0 < ledger max 2: replays seq 1·2; every API is 503 while replaying; then the t0 copy equals the live DB row for row', async () => {
    const w = await twoDeletions();
    const live = await ids(w.db);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inReplay = new Promise<void>((r) => (entered = r));
    const srv = await boot(w.t0, w.dir, { start: false, hooks: { beforeReplay: async (seq) => { if (seq === 1) { entered(); await gate; } } } });
    const started = srv.ledger!.start();
    await inReplay;
    const rz = await srv.req('GET', '/readyz');
    expect([rz.status, rz.json().checks.ledger]).toEqual([503, 'replaying']);
    for (const p of ['/api/v1/auth/state', '/api/v1/sites', `/api/v1/sites/${w.s1.siteId}/export?kind=config`]) expect((await srv.req('GET', p)).status).toBe(503);
    expect((await srv.req('POST', '/api/v1/collect', { headers: { 'content-type': 'text/plain;charset=UTF-8' }, body: '{}' })).status).toBe(503);
    release();
    await started;
    expect((await srv.req('GET', '/readyz')).status).toBe(200);
    expect(await n(w.t0, 'select count(*)::int n from trackmaru.sites where site_id = $1', [w.s3.siteId])).toBe(0);
    expect(await n(w.t0, 'select count(*)::int n from trackmaru.site_origins where site_id = $1', [w.s3.siteId])).toBe(0);
    expect(await n(w.t0, 'select count(*)::int n from trackmaru.events where anon_id = $1', [w.a5])).toBe(0);
    expect(await ids(w.t0)).toEqual(live);
    expect((await w.t0.admin('select ledger_seq::int s, kind from trackmaru.deletion_ledger order by 1')).rows).toEqual([{ s: 1, kind: 'site' }, { s: 2, kind: 'anon' }]);
    expect(await n(w.t0, 'select ledger_seq::int n from trackmaru.reconcile_watermark')).toBe(2);
    expect(srv.logs.some((l) => l.includes('"event":"ledger_replayed"') && l.includes('"count":2') && l.includes('"ledger_seq":2'))).toBe(true);
  });
});

describe('FX-15 failure injection at start', () => {
  it('O-START-02 / (c) torn tail: fragment quarantined to its own file, ledger truncated to the good bytes, warning, ready', async () => {
    const w = await twoDeletions();
    const good = readFileSync(w.file);
    const frag = '{"v":1,"ledger_seq":3,"kind":"an';
    appendFileSync(w.file, frag);
    const srv = await boot(w.db, w.dir);
    expect(srv.ledger!.status()).toBe('ok');
    expect(readFileSync(w.file).equals(good)).toBe(true);
    const q = readdirSync(w.dir).filter((f) => f.startsWith('deletions.jsonl.torn-'));
    expect(q).toHaveLength(1);
    expect(readFileSync(join(w.dir, q[0]!), 'utf8')).toBe(frag);
    expect(srv.logs.some((l) => l.includes('"level":"warn"') && l.includes('ledger_tail_quarantined') && l.includes(`"count":${frag.length}`))).toBe(true);
    expect(await srv.ledger!.deleteSite(randomUUID())).toBe(3); // writing continues after the truncated tail
  });
  it('O-START-03 / (d) one changed byte in seq 1 → fail-closed: collect, query, export, admin 503; /readyz fails', async () => {
    const w = await twoDeletions();
    const ls = lines(w.file);
    const i = ls[1]!.indexOf('"site_id":"') + 12;
    ls[1] = ls[1]!.slice(0, i) + (ls[1]![i] === 'a' ? 'b' : 'a') + ls[1]!.slice(i + 1);
    writeFileSync(w.file, ls.join('\n') + '\n');
    await expectFailClosed(await boot(w.db, w.dir), 'chain_mismatch');
  });
  it('O-START-04 / (e) ledger file deleted, watermark 2 → fail-closed', async () => {
    const w = await twoDeletions();
    unlinkSync(w.file);
    const srv = await boot(w.db, w.dir);
    await expectFailClosed(srv, 'ledger_missing');
    expect(existsSync(w.file)).toBe(false); // no fresh header over a lost ledger
  });
  it('O-START-05 / (f) ledger replaced by an older copy (up to seq 1), watermark 2 → fail-closed', async () => {
    const w = await twoDeletions();
    writeFileSync(w.file, lines(w.file).slice(0, 2).join('\n') + '\n');
    await expectFailClosed(await boot(w.db, w.dir), 'watermark_ahead');
  });
  it('O-START-06 / (g) LEDGER_SECRET changed → secret fingerprint mismatch → fail-closed', async () => {
    const w = await twoDeletions();
    await expectFailClosed(await boot(w.db, w.dir, { secret: 'another-ledger-secret-0123456789abcdef' }), 'secret_mismatch');
  });
  it('O-START-07 empty ledger file while the DB has deletion_ledger rows → fail-closed', async () => {
    const w = await twoDeletions();
    writeFileSync(w.file, '');
    await expectFailClosed(await boot(w.db, w.dir), 'ledger_empty');
  });
  it('a DB deletion_ledger row that disagrees with the ledger line → fail-closed', async () => {
    const w = await twoDeletions();
    await w.db.admin('update trackmaru.deletion_ledger set site_id = $1 where ledger_seq = 1', [randomUUID()]);
    await expectFailClosed(await boot(w.db, w.dir), 'db_mismatch');
  });
  it('O-START-08 seq 4 missing in the DB but watermark 5: the start check replays seq 4 (it never trusts the watermark alone)', async () => {
    const e = await env();
    const s = await seedSite(e.db, { tz: 'UTC' });
    const anons = Array.from({ length: 5 }, () => randomUUID());
    const srv = await boot(e.db, e.dir);
    for (const a of anons) await srv.ledger!.deleteVisitor(s.siteId, a);
    await close(srv);
    await e.db.admin('delete from trackmaru.deletion_ledger where ledger_seq = 4');
    await insertEvent(e.db, s.siteId, { anon: anons[3]!, at: '2026-11-24T00:00:00Z' }); // the row a lost seq 4 left behind
    expect(await n(e.db, 'select ledger_seq::int n from trackmaru.reconcile_watermark')).toBe(5);
    const again = await boot(e.db, e.dir);
    expect(again.ledger!.status()).toBe('ok');
    expect(await n(e.db, 'select count(*)::int n from trackmaru.events where anon_id = $1', [anons[3]])).toBe(0);
    expect((await e.db.admin('select array_agg(ledger_seq::int order by ledger_seq) a from trackmaru.deletion_ledger')).rows[0]!.a).toEqual([1, 2, 3, 4, 5]);
  });
  it('a clean DB with no ledger file creates the header (fresh install); a clean DB never fails closed', async () => {
    const e = await env();
    const srv = await boot(e.db, e.dir);
    expect(srv.ledger!.status()).toBe('ok');
    expect(lines(e.file)).toHaveLength(1);
    expect(JSON.parse(lines(e.file)[0]!)).toMatchObject({ ledger_seq: 0, kind: 'init' });
  });
});

describe('reconcile_watermark singleton row (parent review)', () => {
  it('a missing watermark row is not a fresh install → fail-closed at start (file present or not)', async () => {
    const w = await twoDeletions();
    await w.db.admin('delete from trackmaru.reconcile_watermark');
    await expectFailClosed(await boot(w.db, w.dir), 'watermark_missing');
    const e = await env();
    await e.db.admin('delete from trackmaru.reconcile_watermark');
    const srv = await boot(e.db, e.dir);
    await expectFailClosed(srv, 'watermark_missing');
    expect(existsSync(e.file)).toBe(false); // no header written over an unknown DB state
  });
  it('a negative watermark → fail-closed at start', async () => {
    const w = await twoDeletions();
    await w.db.admin('update trackmaru.reconcile_watermark set ledger_seq = -1');
    await expectFailClosed(await boot(w.db, w.dir), 'watermark_invalid');
  });
  it('the row vanishing while running: the next deletion is not acknowledged (503), the tx rolls back, fail-closed', async () => {
    const e = await env();
    const s = await seedSite(e.db, { tz: 'UTC' });
    const a = randomUUID();
    await insertEvent(e.db, s.siteId, { anon: a, at: '2026-11-24T00:00:00Z' });
    const srv = await boot(e.db, e.dir);
    await e.db.admin('delete from trackmaru.reconcile_watermark');
    await expect(srv.ledger!.deleteVisitor(s.siteId, a)).rejects.toThrow();
    expect(srv.ledger!.status()).toBe('fail_closed');
    expect(await n(e.db, 'select count(*)::int n from trackmaru.events where anon_id = $1', [a])).toBe(1); // rolled back
    expect(await n(e.db, 'select count(*)::int n from trackmaru.deletion_ledger')).toBe(0);
    expect(srv.logs.some((l) => l.includes('"code":"db_after_append"'))).toBe(true);
  });
});

describe('I-DEL-09 append-only full retention + P03 restore → replay → retention before ready', () => {
  it('+37 / +400 days of retention never touch the ledger; restart verifies; an old backup restored later replays and expires before serving', async () => {
    const e = await env();
    const s = await seedSite(e.db, { tz: 'UTC' });
    await e.db.admin('update trackmaru.sites set retention_days = 60 where site_id = $1', [s.siteId]);
    const a = randomUUID();
    const t = Date.parse(NOW);
    const oldId = await insertEvent(e.db, s.siteId, { at: new Date(t - 30 * DAY) }); // expires at +37 d
    const keepId = await insertEvent(e.db, s.siteId, { at: new Date(t - 1 * DAY) }); // kept at +37 d
    await insertEvent(e.db, s.siteId, { anon: a, at: new Date(t - 1 * DAY) });
    await close(await boot(e.db, e.dir));
    const t0 = await snapshotDb(e.db);
    cleanup.push(() => t0.drop());

    const srv = await boot(e.db, e.dir);
    expect(await srv.ledger!.deleteVisitor(s.siteId, a)).toBe(1);
    await close(srv);
    const ledgerBytes = readFileSync(e.file);
    const app = createDb({ connectionString: e.db.appUrl, max: 1 });
    try {
      await runRetention(app, new Date(t + 37 * DAY));
      expect(await ids(e.db)).toEqual([keepId]);
      await runRetention(app, new Date(t + 400 * DAY));
      expect(await ids(e.db)).toEqual([]);
    } finally {
      await app.close();
    }
    expect(readFileSync(e.file).equals(ledgerBytes)).toBe(true); // no purge, no compaction
    expect(lines(e.file).map((l) => JSON.parse(l).anon_hmac ?? null)).toEqual([null, expect.stringMatching(/^[0-9a-f]{64}$/)]);
    const later = await boot(e.db, e.dir, {}, new Date(t + 400 * DAY).toISOString());
    expect(later.ledger!.status()).toBe('ok'); // chain and seq continuity still verify
    await close(later);

    // P03: the t0 backup still holds the visitor's rows and an event past its retention at the restore time.
    const restoreAt = new Date(t + 37 * DAY);
    const pool = createDb({ connectionString: t0.appUrl, max: 1 });
    cleanup.push(() => pool.close());
    let during = '';
    const box: { srv?: TestServer } = {};
    box.srv = await boot(t0, e.dir, {
      start: false,
      beforeReady: async () => {
        const rz = await box.srv!.req('GET', '/readyz');
        const api = await box.srv!.req('GET', '/api/v1/auth/state');
        during = `${rz.status}/${rz.json().checks.ledger}/${api.status}`;
        await runRetention(pool, restoreAt);
      },
    }, restoreAt.toISOString());
    await box.srv.ledger!.start();
    expect(during).toBe('503/replaying/503');
    expect(box.srv.ledger!.status()).toBe('ok');
    expect(await n(t0, 'select count(*)::int n from trackmaru.events where anon_id = $1', [a])).toBe(0); // replayed
    expect(await ids(t0)).toEqual([keepId]); // expired row gone before ready, normal row kept
    expect((await ids(t0)).includes(oldId)).toBe(false);
  });
});

describe('privacy C2/C8 path: ledger replaced under a running app (bounded fencing)', () => {
  it('a CLI-style replace to an older tip while the app runs → the next deletion is 503 with nothing appended; a restart re-verifies', async () => {
    const e = await env();
    const s = await seedSite(e.db, { tz: 'UTC' });
    const srv = await boot(e.db, e.dir);
    await srv.ledger!.deleteVisitor(s.siteId, randomUUID()); // seq 1
    const older = lines(e.file).slice(0, 2).join('\n') + '\n';
    await srv.ledger!.deleteVisitor(s.siteId, randomUUID()); // seq 2 (app memory tip)
    replaceLedger(e.dir, e.file, older, 'test'); // what a lost-lock CLI could write (tip seq 1)
    const bytes = readFileSync(e.file);
    await expect(srv.ledger!.deleteVisitor(s.siteId, randomUUID())).rejects.toThrow();
    expect(readFileSync(e.file).equals(bytes)).toBe(true); // no seq 3 chained onto a foreign tip
    expect(await n(e.db, 'select count(*)::int n from trackmaru.deletion_ledger')).toBe(2);
    await expectFailClosed(srv, 'ledger_changed_on_disk');
    await close(srv);
    await expectFailClosed(await boot(e.db, e.dir), 'watermark_ahead'); // start check: DB is ahead of the replaced file
  });
});

describe('real lost singleton lock (I-DEL-08 in-process part)', () => {
  it('second holder is refused; terminating the lock session (own DB, own pid) → fail-closed, no further append; the lock is free again', async () => {
    const e = await env();
    const s = await seedSite(e.db, { tz: 'UTC' });
    const srv = await boot(e.db, e.dir);
    let lostAt = '';
    const lock = await acquireSingleton(pgLockClient(e.db.appUrl), () => {
      lostAt = srv.ledger!.status();
      srv.ledger!.failClosed('singleton_lost');
    });
    cleanup.push(() => lock.release());
    await expect(acquireSingleton(pgLockClient(e.db.appUrl), () => {})).rejects.toBeInstanceOf(SingletonHeld);
    expect(await srv.ledger!.deleteVisitor(s.siteId, randomUUID())).toBe(1);

    const owner = (await e.db.admin('select datname, usename from pg_stat_activity where pid = $1', [lock.pid])).rows[0];
    expect(owner).toEqual({ datname: e.db.name, usename: 'trackmaru_app' }); // only this isolated DB's lock session
    await e.db.admin('select pg_terminate_backend($1) where exists (select 1 from pg_stat_activity where pid = $1 and datname = $2)', [lock.pid, e.db.name]);
    for (let i = 0; i < 100 && srv.ledger!.status() !== 'fail_closed'; i++) await new Promise((r) => setTimeout(r, 20));
    expect(lostAt).toBe('ok');
    expect(srv.ledger!.status()).toBe('fail_closed');
    const before = lines(e.file).length;
    await expect(srv.ledger!.deleteVisitor(s.siteId, randomUUID())).rejects.toThrow();
    expect(lines(e.file)).toHaveLength(before);
    expect((await srv.req('GET', '/readyz')).json().checks.ledger).toBe('fail_closed');
    const next = await acquireSingleton(pgLockClient(e.db.appUrl), () => {});
    await next.release();
  });
});
