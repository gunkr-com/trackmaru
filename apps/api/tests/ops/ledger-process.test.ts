// Ops (serial): real processes on an isolated DB + a temp ledger dir. I-DEL-04 / FX-15(a): SIGKILL right after the
// fsync → no response → restart replays → deleted, /readyz 200. I-DEL-08: a second instance on the same DB fails to
// start (advisory lock, clear log); after SIGKILL of the first the lock is free and a new instance starts — a stale
// PID-like file in the ledger dir plays no part.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { insertEvent } from '../support/fixtures.ts';
import type { RawResponse, TestServer } from '../support/server.ts';

const SERVER = fileURLToPath(new URL('../../src/server.ts', import.meta.url));
const CRASH = fileURLToPath(new URL('../support/crash-server.ts', import.meta.url));
const PREFIX = join(tmpdir(), 'tm-t1vn-ops-ledger-');
const SECRET = 'ops-ledger-secret-0123456789abcdef0123';

interface Proc { child: ChildProcess; out: () => string; port: number; exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }> }

function launch(script: string, db: TestDb, dir: string): Promise<Proc> {
  const child = spawn(process.execPath, [script], {
    env: {
      PATH: process.env.PATH ?? '', TM_DATABASE_URL: db.appUrl, TM_MIGRATOR_DATABASE_URL: db.migratorUrl, TM_PUBLIC_ORIGIN: 'http://localhost:8787',
      TM_COOKIE_SECURE: 'false', PORT: '0', TM_METRICS_PORT: 'off', TM_LEDGER_DIR: dir, TM_LEDGER_SECRET: SECRET,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout!.on('data', (d) => (out += d));
  child.stderr!.on('data', (d) => (out += d));
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child.once('exit', (code, signal) => r({ code, signal })));
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no start:\n${out}`)), 30_000);
    let done = false;
    void exit.then((e) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      resolve({ child, out: () => out, port: 0, exit: Promise.resolve(e) });
    });
    const poll = () => {
      if (done) return;
      const m = /"event":"server_listening","port":(\d+)/.exec(out) ?? /"port":(\d+)[^\n]*"event":"server_listening"/.exec(out);
      const listening = out.split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((j) => j?.event === 'server_listening');
      if (listening || m) {
        done = true;
        clearTimeout(t);
        resolve({ child, out: () => out, port: listening?.port ?? Number(m![1]), exit });
      } else setTimeout(poll, 25);
    };
    poll();
  });
}

const req = (port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
  new Promise<RawResponse>((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path, headers: body === undefined ? headers : { ...headers, 'content-length': String(Buffer.byteLength(body)) } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text, json: () => JSON.parse(text) }));
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
const asServer = (port: number) => ({ req: (m: string, p: string, o: { headers?: Record<string, string>; body?: string } = {}) => req(port, m, p, o.headers, o.body) }) as unknown as TestServer;
async function ready(port: number) {
  for (let i = 0; i < 200; i++) {
    const r = await req(port, 'GET', '/readyz');
    if (r.status === 200) return r;
    await new Promise((x) => setTimeout(x, 25));
  }
  throw new Error('not ready');
}
const n = async (db: TestDb, sql: string, p: unknown[] = []) => Number((await db.admin(sql, p)).rows[0]!.n);

describe('ledger processes', () => {
  let db: TestDb;
  let dir = '';
  const procs: ChildProcess[] = [];
  beforeAll(async () => {
    db = await createTestDb({ migrated: false });
    dir = mkdtempSync(PREFIX);
  });
  afterAll(async () => {
    for (const p of procs) if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL');
    await new Promise((r) => setTimeout(r, 200));
    await db.drop();
    if (dir.startsWith(PREFIX)) rmSync(dir, { recursive: true });
  });

  it('I-DEL-04 / FX-15(a): SIGKILL after the fsync → no response; the restarted process replays it before ready', async () => {
    const crash = await launch(CRASH, db, dir);
    procs.push(crash.child);
    await ready(crash.port);
    const owner = await setupOwner(asServer(crash.port), db);
    const site = await createSite(owner);
    const sid = site.site.site_id;
    const a = randomUUID();
    await insertEvent(db, sid, { anon: a, at: '2026-11-24T00:00:00Z' });
    const outcome = await owner.post(`/api/v1/sites/${sid}/visitor-deletions`, { anon_id: a }).then((r) => `status ${r.status}`, (e: Error) => `error ${(e as NodeJS.ErrnoException).code ?? e.message}`);
    expect(outcome).toMatch(/^error /); // the client never sees a success
    expect(await crash.exit).toEqual({ code: null, signal: 'SIGKILL' });
    const ledger = readFileSync(join(dir, 'deletions.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    expect(ledger.map((l) => [l.ledger_seq, l.kind])).toEqual([[0, 'init'], [1, 'anon']]);
    expect(await n(db, 'select count(*)::int n from trackmaru.deletion_ledger')).toBe(0);
    expect(await n(db, 'select count(*)::int n from trackmaru.events where anon_id = $1', [a])).toBe(1);

    const again = await launch(SERVER, db, dir);
    procs.push(again.child);
    const r = await ready(again.port);
    expect(r.json()).toEqual({ status: 'ready', checks: { db: 'ok', migrations: 'ok', ledger: 'ok' } });
    expect(await n(db, 'select count(*)::int n from trackmaru.events where anon_id = $1', [a])).toBe(0);
    expect(await n(db, 'select ledger_seq::int n from trackmaru.reconcile_watermark')).toBe(1);
    expect(again.out()).toContain('"event":"ledger_replayed"');
    expect(again.out()).not.toContain(a);
    again.child.kill('SIGTERM');
    expect((await again.exit).code).toBe(0);
  });

  it('I-DEL-08: a second instance fails to start with a clear log; SIGKILL of the first frees the lock; a stale PID file does not matter', async () => {
    const first = await launch(SERVER, db, dir);
    procs.push(first.child);
    await ready(first.port);
    const second = await launch(SERVER, db, dir);
    procs.push(second.child);
    expect(second.port).toBe(0); // never listened
    expect((await second.exit).code).toBe(1);
    expect(second.out()).toContain('"event":"ledger_singleton_held"');
    expect(second.out()).toContain('another trackmaru instance holds the ledger lock');
    expect((await req(first.port, 'GET', '/readyz')).status).toBe(200); // the first is unaffected

    writeFileSync(join(dir, 'server-pid'), String(first.child.pid)); // stale PID-style file: ignored by design
    first.child.kill('SIGKILL');
    expect((await first.exit).signal).toBe('SIGKILL');
    const third = await launch(SERVER, db, dir);
    procs.push(third.child);
    await ready(third.port);
    third.child.kill('SIGTERM');
    expect((await third.exit).code).toBe(0);
  });
});
