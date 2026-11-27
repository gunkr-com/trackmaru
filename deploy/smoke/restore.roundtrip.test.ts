// Operator CLI round-trip restore smoke against disposable local Compose stacks.
// Run it AFTER image.smoke.test.ts on the same source stack (that run creates the owner `smoke.owner` and site
// `Smoke`). It stops the source app and creates a second compose project, so use it only on scratch stacks.
//   SMOKE_PROJECT          source compose project (running, set up by image.smoke.test.ts)
//   SMOKE_BASE             app base URL from the host (= TM_PUBLIC_ORIGIN; the target reuses the same port)
//   SMOKE_SENTINEL         marker planted in the ledger secret and backup volume (must never appear in CLI output)
//   SMOKE_TARGET_PROJECT   NEW compose project name for the restore target (its volumes must not exist yet)
//   SMOKE_DEPLOY_DIR       directory holding compose.yaml + .env + secrets/ used for both projects (local directory)
//   SMOKE_RESTORE_HOSTDIR  empty host directory in a local directory; backup copies land here and mount read-only
// Run: pnpm exec vitest run --config deploy/smoke/vitest.restore.config.mjs
import { spawnSync } from 'node:child_process';
import { chmodSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const env = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};
const SRC = env('SMOKE_PROJECT');
const BASE = env('SMOKE_BASE');
const SENTINEL = env('SMOKE_SENTINEL');
const TGT = env('SMOKE_TARGET_PROJECT');
const DEPLOY = env('SMOKE_DEPLOY_DIR');
const HOSTDIR = env('SMOKE_RESTORE_HOSTDIR');
const DRIVE = /\/Library\/CloudStorage\/|\/Google Drive\/|\/My Drive\//;

const DUMP = 'rt.dump';
const BACKUP_DIR = '/var/lib/trackmaru/backup';
const LEDGER = '/var/lib/trackmaru/ledger/deletions.jsonl';
const LOCK_SQL = "select pg_advisory_lock(hashtext('trackmaru:ledger-singleton'))";
const OWNER = { login: 'smoke.owner', password: 'smoke password long enough' };

interface Out {
  status: number;
  output: string;
}
// Only product output is checked for hygiene: operator CLI runs (cliOutputs) and server start attempts
// (serverOutputs). The harness's own observations (sha256sum, psql, docker inspect) are never collected, so the
// hygiene checks need no filtering.
const cliOutputs: string[] = [];
const serverOutputs: string[] = [];
const run = (cmd: string, args: string[], extraEnv: Record<string, string> = {}, cwd?: string): Out => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', cwd, env: { ...process.env, ...extraEnv } });
  return { status: r.status ?? 1, output: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};
const collect = (into: string[], o: Out): Out => {
  into.push(o.output);
  return o;
};
const docker = (...args: string[]) => run('docker', args);
const ok = (o: Out): string => {
  if (o.status !== 0) throw new Error(`exit ${o.status}: ${o.output}`);
  return o.output;
};
// `docker compose` for one project: the shell env overrides TM_COMPOSE_PROJECT from .env.
const compose = (project: string, ...args: string[]) => run('docker', ['compose', ...args], { TM_COMPOSE_PROJECT: project }, DEPLOY);
const srcCli = (...args: string[]) => collect(cliOutputs, docker('exec', `${SRC}-app-1`, 'node', 'src/cli.ts', ...args));
const tgtCompose = (...args: string[]) => compose(TGT, 'run', '--rm', '--no-deps', '-v', `${HOSTDIR}:/restore:ro`, 'app', ...args);
const tgtRun = (...args: string[]) => collect(cliOutputs, tgtCompose('src/cli.ts', ...args));
const tgtServer = () => collect(serverOutputs, tgtCompose('src/server.ts'));
const psql = (project: string, sql: string) =>
  ok(docker('exec', `${project}-db-1`, 'psql', '-U', 'postgres', '-d', 'trackmaru', '-v', 'ON_ERROR_STOP=1', '-Atc', sql)).trim();
const tableCount = (project: string) => Number(psql(project, "select count(*) from information_schema.tables where table_schema = 'trackmaru'"));
const get = (path: string, init: RequestInit = {}) => fetch(`${BASE}${path}`, { redirect: 'manual', ...init });

async function until<T>(what: string, ms: number, probe: () => Promise<T | null> | T | null): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v !== null) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

