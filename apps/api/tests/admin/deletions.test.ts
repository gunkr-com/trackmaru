// M3-01 ledger-first deletions on real HTTP + real PostgreSQL + real ledger files (backend-test-plan §4.2):
// I-DEL-01/02/03/05/06/07, ADR-007 addendum (site DELETE body), parent P04/P05/P06. Process kill / singleton: ops.
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { anonHmac } from '../../src/ledger/chain.ts';
import { validator } from '../../src/lib/contract.ts';
import { Client, addMember, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { dumpDb, envelope, insertEvent } from '../support/fixtures.ts';
import { TEST_LEDGER_SECRET, startTestServer, type TestLedger, type TestServer } from '../support/server.ts';

const PREFIX = join(tmpdir(), 'tm-t1vn-del-');
const ledgerLines = (dir: string) => readFileSync(join(dir, 'deletions.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const rebind = (c: Client, srv: TestServer) => Object.assign(new Client(srv), { cookie: c.cookie, csrf: c.csrf });
const accepted = (r: { status: number; json(): unknown }) => {
  expect(r.status).toBe(202);
  expect(validator('admin-api', 'DeletionAccepted')(r.json())).toBe(true);
  return (r.json() as { ledger_seq: number }).ledger_seq;
};

async function world(ledger: Omit<TestLedger, 'dir'> = {}) {
  const dir = mkdtempSync(PREFIX);
  const db = await createTestDb();
  const srv = await startTestServer(db, { ledger: { dir, ...ledger } });
  const owner = await setupOwner(srv, db);
  const site = await createSite(owner);
  return { dir, db, srv, owner, sid: site.site.site_id, key: site.key.public_key };
}
type World = Awaited<ReturnType<typeof world>>;
async function teardown(w: World | undefined) {
  if (!w) return;
  await w.srv.close().catch(() => {});
  await w.db.drop();
  const f = join(w.dir, 'deletions.jsonl');
  if (existsSync(f)) chmodSync(f, 0o600);
  if (w.dir.startsWith(PREFIX)) rmSync(w.dir, { recursive: true });
}
const n = async (db: TestDb, sql: string, p: unknown[] = []) => Number((await db.admin(sql, p)).rows[0]!.n);

describe('visitor deletion (I-DEL-01, I-DEL-06, P04, P05)', () => {
  let w: World;
  const A = randomUUID();
  const B = randomUUID();
  beforeAll(async () => {
    w = await world();
    for (let i = 0; i < 3; i++) await insertEvent(w.db, w.sid, { anon: A, at: '2026-11-24T00:00:00Z' });
    await insertEvent(w.db, w.sid, { anon: B, at: '2026-11-24T00:00:00Z' });
  });
  afterAll(() => teardown(w));

  it('I-DEL-01 202 {ledger_seq: 1} only after ledger + DB: anon rows 0, other anon kept, ledger row mirrored, watermark 1', async () => {
    const seq = accepted(await w.owner.post(`/api/v1/sites/${w.sid}/visitor-deletions`, { anon_id: A }));
    expect(seq).toBe(1);
    expect(await n(w.db, 'select count(*)::int n from trackmaru.events where anon_id = $1', [A])).toBe(0);
    expect(await n(w.db, 'select count(*)::int n from trackmaru.events where anon_id = $1', [B])).toBe(1);
    const row = (await w.db.admin('select ledger_seq::int s, kind, site_id::text site, anon_hmac from trackmaru.deletion_ledger')).rows;
    expect(row).toEqual([{ s: 1, kind: 'anon', site: w.sid, anon_hmac: anonHmac(TEST_LEDGER_SECRET, A) }]);
    expect(await n(w.db, 'select ledger_seq::int n from trackmaru.reconcile_watermark')).toBe(1);
    const lines = ledgerLines(w.dir);
    expect(lines.map((l) => [l.ledger_seq, l.kind])).toEqual([[0, 'init'], [1, 'anon']]);
    expect(lines[1].anon_hmac).toBe(anonHmac(TEST_LEDGER_SECRET, A));
  });
  it('P05 an anon with no rows and a repeated anon both get a new seq and 202 (existence is not revealed)', async () => {
    expect(accepted(await w.owner.post(`/api/v1/sites/${w.sid}/visitor-deletions`, { anon_id: randomUUID() }))).toBe(2);
    expect(accepted(await w.owner.post(`/api/v1/sites/${w.sid}/visitor-deletions`, { anon_id: A }))).toBe(3);
  });
  it('P04 the contract UuidV4 is lower-case only: an upper-case anon_id is 400, nothing ledgered (the service also lower-cases: unit)', async () => {
    const C = randomUUID();
    const before = ledgerLines(w.dir).length;
    const r = await w.owner.post(`/api/v1/sites/${w.sid}/visitor-deletions`, { anon_id: C.toUpperCase() });
    expect([r.status, r.json().error]).toEqual([400, 'validation_failed']);
    expect(ledgerLines(w.dir)).toHaveLength(before);
  });
  it('I-DEL-06 no raw anon_id in the DB dump (deletion_ledger included) nor in the ledger file; logs carry no anon_id', async () => {
    const dump = await dumpDb(w.db);
    const file = readFileSync(join(w.dir, 'deletions.jsonl'), 'utf8');
    expect(dump).toContain(B); // control: a kept visitor is visible to the scan
    for (const s of [A, A.toUpperCase()]) {
      expect(dump).not.toContain(s);
      expect(file).not.toContain(s);
      expect(w.srv.logs.join('\n')).not.toContain(s);
    }
  });
  it('validation and roles: bad body 400, viewer 403, non-member / unknown site 404 — nothing ledgered', async () => {
    const before = ledgerLines(w.dir).length;
    expect((await w.owner.post(`/api/v1/sites/${w.sid}/visitor-deletions`, { anon_id: 'nope' })).status).toBe(400);
    expect((await w.owner.post(`/api/v1/sites/${w.sid}/visitor-deletions`, { anon_id: A, x: 1 })).status).toBe(400);
    const viewer = await addMember(w.owner, w.sid, 'viewer_del', 'viewer');
    expect((await viewer.post(`/api/v1/sites/${w.sid}/visitor-deletions`, { anon_id: A })).status).toBe(403);
    expect((await w.owner.post(`/api/v1/sites/${randomUUID()}/visitor-deletions`, { anon_id: A })).status).toBe(404);
    expect(ledgerLines(w.dir)).toHaveLength(before);
  });
});

describe('site deletion (I-DEL-02, ADR-007 addendum)', () => {
  let w: World;
  let other: Awaited<ReturnType<typeof createSite>>;
  beforeAll(async () => {
    w = await world();
    other = await createSite(w.owner, { name: 'Other Site' });
    await insertEvent(w.db, w.sid, { at: '2026-11-24T00:00:00Z' });
    await insertEvent(w.db, other.site.site_id, { at: '2026-11-24T00:00:00Z' });
    await addMember(w.owner, w.sid, 'viewer_site', 'viewer');
    expect((await w.owner.post(`/api/v1/sites/${w.sid}/goals`, { name: 'G', kind: 'completion', rule: { type: 'pageview_path', match: 'exact', value: '/done' } })).status).toBe(201);
  });
  afterAll(() => teardown(w));
  const del = (body?: unknown, headers?: Record<string, string>) => w.owner.call('DELETE', `/api/v1/sites/${w.sid}`, body, headers);

  it('body rules: none / empty / extra / empty or >80 confirm_name → 400 validation_failed; non-JSON → 400; mismatch → fields ["/confirm_name"]', async () => {
    for (const b of [undefined, '', {}, { confirm_name: 'Site One', x: 1 }, { confirm_name: '' }, { confirm_name: 'x'.repeat(81) }]) {
      const r = await del(b);
      expect([JSON.stringify(b), r.status, r.json().error]).toEqual([JSON.stringify(b), 400, 'validation_failed']);
    }
    expect((await del('confirm_name=Site One', { 'content-type': 'text/plain' })).status).toBe(400);
    for (const name of ['site one', ' Site One', 'Site One ', 'Site  One']) {
      const r = await del({ confirm_name: name });
      expect([name, r.status, r.json()]).toEqual([name, 400, { error: 'validation_failed', fields: ['/confirm_name'] }]);
    }
    expect(existsSync(join(w.dir, 'deletions.jsonl')) && ledgerLines(w.dir)).toHaveLength(1); // header only
  });
  it('CSRF and roles come first: no token 403 csrf, viewer 403 forbidden', async () => {
    const raw = (h: Record<string, string>) => w.srv.req('DELETE', `/api/v1/sites/${w.sid}`, {
      headers: { origin: 'http://localhost:8787', cookie: `tm_session=${w.owner.cookie}`, 'content-type': 'application/json', ...h },
      body: JSON.stringify({ confirm_name: 'Site One' }),
    });
    for (const h of [{}, { 'x-csrf-token': 'wrong' }] as Record<string, string>[]) {
      const r = await raw(h);
      expect([r.status, r.json().error]).toEqual([403, 'csrf']);
    }
    const viewer = await addMember(w.owner, w.sid, 'viewer_site2', 'viewer');
    const v = await viewer.call('DELETE', `/api/v1/sites/${w.sid}`, { confirm_name: 'Site One' });
    expect([v.status, v.json().error]).toEqual([403, 'forbidden']);
    expect(ledgerLines(w.dir)).toHaveLength(1);
  });
  it('I-DEL-02 exact name → 202; events, config, keys, members of that site 0; key is 403 at once; list drops it; other site intact', async () => {
    const seq = accepted(await del({ confirm_name: 'Site One' }));
    expect(seq).toBe(1);
    for (const t of ['events', 'site_keys', 'site_members', 'site_origins', 'goals', 'site_config_history', 'annotations', 'site_invites']) {
      expect([t, await n(w.db, `select count(*)::int n from trackmaru.${t} where site_id = $1`, [w.sid])]).toEqual([t, 0]);
    }
    expect(await n(w.db, 'select count(*)::int n from trackmaru.sites where site_id = $1', [w.sid])).toBe(0);
    expect(await n(w.db, 'select count(*)::int n from trackmaru.events where site_id = $1', [other.site.site_id])).toBe(1);
    const col = await w.srv.req('POST', '/api/v1/collect', {
      headers: { 'content-type': 'text/plain;charset=UTF-8', origin: 'https://site-one.example', 'user-agent': 'Mozilla/5.0' },
      body: envelope(w.key, Date.parse('2026-11-25T00:00:00Z'), [{
        id: randomUUID(), type: 'pageview', ts: Date.parse('2026-11-25T00:00:00Z'), anon: randomUUID(), idp: 'persistent', sess: randomUUID(), page: randomUUID(),
        seq: 1, path: '/', props: { q: {}, ref: null, nav: 'initial', vw: 'lg' },
      }]),
    });
    expect(col.status).toBe(403);
    expect((await w.owner.get('/api/v1/sites')).json().sites.map((s: { site_id: string }) => s.site_id)).toEqual([other.site.site_id]);
    expect((await w.owner.get(`/api/v1/sites/${w.sid}`)).status).toBe(404);
    expect(ledgerLines(w.dir).at(-1)).toMatchObject({ ledger_seq: 1, kind: 'site', site_id: w.sid, anon_hmac: null });
  });
});

describe('I-DEL-03 / FX-15(b) ledger write failure', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
    await insertEvent(w.db, w.sid, { anon: '0b7e2c4d-1a2b-4c3d-8e9f-112233445566', at: '2026-11-24T00:00:00Z' });
  });
  afterAll(() => teardown(w));
  it('read-only ledger file → 503 unavailable, DB unchanged; afterwards every /api is 503 and /readyz fail_closed', async () => {
    const before = await dumpDb(w.db);
    chmodSync(join(w.dir, 'deletions.jsonl'), 0o444);
    const r = await w.owner.post(`/api/v1/sites/${w.sid}/visitor-deletions`, { anon_id: '0b7e2c4d-1a2b-4c3d-8e9f-112233445566' });
    expect([r.status, r.json()]).toEqual([503, { error: 'unavailable' }]);
    expect(await dumpDb(w.db)).toBe(before);
    expect((await w.owner.get('/api/v1/sites')).status).toBe(503);
    expect((await w.srv.req('GET', '/api/v1/auth/state')).status).toBe(503);
    const ready = await w.srv.req('GET', '/readyz');
    expect([ready.status, ready.json().checks.ledger]).toEqual([503, 'fail_closed']);
    expect((await w.srv.req('GET', '/healthz')).status).toBe(200);
    expect(w.srv.logs.some((l) => l.includes('ledger_fail_closed') && l.includes('append_failed'))).toBe(true);
  });
});

