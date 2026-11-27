// Ledger service state machine with a scripted DB (no PostgreSQL). Real-PG protocol tests: tests/db/ledger.test.ts,
// tests/admin/deletions.test.ts, process-level tests: tests/ops/ledger-process.test.ts.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeDb } from '../../tests/support/fake-deps.ts';
import { writeFileSync } from 'node:fs';
import { anonHmac, makeEntry, makeHeader } from './chain.ts';
import { LedgerUnavailable, createLedger, type LedgerOptions } from './service.ts';

const SECRET = 's'.repeat(40);
const SITE = '6f1c1f2e-8a7b-4c3d-9e8f-0a1b2c3d4e5f';
const ANON = '0b7e2c4d-1a2b-4c3d-8e9f-112233445566';
let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tm-t1vn-ledgersvc-'));
});
afterEach(() => {
  const f = join(dir, 'deletions.jsonl');
  if (existsSync(f)) chmodSync(f, 0o600);
  if (dir.startsWith(join(tmpdir(), 'tm-t1vn-ledgersvc-'))) rmSync(dir, { recursive: true });
});

function setup(answer: (sql: string, params: unknown[]) => unknown[] = (s) => (/reconcile_watermark/.test(s) ? [{ ledger_seq: 0 }] : []), extra: Partial<LedgerOptions> = {}) {
  const logs: string[] = [];
  const db = fakeDb(answer);
  const ledger = createLedger({
    db, dir, secret: SECRET, clock: { now: () => new Date('2026-11-20T18:00:00Z') },
    logger: { info: (e) => logs.push(`info ${e}`), warn: (e) => logs.push(`warn ${e}`), error: (e, f) => logs.push(`error ${e} ${JSON.stringify(f)}`) },
    ...extra,
  });
  return { db, ledger, logs, lines: () => (existsSync(join(dir, 'deletions.jsonl')) ? readFileSync(join(dir, 'deletions.jsonl'), 'utf8').split('\n').filter(Boolean) : []) };
}

describe('ledger service', () => {
  it('is not ready before start(): readyz shows replaying, deletions are refused without touching the file', async () => {
    const { ledger, lines } = setup();
    expect(ledger.ready()).toBe(false);
    expect(ledger.status()).toBe('replaying');
    await expect(ledger.deleteVisitor(SITE, ANON)).rejects.toBeInstanceOf(LedgerUnavailable);
    expect(lines()).toEqual([]);
  });
  it('start() on a clean DB with no file writes the header and becomes ok; deletions get seq 1, 2 …', async () => {
    const { ledger, lines } = setup();
    await ledger.start();
    expect(ledger.status()).toBe('ok');
    expect(lines()).toHaveLength(1);
    expect(await ledger.deleteVisitor(SITE, ANON)).toBe(1);
    expect(await ledger.deleteSite(SITE)).toBe(2);
    expect(lines()).toHaveLength(3);
    expect(lines().join('\n')).not.toContain(ANON);
  });
  it('FX-15(b) append failure → LedgerUnavailable, no DB transaction, and the whole process is fail-closed', async () => {
    const { ledger, db, logs } = setup();
    await ledger.start();
    chmodSync(join(dir, 'deletions.jsonl'), 0o444);
    const before = db.calls.length;
    await expect(ledger.deleteVisitor(SITE, ANON)).rejects.toBeInstanceOf(LedgerUnavailable);
    expect(db.calls.slice(before).filter((s) => /delete|insert|update/i.test(s))).toEqual([]);
    expect(ledger.status()).toBe('fail_closed');
    expect(ledger.ready()).toBe(false);
    expect(logs.some((l) => l.startsWith('error ledger_fail_closed') && l.includes('append_failed'))).toBe(true);
  });
  it('I-DEL-07 DB failure after the fsync → LedgerUnavailable, fail-closed, the next deletion appends nothing', async () => {
    const { ledger, lines } = setup((s) => {
      if (/insert into deletion_ledger/.test(s)) throw new Error('connection terminated');
      return /reconcile_watermark/.test(s) ? [{ ledger_seq: 0 }] : [];
    });
    await ledger.start();
    await expect(ledger.deleteVisitor(SITE, ANON)).rejects.toBeInstanceOf(LedgerUnavailable);
    expect(lines()).toHaveLength(2); // header + the entry that start() will replay after a restart
    expect(ledger.status()).toBe('fail_closed');
    await expect(ledger.deleteSite(SITE)).rejects.toBeInstanceOf(LedgerUnavailable);
    expect(lines()).toHaveLength(2);
  });
  it('the mutex serialises append → fsync → commit: concurrent calls get gap-free seqs in call order', async () => {
    const { ledger, lines } = setup();
    await ledger.start();
    const seqs = await Promise.all(Array.from({ length: 10 }, () => ledger.deleteSite(SITE)));
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(lines().slice(1).map((l) => JSON.parse(l).ledger_seq)).toEqual(seqs);
  });
  it('failClosed() is sticky and logs only the reason code', async () => {
    const { ledger, logs } = setup();
    await ledger.start();
    ledger.failClosed('singleton_lost');
    expect(ledger.status()).toBe('fail_closed');
    expect(logs.filter((l) => l.startsWith('error'))).toEqual(['error ledger_fail_closed {"code":"singleton_lost"}']);
  });
  it('P03: beforeReady (the initial retention run) runs after replay and before ok; API stays not-ready meanwhile', async () => {
    let seen = '';
    const { ledger } = setup(undefined, { beforeReady: async () => void (seen = `${ledger.status()}/${ledger.ready()}`) });
    await ledger.start();
    expect(seen).toBe('replaying/false');
    expect(ledger.status()).toBe('ok');
  });
  it('P03: a failing beforeReady → fail-closed (never serve data that should already have expired)', async () => {
    const { ledger, logs } = setup(undefined, { beforeReady: async () => { throw new Error('db down'); } });
    await ledger.start();
    expect(ledger.status()).toBe('fail_closed');
    expect(logs.some((l) => l.includes('ledger_fail_closed') && l.includes('ready_task_failed'))).toBe(true);
  });
  it('P04: anon_hmac message is the lowercase UUID (same value for upper/lower input)', async () => {
    const { ledger, lines } = setup();
    await ledger.start();
    await ledger.deleteVisitor(SITE, ANON.toUpperCase());
    expect(JSON.parse(lines()[1]!).anon_hmac).toBe(anonHmac(SECRET, ANON));
  });
});