let cookie = '';
let csrf = '';
const api = (method: string, path: string, body?: unknown) =>
  get(path, {
    method,
    headers: { 'content-type': 'application/json', origin: BASE, cookie, 'x-csrf-token': csrf },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeAll(() => {
  for (const [k, v] of [['SMOKE_DEPLOY_DIR', DEPLOY], ['SMOKE_RESTORE_HOSTDIR', HOSTDIR]]) {
    if (DRIVE.test(v!)) throw new Error(`${k} must be in a local directory`);
  }
  if (readdirSync(HOSTDIR).length) throw new Error('SMOKE_RESTORE_HOSTDIR must be empty');
  if (ok(docker('volume', 'ls', '-q', '--filter', `name=^${TGT}_`)).trim()) throw new Error(`target ${TGT} already has volumes; use a new project name`);
  if (SRC === TGT) throw new Error('SMOKE_TARGET_PROJECT must differ from SMOKE_PROJECT');
});

describe('source: backup and refusal boundaries (app running)', () => {
  it('logs in as the smoke owner', async () => {
    const r = await get('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify(OWNER) });
    expect(r.status).toBe(200);
    cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
    csrf = ((await r.json()) as { csrf_token: string }).csrf_token;
  });

  it('creates the site that will be deleted after the backup', async () => {
    const r = await api('POST', '/api/v1/sites', { name: 'RT-del', timezone: 'America/Vancouver', origins: ['http://rt.localhost:5102'] });
    expect(r.status).toBe(201);
    expect(psql(SRC, "select count(*) from trackmaru.sites where name in ('Smoke', 'RT-del')")).toBe('2');
  });

  it('backup writes a 0600 custom dump into the backup volume', () => {
    const o = srcCli('backup', `${BACKUP_DIR}/${DUMP}`);
    expect(o.status, o.output).toBe(0);
    expect(o.output).toMatch(/mode 0600/);
    expect(ok(docker('exec', `${SRC}-app-1`, 'stat', '-c', '%a', `${BACKUP_DIR}/${DUMP}`)).trim()).toBe('600');
  });

  it('backup refuses an existing file, a relative path and the ledger directory (exit 1, nothing written)', () => {
    const existing = srcCli('backup', `${BACKUP_DIR}/${DUMP}`);
    expect(existing.status).toBe(1);
    expect(existing.output).toMatch(/already exists/);
    const relative = srcCli('backup', DUMP);
    expect(relative.status).toBe(1);
    expect(relative.output).toMatch(/absolute/);
    const ledgerDir = srcCli('backup', '/var/lib/trackmaru/ledger/x.dump');
    expect(ledgerDir.status).toBe(1);
    expect(ledgerDir.output).toMatch(/refused/);
    expect(docker('exec', `${SRC}-app-1`, 'test', '-e', '/var/lib/trackmaru/ledger/x.dump').status).not.toBe(0);
  });

  it('restore is refused while the app runs: the singleton is taken first (exit 1, before the non-empty check)', () => {
    const o = srcCli('restore', `${BACKUP_DIR}/${DUMP}`);
    expect(o.status).toBe(1);
    expect(o.output).toMatch(/refused: a trackmaru instance holds the DB lock — stop the app first/);
    expect(o.output).not.toMatch(/not empty/);
  });

  it('deletes the site after the backup (ledger-first, 202)', async () => {
    const id = psql(SRC, "select site_id from trackmaru.sites where name = 'RT-del'");
    const r = await api('DELETE', `/api/v1/sites/${id}`, { confirm_name: 'RT-del' });
    expect(r.status).toBe(202);
    expect(((await r.json()) as { ledger_seq: number }).ledger_seq).toBeGreaterThanOrEqual(1);
    expect(psql(SRC, "select count(*) from trackmaru.sites where name = 'RT-del'")).toBe('0');
  });

  it('ledger verify is ok against the DB; restore and rebuild are refused while the app runs', () => {
    const v = srcCli('ledger', 'verify');
    expect(v.status, v.output).toBe(0);
    expect(v.output).toMatch(/^ok: \d+ entries/m);
    expect(v.output).toMatch(/db: ok/);
    const before = ok(docker('exec', `${SRC}-app-1`, 'sha256sum', LEDGER)).split(' ')[0];
    const restore = srcCli('ledger', 'restore', LEDGER);
    expect(restore.status).toBe(1);
    expect(restore.output).toMatch(/stop the app first/);
    const noFlag = srcCli('ledger', 'rebuild-from-db');
    expect(noFlag.status).toBe(2);
    expect(noFlag.output).toMatch(/--confirm-db-is-newest/);
    const locked = srcCli('ledger', 'rebuild-from-db', '--confirm-db-is-newest');
    expect(locked.status).toBe(1);
    expect(locked.output).toMatch(/stop the app first/);
    expect(ok(docker('exec', `${SRC}-app-1`, 'sha256sum', LEDGER)).split(' ')[0]).toBe(before);
  });

  it('copies the DB backup and the ledger out, then stops the source app', () => {
    ok(docker('cp', `${SRC}-app-1:${BACKUP_DIR}/${DUMP}`, join(HOSTDIR, DUMP)));
    ok(docker('cp', `${SRC}-app-1:${LEDGER}`, join(HOSTDIR, 'deletions.jsonl')));
    // Scratch copies only: the container user (uid 1000) must read them through the read-only bind mount.
    for (const f of [DUMP, 'deletions.jsonl']) chmodSync(join(HOSTDIR, f), 0o644);
    ok(compose(SRC, 'stop', 'app'));
  });
});

describe('target: new compose project, restore, replay', () => {
  it('starts only db + db-init with fresh volumes (no app, no tables)', async () => {
    ok(compose(TGT, 'up', '-d', 'db', 'db-init'));
    await until('db-init to finish', 120_000, () => {
      const s = docker('inspect', '-f', '{{.State.Status}} {{.State.ExitCode}}', `${TGT}-db-init-1`).output.trim();
      if (s.startsWith('exited') && s !== 'exited 0') throw new Error(`db-init failed: ${s}`);
      return s === 'exited 0' ? s : null;
    });
    expect(tableCount(TGT)).toBe(0);
  });

  // Two-way exclusion (ADR-012): another session holds the instance singleton (as a running restore or app would).
  // DB restore, `migrate` and a server start must all refuse before touching the DB: the schema stays empty.
  it('while another session holds the singleton: restore, migrate and server start are refused, nothing applied', async () => {
    ok(docker('exec', '-d', `${TGT}-db-1`, 'psql', '-U', 'postgres', '-d', 'trackmaru', '-c', LOCK_SQL, '-c', 'select pg_sleep(90)'));
    const held = () => psql(TGT, "select count(*) from pg_locks where locktype = 'advisory' and granted");
    await until('the lock holder', 20_000, () => (held() === '1' ? true : null));
    try {
      const restore = tgtRun('restore', `/restore/${DUMP}`);
      expect(restore.status, restore.output).toBe(1);
      expect(restore.output).toMatch(/refused: a trackmaru instance holds the DB lock — stop the app first/);
      expect(tableCount(TGT)).toBe(0);

      const migrate = tgtRun('migrate');
      expect(migrate.status, migrate.output).toBe(1);
      expect(migrate.output).toMatch(/error: another trackmaru instance holds the ledger lock/);
      expect(tableCount(TGT)).toBe(0);

      const server = tgtServer();
      expect(server.status, server.output).toBe(1);
      expect(server.output).toMatch(/startup failed: another trackmaru instance holds the ledger lock/);
      expect(tableCount(TGT)).toBe(0);
      expect(held(), 'the holder still owns the lock').toBe('1');
    } finally {
      psql(TGT, "select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and granted and pid <> pg_backend_pid()");
      await until('the lock release', 20_000, () => (held() === '0' ? true : null));
    }
  });

  it('DB restore into the empty initialised DB succeeds in one transaction', () => {
    const o = tgtRun('restore', `/restore/${DUMP}`);
    expect(o.status, o.output).toBe(0);
    expect(tableCount(TGT)).toBeGreaterThan(0);
    expect(psql(TGT, "select count(*) from trackmaru.sites where name = 'RT-del'")).toBe('1');
  });

  it('ledger restore installs the newer ledger; verify reports replay pending', () => {
    const r = tgtRun('ledger', 'restore', '/restore/deletions.jsonl');
    expect(r.status, r.output).toBe(0);
    expect(r.output).toMatch(/^restored: \d+ entries/m);
    const v = tgtRun('ledger', 'verify');
    expect(v.status, v.output).toBe(0);
    expect(v.output).toMatch(/db: ok \(watermark \d+, replay pending [1-9]\d*\)/);
  });

  it('a second DB restore into the now non-empty target is refused', () => {
    const o = tgtRun('restore', `/restore/${DUMP}`);
    expect(o.status).toBe(1);
    expect(o.output).toMatch(/not empty/);
  });

  it('app start replays the deletion newer than the backup, then becomes ready', async () => {
    ok(compose(TGT, 'up', '-d', 'app'));
    await until('/readyz 200', 150_000, async () => {
      try {
        return (await get('/readyz')).status === 200 ? true : null;
      } catch {
        return null;
      }
    });
    expect(psql(TGT, "select count(*) from trackmaru.sites where name = 'Smoke'")).toBe('1');
    expect(psql(TGT, "select count(*) from trackmaru.sites where name = 'RT-del'")).toBe('0');
    const v = collect(cliOutputs, docker('exec', `${TGT}-app-1`, 'node', 'src/cli.ts', 'ledger', 'verify'));
    expect(v.output).toMatch(/replay pending 0\)/);
  });
});

describe('product output hygiene', () => {
  it('operator CLI output: no connection URL, secret sentinel or 64-hex value (HMAC/hash)', () => {
    expect(cliOutputs.length).toBeGreaterThan(10);
    const all = cliOutputs.join('\n');
    expect(all).not.toMatch(/postgres(ql)?:\/\/\S+/);
    expect(all).not.toContain(SENTINEL);
    expect(all).not.toMatch(/\b[0-9a-f]{64}\b/);
  });

  it('refused server start output: no connection URL or secret sentinel', () => {
    expect(serverOutputs.length).toBe(1);
    const all = serverOutputs.join('\n');
    expect(all).not.toMatch(/postgres(ql)?:\/\/\S+/);
    expect(all).not.toContain(SENTINEL);
  });
});