describe('I-DEL-05 concurrent deletions are fully serialised', () => {
  let w: World;
  const seen: { seq: number; watermark: number }[] = [];
  beforeAll(async () => {
    w = await world({
      hooks: {
        inTx: async (q, seq) => {
          await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 25)));
          // another session sees only committed state: the previous seq must already be the watermark
          const wm = Number((await w.db.admin('select ledger_seq from trackmaru.reconcile_watermark')).rows[0]!.ledger_seq);
          seen.push({ seq, watermark: wm });
        },
      },
    });
  });
  afterAll(() => teardown(w));
  it('20 parallel requests: seqs 1..20 without gap or duplicate; DB order = ledger order; watermark = committed max at every step', async () => {
    const rs = await Promise.all(Array.from({ length: 20 }, () => w.owner.post(`/api/v1/sites/${w.sid}/visitor-deletions`, { anon_id: randomUUID() })));
    const seqs = rs.map(accepted).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const dbRows = (await w.db.admin('select ledger_seq::int s, anon_hmac from trackmaru.deletion_ledger order by applied_at, ledger_seq')).rows;
    const file = ledgerLines(w.dir).slice(1);
    expect(dbRows.map((r) => r.s)).toEqual(file.map((l) => l.ledger_seq));
    expect(dbRows.map((r) => r.anon_hmac)).toEqual(file.map((l) => l.anon_hmac));
    expect(seen.map((s) => s.seq)).toEqual(seqs);
    for (const s of seen) expect(s.watermark).toBe(s.seq - 1);
    expect(await n(w.db, 'select ledger_seq::int n from trackmaru.reconcile_watermark')).toBe(20);
  });
});

