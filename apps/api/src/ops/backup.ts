// `backup <out>` / `restore <file>` (M3-03, architect boundary (3)). pg_dump / pg_restore come from PATH (the image
// ships postgresql-client 18.7) and must be at least the server major. Connection secrets go to the child only via
// PG* environment variables — never argv or output. Backups are custom-format dumps of the trackmaru tables (no
// ledger: the ledger volume and LEDGER_SECRET are backed up separately), written 0600 through a temp file. Restore
// targets an empty, initialised DB (init.sql roles/schema) in one transaction: a failure applies nothing. After a
// restore, the app's start check replays every ledger deletion newer than the backup (ADR-012).
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, realpathSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';
import type { Queryable } from '../db/pool.ts';
import { SingletonHeld } from '../ledger/singleton.ts';

export type PgTool = 'pg_dump' | 'pg_restore';
export interface Exec {
  run(tool: PgTool, args: string[], env: Record<string, string>, io: { stdinFile?: string; stdoutFd?: number }): Promise<{ code: number | null; stdout: string; stderr: string }>;
}
export interface BackupDeps {
  url: string; // migrator URL (schema owner)
  exec: Exec;
  q: Queryable;
  forbiddenDirs: readonly string[]; // ledger dir, static roots: never write a backup there
}
// ADR-012 addendum: restore holds the same DB-session singleton as the server (a starting app would migrate the same
// schema mid-restore). Held → refuse before any query or tool run.
export interface RestoreDeps extends BackupDeps {
  lock: () => Promise<{ release(): Promise<void> }>;
}
export interface OpResult {
  code: number;
  lines: string[];
}

export function pgEnv(url: string): Record<string, string> {
  const u = new URL(url);
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') throw new Error('not a postgres URL');
  return {
    PGHOST: decodeURIComponent(u.hostname.replace(/^\[|\]$/g, '')),
    PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
  };
}

const redact = (s: string) => s.replace(/postgres(ql)?:\/\/\S+/g, '[url]').split('\n').filter(Boolean).slice(-3).join(' | ');

async function versionGuard(d: BackupDeps, tool: PgTool, env: Record<string, string>): Promise<string | null> {
  const [s] = await d.q.query<{ v: number }>("select current_setting('server_version_num')::int as v");
  const server = Math.floor(Number(s!.v) / 10_000);
  const r = await d.exec.run(tool, ['--version'], env, {});
  const m = /\(PostgreSQL\) (\d+)/.exec(r.stdout);
  if (r.code !== 0 || !m) return `fail: ${tool} not found on PATH or unreadable version`;
  if (Number(m[1]) < server) return `fail: ${tool} ${m[1]} is older than the server (${server})`;
  return null;
}

const inside = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

export async function runBackup(d: BackupDeps, out: string): Promise<OpResult> {
  if (!isAbsolute(out)) return { code: 1, lines: ['fail: the backup path must be absolute'] };
  let parent: string;
  try {
    parent = realpathSync(dirname(out));
  } catch {
    return { code: 1, lines: ['fail: the backup directory does not exist'] };
  }
  for (const f of d.forbiddenDirs) {
    if (existsSync(f) && inside(parent, realpathSync(f))) return { code: 1, lines: ['refused: the backup path is inside the ledger directory or a static root'] };
  }
  if (existsSync(out)) return { code: 1, lines: ['refused: the backup file already exists'] };
  const env = pgEnv(d.url);
  const bad = await versionGuard(d, 'pg_dump', env);
  if (bad) return { code: 1, lines: [bad] };
  const target = join(parent, basename(out));
  const tmp = `${target}.partial-${randomBytes(4).toString('hex')}`;
  const fd = openSync(tmp, 'wx', 0o600);
  let ok = false;
  try {
    const r = await d.exec.run('pg_dump', ['--format=custom', '--table=trackmaru.*', '--no-owner'], env, { stdoutFd: fd });
    if (r.code !== 0) return { code: 1, lines: [`fail: pg_dump exited ${r.code}: ${redact(r.stderr)}`] };
    fsyncSync(fd);
    ok = true;
  } finally {
    closeSync(fd);
    if (!ok) unlinkSync(tmp);
  }
  renameSync(tmp, target);
  const dfd = openSync(parent, 'r');
  try {
    fsyncSync(dfd);
  } finally {
    closeSync(dfd);
  }
  return { code: 0, lines: [`backup: ${target} (${statSync(target).size} bytes, mode 0600). Back up the ledger volume and LEDGER_SECRET separately.`] };
}

export async function runRestore(d: RestoreDeps, file: string): Promise<OpResult> {
  let lock;
  try {
    lock = await d.lock();
  } catch (e) {
    if (e instanceof SingletonHeld) return { code: 1, lines: ['refused: a trackmaru instance holds the DB lock — stop the app first'] };
    throw e;
  }
  try {
    return await restoreLocked(d, file);
  } finally {
    await lock.release();
  }
}

async function restoreLocked(d: BackupDeps, file: string): Promise<OpResult> {
  if (!isAbsolute(file) || !existsSync(file)) return { code: 1, lines: ['fail: the archive path must be an existing absolute path'] };
  const env = pgEnv(d.url);
  const bad = await versionGuard(d, 'pg_restore', env);
  if (bad) return { code: 1, lines: [bad] };
  const [t] = await d.q.query<{ n: number }>("select count(*)::int as n from information_schema.tables where table_schema = 'trackmaru'");
  if (Number(t!.n) > 0) return { code: 1, lines: ['refused: the target DB is not empty (restore only into a new, initialised, empty DB)'] };
  const list = await d.exec.run('pg_restore', ['--list'], env, { stdinFile: file });
  if (list.code !== 0) return { code: 1, lines: [`fail: unreadable archive, nothing was applied: ${redact(list.stderr)}`] };
  const r = await d.exec.run('pg_restore', ['--single-transaction', '--exit-on-error', '--no-owner', '--dbname', env.PGDATABASE!], env, { stdinFile: file });
  if (r.code !== 0) return { code: 1, lines: [`fail: pg_restore exited ${r.code}; nothing was applied (single transaction): ${redact(r.stderr)}`] };
  return { code: 0, lines: [`restored into ${env.PGDATABASE}. Start the app: its ledger start check replays every deletion newer than this backup.`] };
}

// Production runner: the tools from PATH with a minimal environment. A spawn failure emits 'error' and may still emit
// 'close': the stdin fd is released and the promise settled exactly once (a second close could hit a reused fd).
export const spawnExec: Exec = {
  run(tool, args, env, io) {
    return new Promise((resolve, reject) => {
      const stdin = io.stdinFile ? openSync(io.stdinFile, 'r') : 'ignore';
      let done = false;
      const finish = (fn: () => void) => {
        if (done) return;
        done = true;
        if (typeof stdin === 'number') closeSync(stdin);
        fn();
      };
      let child;
      try {
        child = spawn(tool, args, { env: { PATH: process.env.PATH ?? '', ...env }, stdio: [stdin, io.stdoutFd ?? 'pipe', 'pipe'] });
      } catch (e) {
        return finish(() => reject(e));
      }
      let stdout = '';
      let stderr = '';
      child.stdout?.on('data', (b) => (stdout += b));
      child.stderr?.on('data', (b) => (stderr += b));
      child.on('error', (e) =>
        finish(() => ((e as NodeJS.ErrnoException).code === 'ENOENT' ? resolve({ code: 127, stdout: '', stderr: `${tool}: not found` }) : reject(e))),
      );
      child.on('close', (code) => finish(() => resolve({ code, stdout, stderr })));
    });
  },
};
