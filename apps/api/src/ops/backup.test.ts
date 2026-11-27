// Backup / restore CLI logic (M3-03, architect boundary (3)) with a scripted pg_dump / pg_restore. The real rehearsal
// against PostgreSQL 18.7 is tests/db/backup.test.ts.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { fakeDb } from '../../tests/support/fake-deps.ts';
import { closeSync as closeFd, fstatSync, openSync } from 'node:fs';
import { SingletonHeld } from '../ledger/singleton.ts';
import { pgEnv, runBackup, runRestore, spawnExec, type Exec } from './backup.ts';

// ADR-012 addendum: restore holds the same DB-session singleton as the server. Default fake: lock free, release counted.
const locks = { taken: 0, released: 0 };
const freeLock = async () => (locks.taken++, { release: async () => void locks.released++ });
const heldLock = async (): Promise<{ release(): Promise<void> }> => {
  throw new SingletonHeld('another trackmaru instance holds the ledger lock');
};

const ROOT = mkdtempSync(join(tmpdir(), 'tm-t1vn-bak-unit-'));
afterAll(() => {
  if (ROOT.startsWith(join(tmpdir(), 'tm-t1vn-bak-unit-'))) rmSync(ROOT, { recursive: true });
});
const URL = 'postgresql://trackmaru_migrator:s3cret-pw@127.0.0.1:55432/tm_db_x';
const q18 = (tables = 0) => fakeDb((sql) => (/server_version_num/.test(sql) ? [{ v: 180007 }] : /information_schema.tables/.test(sql) ? [{ n: tables }] : []));

function fakeExec(o: { major?: number; code?: number } = {}) {
  const calls: { tool: string; args: string[]; env: Record<string, string> }[] = [];
  const exec: Exec = {
    async run(tool, args, env, io) {
      calls.push({ tool, args, env });
      if (args[0] === '--version') return { code: 0, stdout: `${tool} (PostgreSQL) ${o.major ?? 18}.7\n`, stderr: '' };
      if (io.stdoutFd !== undefined) writeSync(io.stdoutFd, 'PGDMP-archive-bytes');
      return { code: o.code ?? 0, stdout: args.includes('--list') ? ';\n' : '', stderr: o.code ? 'pg_dump: error: boom' : '' };
    },
  };
  return { exec, calls };
}
const dirs = () => {
  const d = mkdtempSync(join(ROOT, 'c-'));
  mkdirSync(join(d, 'ledger'));
  mkdirSync(join(d, 'backup'));
  return { ledger: join(d, 'ledger'), backup: join(d, 'backup') };
};

describe('pgEnv', () => {
  it('maps a postgres URL to PG* variables (the password travels only in the child env)', () => {
    expect(pgEnv(URL)).toEqual({ PGHOST: '127.0.0.1', PGPORT: '55432', PGUSER: 'trackmaru_migrator', PGPASSWORD: 's3cret-pw', PGDATABASE: 'tm_db_x' });
    expect(() => pgEnv('mysql://x')).toThrow();
  });
});

describe('runBackup', () => {
  it('custom-format dump of the trackmaru tables to a 0600 file; no URL or password in argv or output', async () => {
    const d = dirs();
    const { exec, calls } = fakeExec();
    const out = join(d.backup, 'db.dump');
    const r = await runBackup({ url: URL, exec, q: q18(), forbiddenDirs: [d.ledger] }, out);
    expect(r.code).toBe(0);
    expect(statSync(out).mode & 0o777).toBe(0o600);
    const dump = calls.find((c) => c.tool === 'pg_dump' && c.args[0] !== '--version')!;
    expect(dump.args).toEqual(['--format=custom', '--table=trackmaru.*', '--no-owner']);
    expect(dump.env.PGPASSWORD).toBe('s3cret-pw');
    const visible = JSON.stringify(calls.map((c) => c.args)) + r.lines.join('\n');
    expect(visible).not.toContain('s3cret-pw');
    expect(visible).not.toContain('postgresql://');
    expect(readdirSync(d.backup)).toEqual(['db.dump']);
  });
  it('refuses a pg_dump older than the server major (exit 1, nothing written)', async () => {
    const d = dirs();
    const r = await runBackup({ url: URL, exec: fakeExec({ major: 17 }).exec, q: q18(), forbiddenDirs: [] }, join(d.backup, 'db.dump'));
    expect([r.code, r.lines.join('\n')]).toEqual([1, expect.stringMatching(/pg_dump 17 is older than the server \(18\)/)]);
    expect(readdirSync(d.backup)).toEqual([]);
  });
  it('refuses an output inside a protected dir (ledger, static roots), a relative path and an existing file', async () => {
    const d = dirs();
    const deps = { url: URL, exec: fakeExec().exec, q: q18(), forbiddenDirs: [d.ledger] };
    expect((await runBackup(deps, join(d.ledger, 'db.dump'))).code).toBe(1);
    expect((await runBackup(deps, 'db.dump')).code).toBe(1);
    writeFileSync(join(d.backup, 'exists.dump'), 'x');
    expect((await runBackup(deps, join(d.backup, 'exists.dump'))).code).toBe(1);
    expect(readdirSync(d.ledger)).toEqual([]);
  });
  it('a failing pg_dump leaves no partial file and exits non-zero', async () => {
    const d = dirs();
    const r = await runBackup({ url: URL, exec: fakeExec({ code: 1 }).exec, q: q18(), forbiddenDirs: [] }, join(d.backup, 'db.dump'));
    expect(r.code).toBe(1);
    expect(readdirSync(d.backup)).toEqual([]);
  });
});

