// Real-API e2e environment (no mocks): a per-run PostgreSQL database cloned from the backend's migrated template,
// the real API process (`node apps/api/src/server.ts`), the same-origin bridge serving the built dashboard, and a
// one-time setup token from the operator CLI. Interfaces agreed with backend t1vn on 2026-11-14:
// pg-templates exports {ADMIN_URL, APP_CRED, MIGRATOR_CRED, urlFor, newRunPrefix, prepareTemplates, cloneDatabase,
// cleanupPrefix, dropDatabase} are stable; tests/support/db.ts is NOT imported (vitest inject).
// Nothing is relaxed: TM_COOKIE_SECURE=false only because the origin is http://localhost; no CORS, no TRUST_PROXY.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createBridge } from './bridge.ts';

const API_DIR = fileURLToPath(new URL('../../api/', import.meta.url));
const DIST = fileURLToPath(new URL('../dist/', import.meta.url));

export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

/**
 * Per-run deletion ledger for the API start check (backend M3): an empty TM_LEDGER_DIR and a sibling 0600
 * TM_LEDGER_SECRET_FILE with a random secret (never printed). Both live in one temp root removed by cleanup().
 */
export function prepareLedger(): { env: { TM_LEDGER_DIR: string; TM_LEDGER_SECRET_FILE: string }; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'tm-dash-ledger-'));
  const dir = join(root, 'ledger');
  const secretDir = join(root, 'secret');
  mkdirSync(dir, { mode: 0o700 });
  mkdirSync(secretDir, { mode: 0o700 });
  const secretFile = join(secretDir, 'ledger-secret');
  writeFileSync(secretFile, randomBytes(32).toString('base64url'), { mode: 0o600 });
  return { env: { TM_LEDGER_DIR: dir, TM_LEDGER_SECRET_FILE: secretFile }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

export async function waitReady(
  origin: string,
  exited: () => boolean,
  log: () => string,
  { tries = 200, delayMs = 100 }: { tries?: number; delayMs?: number } = {},
) {
  for (let i = 0; i < tries; i++) {
    if (exited()) throw new Error(`API exited early: ${log()}`);
    try {
      const r = await fetch(`${origin}/readyz`);
      if (r.status === 200) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }
  throw new Error(`API not ready after ${tries} tries: ${log()}`);
}

/** Who serves the built dashboard: the test bridge (default) or the API's own static serving (TM_E2E_STATIC=api). */
export function staticMode(v: string | undefined): 'bridge' | 'api' {
  if (v === undefined || v === '' || v === 'bridge') return 'bridge';
  if (v === 'api') return 'api';
  throw new Error(`TM_E2E_STATIC must be "api" or unset, got ${JSON.stringify(v)}`);
}

export default async function globalSetup() {
  const mode = staticMode(process.env.TM_E2E_STATIC);
  // Imported lazily so the helper tests above run without the backend's pg dependency being loaded.
  const pgt = await import('../../api/tests/support/pg-templates.ts');
  const prefix = pgt.newRunPrefix('dash');
  const dbName = `${prefix}_c${randomBytes(4).toString('hex')}`;
  await pgt.prepareTemplates(prefix);
  await pgt.cloneDatabase(`${prefix}_mig`, dbName);
  const appUrl = pgt.urlFor(dbName, pgt.APP_CRED);

  const apiPort = await freePort();
  const apiOrigin = `http://127.0.0.1:${apiPort}`;
  // api mode: the API serves dist itself (TM_DASHBOARD_DIR, backend cache + CSP headers) on its own origin.
  const bridge: http.Server | null = mode === 'bridge' ? createBridge({ distDir: DIST, apiOrigin }) : null;
  const bridgePort = bridge
    ? await new Promise<number>((r) => bridge.listen(0, '127.0.0.1', () => r((bridge.address() as net.AddressInfo).port)))
    : apiPort;
  const base = `http://localhost:${bridgePort}`;
  console.log(`real-api e2e static mode: ${mode} (${base})`);
  const stateDir = mkdtempSync(join(tmpdir(), 'tm-dash-real-'));
  const stateFile = join(stateDir, 'state.json');

  const ledger = prepareLedger();
  let apiLog = '';
  const api: ChildProcess = spawn(process.execPath, ['src/server.ts'], {
    cwd: API_DIR,
    env: {
      PATH: process.env.PATH,
      TM_DATABASE_URL: appUrl,
      TM_MIGRATOR_DATABASE_URL: pgt.urlFor(dbName, pgt.MIGRATOR_CRED),
      TM_PUBLIC_ORIGIN: base,
      HOST: '127.0.0.1',
      PORT: String(apiPort),
      TM_COOKIE_SECURE: 'false',
      TM_METRICS_PORT: 'off',
      ...ledger.env,
      ...(mode === 'api' ? { TM_DASHBOARD_DIR: DIST.replace(/\/$/, '') } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  api.stdout!.on('data', (c: Buffer) => (apiLog += c.toString()));
  api.stderr!.on('data', (c: Buffer) => (apiLog += c.toString()));

  const teardown = async () => {
    if (api.exitCode === null) {
      api.kill('SIGTERM');
      await new Promise((r) => api.once('exit', r));
    }
    if (bridge) await new Promise<void>((r) => bridge.close(() => r()));
    await pgt.cleanupPrefix(prefix);
    ledger.cleanup();
  };

  try {
    await waitReady(apiOrigin, () => api.exitCode !== null, () => apiLog);
    const { stdout } = await promisify(execFile)(process.execPath, ['src/cli.ts', 'setup-token'], {
      cwd: API_DIR,
      env: { PATH: process.env.PATH, TM_DATABASE_URL: appUrl },
    });
    const setupToken = stdout.trim();
    if (!setupToken || setupToken.includes('\n')) throw new Error('setup-token did not print exactly one line');
    // Workers read this file (path via env, outside Playwright's cleaned output dir). Token and DB URLs are never
    // printed into the report.
    writeFileSync(stateFile, JSON.stringify({ base, setupToken }));
    process.env.TM_E2E_STATE = stateFile;
  } catch (e) {
    await teardown();
    throw e;
  }

  return async () => {
    await teardown();
    process.stdout.write(`real-api e2e teardown: API exit ${api.exitCode}, databases ${prefix}* dropped\n`);
    // Server log lines (JSON events; no IP/UA per ADR R2-03) are kept next to the state file for evidence.
    writeFileSync(join(stateDir, 'api-log.txt'), apiLog);
    process.stdout.write(`real-api e2e: API log kept at ${join(stateDir, 'api-log.txt')}\n`);
  };
}