describe('I-DEL-07 DB failure after the fsync (own backend terminated)', () => {
  let w: World;
  const A = randomUUID();
  let pid = 0;
  beforeAll(async () => {
    w = await world({
      hooks: {
        inTx: async (q) => {
          // P: terminate only this transaction's own backend, verified to belong to this isolated DB
          const [me] = await q.query<{ pid: number; db: string }>('select pg_backend_pid() as pid, current_database() as db');
          pid = me!.pid;
          if (me!.db !== w.db.name) throw new Error('not my database');
          await q.query('select pg_terminate_backend(pg_backend_pid())');
        },
      },
    });
    await insertEvent(w.db, w.sid, { anon: A, at: '2026-11-24T00:00:00Z' });
  });
  afterAll(() => teardown(w));
  it('request 5xx, every API 503 / readyz fail_closed; restart replays the entry and the service is ready again', async () => {
    const r = await w.owner.post(`/api/v1/sites/${w.sid}/visitor-deletions`, { anon_id: A });
    expect([r.status, r.json()]).toEqual([503, { error: 'unavailable' }]);
    expect(pid).toBeGreaterThan(0);
    expect(ledgerLines(w.dir).map((l) => l.ledger_seq)).toEqual([0, 1]);
    expect(await n(w.db, 'select count(*)::int n from trackmaru.deletion_ledger')).toBe(0);
    expect(await n(w.db, 'select count(*)::int n from trackmaru.events where anon_id = $1', [A])).toBe(1);
    expect((await w.owner.get('/api/v1/sites')).status).toBe(503);
    expect((await w.owner.post(`/api/v1/sites/${w.sid}/visitor-deletions`, { anon_id: randomUUID() })).status).toBe(503);
    expect(ledgerLines(w.dir)).toHaveLength(2); // the same process takes no further deletion
    expect((await w.srv.req('GET', '/readyz')).json().checks.ledger).toBe('fail_closed');

    await w.srv.close();
    w.srv = await startTestServer(w.db, { ledger: { dir: w.dir } });
    expect((await w.srv.req('GET', '/readyz')).status).toBe(200);
    expect(await n(w.db, 'select count(*)::int n from trackmaru.events where anon_id = $1', [A])).toBe(0);
    expect((await w.db.admin('select ledger_seq::int s, anon_hmac from trackmaru.deletion_ledger')).rows).toEqual([{ s: 1, anon_hmac: anonHmac(TEST_LEDGER_SECRET, A) }]);
    expect(await n(w.db, 'select ledger_seq::int n from trackmaru.reconcile_watermark')).toBe(1);
    expect(w.srv.logs.some((l) => l.includes('ledger_replayed'))).toBe(true);
    const owner2 = rebind(w.owner, w.srv);
    expect(accepted(await owner2.post(`/api/v1/sites/${w.sid}/visitor-deletions`, { anon_id: randomUUID() }))).toBe(2);
  });
});
