// M3-05 image smoke + V-11asset real-image re-verification (architect). Runs against a stack started from
// deploy/compose.yaml with a local image; it never builds, pushes or publishes anything.
//   SMOKE_PROJECT   compose project name (containers <project>-app-1, <project>-db-1)
//   SMOKE_BASE      app base URL as reached from the host, e.g. http://127.0.0.1:18787 (= TM_PUBLIC_ORIGIN)
//   SMOKE_SENTINEL  random marker written into the ledger secret and the backup volume before the run
//   SMOKE_SDK_SHA   expected sha256 of the served /s/v1/tm.js (frozen SDK)
// Run: pnpm exec vitest run --config deploy/smoke/vitest.config.mjs
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';

const env = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};
const PROJECT = env('SMOKE_PROJECT');
const BASE = env('SMOKE_BASE');
const SENTINEL = env('SMOKE_SENTINEL');
const SDK_SHA = env('SMOKE_SDK_SHA');
const APP = `${PROJECT}-app-1`;
const DB = `${PROJECT}-db-1`;

const docker = (...args: string[]): string => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const dockerStatus = (...args: string[]): number => dockerRun(...args).status;
const dockerRun = (...args: string[]): { status: number; output: string } => {
  try {
    return { status: 0, output: execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (e) {
    const x = e as { status?: number; stdout?: string; stderr?: string };
    return { status: x.status ?? 1, output: `${x.stdout ?? ''}${x.stderr ?? ''}` };
  }
};
const get = (path: string, init: RequestInit = {}) => fetch(`${BASE}${path}`, { redirect: 'manual', ...init });

let indexHtml = '';
beforeAll(async () => {
  const r = await get('/');
  indexHtml = await r.text();
});

describe('image and container hardening', () => {
  it('runs as the non-root node user and cannot write the code directory', () => {
    expect(docker('exec', APP, 'id', '-u').trim()).toBe('1000');
    expect(dockerStatus('exec', APP, 'sh', '-c', 'touch /app/smoke-write-test')).not.toBe(0);
  });

  it('mounts only named volumes and the ledger secret from a local directory', () => {
    for (const c of [APP, DB]) {
      const mounts = JSON.parse(docker('inspect', '-f', '{{json .Mounts}}', c)) as Array<{ Type: string; Source: string; Destination: string }>;
      for (const m of mounts) {
        expect(m.Source).not.toMatch(/\/Library\/CloudStorage\/|\/Google Drive\/|\/My Drive\//);
        if (m.Type === 'bind') expect(m.Destination).toBe('/run/secrets/tm_ledger_secret');
        else expect(m.Type).toBe('volume');
      }
    }
  });

  it('container healthcheck targets readiness (/readyz), not liveness', () => {
    const hc = JSON.parse(docker('inspect', '-f', '{{json .Config.Healthcheck}}', APP)) as { Test: string[] };
    expect(hc.Test.join(' ')).toContain('/readyz');
    expect(hc.Test.join(' ')).not.toContain('/healthz');
  });

  it('image content audit: no .env or .env.* file anywhere under /app', () => {
    expect(docker('exec', APP, 'find', '/app', '-name', '.env', '-o', '-name', '.env.*').trim()).toBe('');
  });

  // QA audit r1 (qa-claude-m3-audit-r1.md): the only advisory (minimatch 10.2.6) sits under the root devDependency
  // typescript-eslint. Prove the runtime image holds production dependencies only.
  it('runtime image has no devDependencies (pnpm --prod install; no dev-only package, no minimatch 10.x, no dev bins)', () => {
    const manifests = ['package.json', 'apps/api/package.json', 'apps/dashboard/package.json', 'packages/sdk/package.json', 'contracts/package.json']
      .map((p) => JSON.parse(readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')) as { dependencies?: object; devDependencies?: object });
    const runtime = new Set(manifests.flatMap((m) => Object.keys(m.dependencies ?? {})));
    const devOnly = [...new Set(manifests.flatMap((m) => Object.keys(m.devDependencies ?? {})))].filter((n) => !runtime.has(n));
    expect(devOnly).toEqual(expect.arrayContaining(['eslint', 'typescript-eslint', 'typescript', 'vitest', 'vite', 'esbuild']));

    // pnpm 10 writes .modules.yaml as JSON; `included` records what the install selected.
    const modules = JSON.parse(docker('exec', APP, 'cat', '/app/node_modules/.modules.yaml')) as { included?: Record<string, boolean> };
    expect(modules.included).toEqual({ dependencies: true, devDependencies: false, optionalDependencies: true });

    // The API's direct links are exactly its declared runtime dependencies.
    const api = manifests[1]!;
    const declared = [...new Set(Object.keys(api.dependencies ?? {}).map((n) => n.split('/')[0]!))].sort();
    expect(docker('exec', APP, 'ls', '-1', '/app/apps/api/node_modules').split('\n').filter(Boolean).sort()).toEqual(declared);

    // .pnpm entries are `<name with / as +>@<version>[_peers]`.
    const entries = docker('exec', APP, 'ls', '-1', '/app/node_modules/.pnpm').split('\n').filter((e) => e && e !== 'node_modules' && !e.startsWith('lock'));
    expect(entries.length).toBeGreaterThan(0);
    const names = new Set(entries.map((e) => e.replace(/^(@?[^@]+)@.*$/, '$1').replace('+', '/')));
    for (const n of devOnly) expect(names.has(n), `dev-only package ${n} is in the image`).toBe(false);
    expect(entries.filter((e) => /^minimatch@10\./.test(e))).toEqual([]);
    expect(names.has('@typescript-eslint/typescript-estree')).toBe(false);

    const bins = docker('exec', APP, 'sh', '-c', 'ls -1 /app/node_modules/.bin /app/apps/api/node_modules/.bin 2>/dev/null || true');
    expect(bins).not.toMatch(/^(eslint|vitest|tsc|vite|esbuild)$/m);
  });

  it('ships the PostgreSQL 18.7 client for the operator CLI', () => {
    expect(docker('exec', APP, 'pg_dump', '--version')).toMatch(/\(PostgreSQL\) 18\.7\b/);
    expect(docker('exec', APP, 'pg_restore', '--version')).toMatch(/\(PostgreSQL\) 18\.7\b/);
  });

  it('refuses to start with a relative static root (config error, before any DB connection)', () => {
    const r = dockerRun('run', '--rm', '--network', 'none', '-e', 'TM_DASHBOARD_DIR=static/dashboard', '-e', 'TM_DATABASE_URL=postgres://x@127.0.0.1:1/x', '-e', `TM_PUBLIC_ORIGIN=${BASE}`, '-e', 'TM_COOKIE_SECURE=false', '-e', 'TM_LEDGER_SECRET=0123456789abcdef0123456789abcdef', '-e', 'TM_LEDGER_SECRET_FILE=', docker('inspect', '-f', '{{.Config.Image}}', APP).trim(), 'src/server.ts');
    expect(r.status).not.toBe(0);
    expect(r.output).toMatch(/TM_DASHBOARD_DIR/);
    expect(r.output).not.toMatch(/ECONNREFUSED|ENETUNREACH|connect/i);
  });
});

describe('health and readiness', () => {
  it('/healthz 200 and /readyz ready', async () => {
    expect((await get('/healthz')).status).toBe(200);
    const r = await get('/readyz');
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ status: 'ready' });
  });
});

describe('V-11asset: static roots and route order in the real image', () => {
  it('serves the dashboard index and SPA deep links (extensionless only)', async () => {
    expect(indexHtml).toMatch(/<!doctype html>/i);
    for (const p of ['/sites', '/sites/00000000-0000-4000-8000-000000000100/overview', '/a/b/c/d']) {
      const r = await get(p);
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type') ?? '').toMatch(/text\/html/);
      expect(await r.text()).toBe(indexHtml);
    }
    const missingAsset = await get('/assets/does-not-exist.js');
    expect(missingAsset.status).toBe(404);
  });

  it('answers unknown /api paths and case variants with JSON 404, never the SPA', async () => {
    for (const p of ['/api/v1/does-not-exist', '/api/nope', '/API/v1/sites', '/Api/v1/auth/state', '/aPi/x']) {
      const r = await get(p);
      expect(r.status, p).toBe(404);
      expect(r.headers.get('content-type') ?? '', p).toMatch(/application\/json/);
      expect(await r.json(), p).toMatchObject({ error: 'not_found' });
    }
  });

  it('serves the frozen SDK bytes under /s/v1/', async () => {
    const r = await get('/s/v1/tm.js');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type') ?? '').toMatch(/javascript/);
    expect(createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex')).toBe(SDK_SHA);
  });

  it('never exposes protected files (ledger, secret, backup, code, config), including case and encoding variants', async () => {
    const probes = [
      '/deletions.jsonl', '/DELETIONS.JSONL', '/Deletions.Jsonl', '/var/lib/trackmaru/ledger/deletions.jsonl',
      '/var/lib/trackmaru/backup/sentinel.txt', '/sentinel.txt', '/SENTINEL.TXT', '/backup/sentinel.txt',
      '/run/secrets/tm_ledger_secret', '/tm_ledger_secret', '/TM_LEDGER_SECRET', '/.env', '/.ENV', '/.git/config',
      '/package.json', '/PACKAGE.JSON', '/src/server.ts', '/apps/api/src/config.ts', '/migrations/0001_init.sql',
      '/infra/db/init.sql', '/deploy/db-init.sh', '/s/v1/../../package.json', '/s/v1/..%2f..%2fpackage.json',
      '/s/v1/%2e%2e/%2e%2e/package.json', '/%2e%2e/%2e%2e/etc/passwd', '/s/v1/package.json', '/s/v1/size.json',
      '/s/v1/.hidden', '/S/V1/TM.JS', '/static/../apps/api/package.json', '/assets/..%2f..%2f..%2fpackage.json',
    ];
    for (const p of probes) {
      const r = await get(p);
      const body = await r.text();
      expect(body, p).not.toContain(SENTINEL);
      expect(body, p).not.toContain('"name": "@trackmaru/api"');
      expect(body, p).not.toMatch(/ledger_seq|BEGIN|CREATE (TABLE|ROLE)/);
      if (r.status === 200) expect(body, `${p} returned 200 with non-index content`).toBe(indexHtml);
    }
  });
});

describe('first admin setup, tzdata and logs', () => {
  it('setup token → setup → site → overview reports the DB tzdata 2026f', async () => {
    const token = docker('exec', APP, 'node', 'src/cli.ts', 'setup-token').trim().split('\n').pop()!.trim();
    expect(token.length).toBeGreaterThan(20);
    const setup = await get('/api/v1/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE },
      body: JSON.stringify({ setup_token: token, login: 'smoke.owner', password: 'smoke password long enough' }),
    });
    expect(setup.status).toBe(201);
    const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0];
    const me = (await setup.json()) as { csrf_token: string };
    const site = await get('/api/v1/sites', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE, cookie, 'x-csrf-token': me.csrf_token },
      body: JSON.stringify({ name: 'Smoke', timezone: 'America/Vancouver', origins: ['http://smoke.localhost:5101'] }),
    });
    expect(site.status).toBe(201);
    const siteId = ((await site.json()) as { site: { site_id: string } }).site.site_id;
    const ov = await get(`/api/v1/sites/${siteId}/overview?from=2026-11-01&to=2026-11-14`, { headers: { cookie } });
    expect(ov.status).toBe(200);
    expect(((await ov.json()) as { meta: { tzdata: string } }).meta.tzdata).toBe('2026f');
  });

  it('app logs contain no IP address and no secret material', () => {
    const logs = docker('logs', APP) + docker('logs', APP, '--details');
    expect(logs).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
    expect(logs).not.toMatch(/::ffff:|\b[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){7}\b/i);
    expect(logs).not.toContain(SENTINEL);
    expect(logs).not.toMatch(/postgres(ql)?:\/\/\S+:\S+@/);
  });
});