// Parent review (WIP): fail_closed is a one-way latch for the process. Nothing — a resolving beforeReady, a later
// replay step, a second start(), an in-flight deletion — may bring the service back to 'ok' or touch the DB after it.
describe('fail-closed latch', () => {
  const writeLedger = (n: number) => {
    const h = makeHeader(SECRET, '2026-11-20T00:00:00.000Z');
    let text = h.line;
    let prev = { seq: 0, hash: h.hash };
    for (let i = 0; i < n; i++) {
      const e = makeEntry(prev, { kind: 'site', site_id: SITE, anon_hmac: null, requested_at: '2026-11-20T00:00:00.000Z' });
      text += e.line;
      prev = { seq: e.seq, hash: e.hash };
    }
    writeFileSync(join(dir, 'deletions.jsonl'), text);
  };
  it('lock loss during beforeReady: failClosed() then resolve → stays fail_closed', async () => {
    const box: { l?: ReturnType<typeof createLedger> } = {};
    const { ledger } = setup(undefined, { beforeReady: async () => box.l!.failClosed('singleton_lost') });
    box.l = ledger;
    await ledger.start();
    expect([ledger.status(), ledger.ready()]).toEqual(['fail_closed', false]);
  });
  it('lock loss during replay: the remaining entries are not applied and the state never returns to ok', async () => {
    writeLedger(3);
    const box: { l?: ReturnType<typeof createLedger> } = {};
    const { ledger, db } = setup(undefined, { hooks: { beforeReplay: async (seq) => { if (seq === 2) box.l!.failClosed('singleton_lost'); } } });
    box.l = ledger;
    await ledger.start();
    expect(ledger.status()).toBe('fail_closed');
    const applied = db.calls.filter((c) => /insert into deletion_ledger/.test(c));
    expect(applied).toHaveLength(1); // seq 1 only
  });
  it('start() again after fail_closed is a no-op (no header, no DB read)', async () => {
    const { ledger, db, lines } = setup();
    ledger.failClosed('singleton_lost');
    await ledger.start();
    expect(ledger.status()).toBe('fail_closed');
    expect(lines()).toEqual([]);
    expect(db.calls).toEqual([]);
  });
  it('lock loss between fsync and the DB transaction: no DB mutation, LedgerUnavailable, later calls refused', async () => {
    const box: { l?: ReturnType<typeof createLedger> } = {};
    const { ledger, db, lines } = setup(undefined, { hooks: { afterFsync: () => box.l!.failClosed('singleton_lost') } });
    box.l = ledger;
    await ledger.start();
    const before = db.calls.length;
    await expect(ledger.deleteSite(SITE)).rejects.toBeInstanceOf(LedgerUnavailable);
    expect(db.calls.slice(before)).toEqual([]);
    expect(lines()).toHaveLength(2); // the appended line is replayed by the next start
    await expect(ledger.deleteSite(SITE)).rejects.toBeInstanceOf(LedgerUnavailable);
    expect(lines()).toHaveLength(2);
  });
  it('lock loss while the DB transaction runs: the transaction is rolled back (no commit) and the state stays closed', async () => {
    const box: { l?: ReturnType<typeof createLedger> } = {};
    const { ledger, db } = setup(undefined, { hooks: { inTx: async () => box.l!.failClosed('singleton_lost') } });
    box.l = ledger;
    await ledger.start();
    let txOutcome = '';
    const tx = db.tx.bind(db);
    db.tx = (async (fn: Parameters<typeof db.tx>[0]) => tx(fn).then((v) => ((txOutcome = 'commit'), v), (e) => ((txOutcome = 'rollback'), Promise.reject(e)))) as typeof db.tx;
    await expect(ledger.deleteSite(SITE)).rejects.toBeInstanceOf(LedgerUnavailable);
    expect(txOutcome).toBe('rollback');
    expect(ledger.status()).toBe('fail_closed');
  });
  it('parent review: no watermark row → fail-closed (watermark_missing), no header; negative → watermark_invalid', async () => {
    const none = setup(() => []);
    await none.ledger.start();
    expect(none.ledger.status()).toBe('fail_closed');
    expect(none.lines()).toEqual([]);
    expect(none.logs.some((l) => l.includes('watermark_missing'))).toBe(true);
    const neg = setup((s) => (/reconcile_watermark/.test(s) ? [{ ledger_seq: -1 }] : []));
    await neg.ledger.start();
    expect(neg.logs.some((l) => l.includes('watermark_invalid'))).toBe(true);
  });
  it('parent review: a watermark UPDATE touching 0 rows fails the deletion (no 202) and closes the process', async () => {
    const { ledger } = setup((s) => (/select ledger_seq from reconcile_watermark/.test(s) ? [{ ledger_seq: 0 }] : []));
    await ledger.start();
    await expect(ledger.deleteSite(SITE)).rejects.toBeInstanceOf(LedgerUnavailable);
    expect(ledger.status()).toBe('fail_closed');
  });
});

