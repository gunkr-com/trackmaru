// Process configuration from environment variables.
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validator } from './lib/contract.ts';
import { trustList } from './net/peer.ts';
import type { AppConfig } from './types.ts';

export interface ServerConfig {
  app: AppConfig;
  databaseUrl: string;
  migratorUrl: string | null; // when set, migrations run at start (advisory lock, forward only)
  host: string;
  port: number;
  metricsPort: number | null; // loopback only; 'off' disables
  // M3 (ADR-012): the deletion ledger is mandatory — no ledger, no start (architect M3 boundary (2)(c)).
  ledger: { dir: string; secret: string; secretFile: string | null };
  // M3-05 (ADR-013): absolute static roots; null = not served.
  static: { dashboard: string | null; sdk: string | null };
  backupDir: string | null; // only checked for disjointness here; the backup CLI takes its own output path
}

type Env = Record<string, string | undefined>;

const int = (env: Env, k: string, dflt: number, min = 0): number => {
  const v = env[k];
  if (v === undefined || v === '') return dflt;
  if (!/^\d+$/.test(v) || Number(v) < min || Number(v) > 65_535_000) throw new Error(`${k} must be an integer between ${min} and 65535000`);
  return Number(v);
};

export function loadConfig(env: Env): ServerConfig {
  const databaseUrl = env.TM_DATABASE_URL;
  if (!databaseUrl) throw new Error('TM_DATABASE_URL is required (runtime role trackmaru_app)');
  const origin = env.TM_PUBLIC_ORIGIN;
  // Same rule as the contract Origin (common.schema.json): lowercase host or [IPv6], port ≤ 65535, no path.
  if (!origin || !(validator('common', 'Origin')(origin) as boolean)) {
    throw new Error('TM_PUBLIC_ORIGIN is required: scheme://host[:port] of the dashboard/API (no path)');
  }
  const loopbackHttp = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
  const cookieSecure = env.TM_COOKIE_SECURE !== 'false';
  if (!cookieSecure && !loopbackHttp) throw new Error('TM_COOKIE_SECURE=false is allowed only for an http://localhost origin');
  const trustProxy = (env.TM_TRUST_PROXY ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  trustList(trustProxy); // validates
  const port = int(env, 'PORT', 8787);
  if (port > 65_535) throw new Error('PORT out of range');
  const metricsPort = env.TM_METRICS_PORT === 'off' ? null : int(env, 'TM_METRICS_PORT', 9464);
  const ledgerDir = absPath(env, 'TM_LEDGER_DIR');
  if (!ledgerDir) throw new Error('TM_LEDGER_DIR is required: absolute path of the deletion-ledger directory (separate volume)');
  return {
    app: {
      publicOrigin: origin,
      cookieSecure,
      trustProxy,
      limits: {
        collectPerKeyPerMin: int(env, 'TM_LIMIT_COLLECT_KEY', 3000, 1),
        collectPerPeerPerMin: int(env, 'TM_LIMIT_COLLECT_PEER', 600, 1),
        authPerPeerPerMin: int(env, 'TM_LIMIT_AUTH_PEER', 20, 1),
        authPerLoginPerMin: int(env, 'TM_LIMIT_AUTH_LOGIN', 10, 1),
        quotaSiteDaily: int(env, 'TM_QUOTA_SITE_DAILY', 1_000_000, 1),
        suspiciousPeerEventsPerMin: int(env, 'TM_SUSPICIOUS_PEER_EVENTS_PER_MIN', 300, 1),
      },
      migrationsDir: fileURLToPath(new URL('../migrations', import.meta.url)),
    },
    databaseUrl,
    migratorUrl: env.TM_MIGRATOR_DATABASE_URL || null,
    host: env.HOST || '127.0.0.1',
    port,
    metricsPort,
    ledger: { dir: ledgerDir, ...ledgerSecret(env) },
    static: { dashboard: absPath(env, 'TM_DASHBOARD_DIR'), sdk: absPath(env, 'TM_SDK_DIR') },
    backupDir: absPath(env, 'TM_BACKUP_DIR'),
  };
}

// Operator CLI subset (ledger / backup commands): no public origin or limits needed.
export function loadOpsEnv(env: Env): { ledgerDir: string | null; protectedDirs: string[]; secret: () => string } {
  const ledgerDir = absPath(env, 'TM_LEDGER_DIR');
  return {
    ledgerDir,
    protectedDirs: [ledgerDir, absPath(env, 'TM_DASHBOARD_DIR'), absPath(env, 'TM_SDK_DIR')].filter((x): x is string => !!x),
    secret: () => ledgerSecret(env).secret,
  };
}

function absPath(env: Env, k: string): string | null {
  const v = env[k];
  if (v === undefined || v === '') return null;
  if (!isAbsolute(v)) throw new Error(`${k} must be an absolute path`);
  return v;
}

const MIN_SECRET_BYTES = 32;
function ledgerSecret(env: Env): { secret: string; secretFile: string | null } {
  const file = env.TM_LEDGER_SECRET_FILE || null;
  const inline = env.TM_LEDGER_SECRET || null;
  if (file && inline) throw new Error('set only one of TM_LEDGER_SECRET_FILE and TM_LEDGER_SECRET, not both');
  if (!file && !inline) throw new Error('TM_LEDGER_SECRET_FILE (recommended) or TM_LEDGER_SECRET is required');
  if (file && !isAbsolute(file)) throw new Error('TM_LEDGER_SECRET_FILE must be an absolute path');
  const secret = file ? readFileSync(file, 'utf8').replace(/\r?\n$/, '') : inline!;
  if (Buffer.byteLength(secret) < MIN_SECRET_BYTES) throw new Error(`the ledger secret must be at least ${MIN_SECRET_BYTES} bytes`);
  return { secret, secretFile: file };
}

function realDir(k: string, p: string): string {
  let st;
  try {
    st = statSync(p);
  } catch {
    throw new Error(`${k} does not exist`);
  }
  if (!st.isDirectory()) throw new Error(`${k} must be a directory`);
  return realpathSync(p);
}

// No symlink and no dot segment anywhere under a static root (ADR-013, V-11asset).
function scanStatic(k: string, root: string) {
  for (const name of readdirSync(root)) {
    const p = join(root, name);
    if (name.startsWith('.')) throw new Error(`${k} contains a dotfile`);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) throw new Error(`${k} contains a symlink`);
    if (st.isDirectory()) scanStatic(k, p);
  }
}

// Start check (architect M3 boundary (2)(a)): every protected location and static root exists and none lies inside
// another (realpath, both directions), so no static route can ever reach the ledger, the secret or a backup.
export function verifyPaths(cfg: ServerConfig): void {
  const items: { k: string; real: string }[] = [{ k: 'TM_LEDGER_DIR', real: realDir('TM_LEDGER_DIR', cfg.ledger.dir) }];
  if (cfg.ledger.secretFile) items.push({ k: 'TM_LEDGER_SECRET_FILE', real: realpathSync(cfg.ledger.secretFile) });
  if (cfg.backupDir) items.push({ k: 'TM_BACKUP_DIR', real: realDir('TM_BACKUP_DIR', cfg.backupDir) });
  for (const [k, p] of [['TM_DASHBOARD_DIR', cfg.static.dashboard], ['TM_SDK_DIR', cfg.static.sdk]] as const) {
    if (!p) continue;
    const real = realDir(k, p);
    scanStatic(k, real);
    items.push({ k, real });
  }
  const within = (a: string, b: string) => a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
  for (const a of items) for (const b of items) {
    if (a !== b && within(a.real, b.real)) throw new Error(`${a.k} must not be inside ${b.k} (or the same path)`);
  }
}