describe('runRestore', () => {
  const archive = () => {
    const d = dirs();
    const f = join(d.backup, 'db.dump');
    writeFileSync(f, 'PGDMP');
    return f;
  };
  it('into an empty target: pg_restore --single-transaction --exit-on-error --no-owner, archive on stdin, db name only', async () => {
    const { exec, calls } = fakeExec();
    const f = archive();
    const r = await runRestore({ url: URL, exec, q: q18(0), forbiddenDirs: [], lock: freeLock }, f);
    expect(r.code).toBe(0);
    const main = calls.filter((c) => c.tool === 'pg_restore' && c.args[0] !== '--version' && !c.args.includes('--list'));
    expect(main.map((c) => c.args)).toEqual([['--single-transaction', '--exit-on-error', '--no-owner', '--dbname', 'tm_db_x']]);
    expect(JSON.stringify(calls.map((c) => c.args)) + r.lines.join('\n')).not.toContain('s3cret-pw');
  });
  it('refuses a non-empty target, a missing archive and an old pg_restore — no restore attempted', async () => {
    const f = archive();
    for (const [deps, file] of [
      [{ url: URL, exec: fakeExec().exec, q: q18(3), forbiddenDirs: [], lock: freeLock }, f],
      [{ url: URL, exec: fakeExec().exec, q: q18(0), forbiddenDirs: [], lock: freeLock }, join(ROOT, 'missing.dump')],
      [{ url: URL, exec: fakeExec({ major: 16 }).exec, q: q18(0), forbiddenDirs: [], lock: freeLock }, f],
    ] as const) {
      expect((await runRestore(deps, file)).code).toBe(1);
    }
    expect(existsSync(f)).toBe(true);
  });
  it('ADR-012: a held singleton (app running) → exit 1 "stop the app first", no DB query and no pg tool run at all', async () => {
    const { exec, calls } = fakeExec();
    const q = q18(0);
    const r = await runRestore({ url: URL, exec, q, forbiddenDirs: [], lock: heldLock }, archive());
    expect([r.code, r.lines.join('\n')]).toEqual([1, expect.stringMatching(/stop the app first/)]);
    expect(calls).toEqual([]);
    expect(q.calls).toEqual([]);
  });
  it('ADR-012: the lock is taken before anything else and released once on success, refusal and failure', async () => {
    for (const deps of [
      { url: URL, exec: fakeExec().exec, q: q18(0), forbiddenDirs: [], lock: freeLock },
      { url: URL, exec: fakeExec().exec, q: q18(3), forbiddenDirs: [], lock: freeLock },
      { url: URL, exec: fakeExec({ code: 1 }).exec, q: q18(0), forbiddenDirs: [], lock: freeLock },
    ]) {
      const before = { ...locks };
      await runRestore(deps, archive());
      expect([locks.taken - before.taken, locks.released - before.released]).toEqual([1, 1]);
    }
  });
  it('a failing pg_restore exits non-zero and says nothing was applied (single transaction)', async () => {
    const r = await runRestore({ url: URL, exec: fakeExec({ code: 1 }).exec, q: q18(0), forbiddenDirs: [], lock: freeLock }, archive());
    expect([r.code, r.lines.join('\n')]).toEqual([1, expect.stringMatching(/nothing was applied/)]);
  });
});

// Parent review: a spawn failure emits 'error' and may also emit 'close'; the stdin fd must be closed exactly once, or a
// late second close could hit an fd number already reused by another open file.
describe('spawnExec resource cleanup', () => {
  it('missing tool + existing stdin file → resolves 127 once; the stdin fd is released once and a reused fd number stays open', async () => {
    const f = join(ROOT, 'stdin.dump');
    writeFileSync(f, 'PGDMP');
    const path = process.env.PATH;
    process.env.PATH = join(ROOT, 'no-such-bin');
    let r;
    try {
      r = await spawnExec.run('pg_restore', ['--list'], {}, { stdinFile: f });
    } finally {
      process.env.PATH = path;
    }
    expect(r.code).toBe(127);
    const reused = openSync(f, 'r'); // most likely takes the fd number the child's stdin just released
    await new Promise((res) => setTimeout(res, 100)); // any late 'close' handler would run now
    expect(() => fstatSync(reused)).not.toThrow();
    closeFd(reused);
  });
});