// Privacy / parent review (bounded fencing): the process appends only if the ledger file on disk still ends exactly
// where its memory tip says (size + last line bytes). A file replaced, extended or rewritten by anything else (e.g. a
// CLI restore/rebuild after a lost lock) → fail-closed before appending; the next start re-verifies everything.
describe('on-disk tip fencing', () => {
  const file = () => join(dir, 'deletions.jsonl');
  const cases: [string, () => void][] = [
    ['replaced by a different ledger', () => writeFileSync(file(), readFileSync(file(), 'utf8').split('\n').slice(0, 2).join('\n') + '\n')],
    ['extended by another writer', () => writeFileSync(file(), readFileSync(file(), 'utf8') + '{"v":1}\n')],
    ['same size, different last line', () => {
      const t = readFileSync(file(), 'utf8');
      const i = t.lastIndexOf('"hash":"') + 8;
      writeFileSync(file(), t.slice(0, i) + (t[i] === 'a' ? 'b' : 'a') + t.slice(i + 1));
    }],
  ];
  for (const [name, mutate] of cases) {
    it(`${name} → the next deletion is refused before any append or DB call, fail-closed`, async () => {
      const { ledger, db } = setup();
      await ledger.start();
      await ledger.deleteSite(SITE);
      await ledger.deleteSite(SITE);
      mutate();
      const bytes = readFileSync(file());
      const before = db.calls.length;
      await expect(ledger.deleteSite(SITE)).rejects.toBeInstanceOf(LedgerUnavailable);
      expect(readFileSync(file()).equals(bytes)).toBe(true);
      expect(db.calls.slice(before)).toEqual([]);
      expect(ledger.status()).toBe('fail_closed');
    });
  }
  it('normal operation is unaffected: many appends in a row keep the fence in step', async () => {
    const { ledger } = setup();
    await ledger.start();
    for (let i = 1; i <= 5; i++) expect(await ledger.deleteSite(SITE)).toBe(i);
    expect(ledger.status()).toBe('ok');
  });
  it('a read error while checking the fence (ledger path turned into a directory) → LedgerUnavailable + fail-closed, not a thrown error', async () => {
    const { ledger, db } = setup();
    await ledger.start();
    rmSync(file());
    mkdirSync(file());
    const before = db.calls.length;
    await expect(ledger.deleteSite(SITE)).rejects.toBeInstanceOf(LedgerUnavailable);
    expect(db.calls.slice(before)).toEqual([]);
    expect(ledger.status()).toBe('fail_closed');
    rmSync(file(), { recursive: true });
  });
});
