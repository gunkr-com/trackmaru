// Pure helpers of the real-API harness (the full flow runs in tests/syn-a.spec.ts with TM_REAL_API=1).
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative } from 'node:path';
import { expect, test } from '@playwright/test';
import { apiEnv, prepareLedger, sessionCookie, siteLocalDate } from './realapi.ts';

test('siteLocalDate gives the calendar date in the site time zone', () => {
  // 2026-11-21T07:50Z is 2026-11-20 23:50 in Los Angeles (PST, −08:00)
  expect(siteLocalDate('America/Los_Angeles', Date.UTC(2026, 10, 21, 7, 50))).toBe('2026-11-20');
  expect(siteLocalDate('UTC', Date.UTC(2026, 10, 21, 7, 50))).toBe('2026-11-21');
});

test('sessionCookie keeps only name=value of tm_session from Set-Cookie headers', () => {
  expect(sessionCookie(['other=1; Path=/', 'tm_session=abc123; HttpOnly; SameSite=Strict; Path=/'])).toBe('tm_session=abc123');
  expect(() => sessionCookie(['other=1'])).toThrow(/tm_session/);
});

// M3 start requirement of the real API (apps/api config loadConfig + verifyPaths): an absolute existing
// TM_LEDGER_DIR and an absolute TM_LEDGER_SECRET_FILE (>= 32 bytes), neither inside the other. One fresh pair per
// run, removed by close(). Same boundary as the dashboard real-API setup (apps/dashboard/e2e-real prepareLedger).
test('prepareLedger gives a fresh empty ledger dir and a sibling 0600 secret file per run', () => {
  const a = prepareLedger();
  const b = prepareLedger();
  try {
    for (const l of [a, b]) {
      expect(isAbsolute(l.env.TM_LEDGER_DIR) && isAbsolute(l.env.TM_LEDGER_SECRET_FILE)).toBe(true);
      expect(lstatSync(l.env.TM_LEDGER_DIR).isDirectory()).toBe(true);
      expect(lstatSync(l.env.TM_LEDGER_DIR).mode & 0o777).toBe(0o700);
      expect(readdirSync(l.env.TM_LEDGER_DIR)).toEqual([]);
      const st = lstatSync(l.env.TM_LEDGER_SECRET_FILE);
      expect(st.isFile()).toBe(true);
      expect(st.mode & 0o777).toBe(0o600);
      expect(Buffer.byteLength(readFileSync(l.env.TM_LEDGER_SECRET_FILE, 'utf8'))).toBeGreaterThanOrEqual(32);
      const inside = (x: string, y: string) => !relative(y, x).startsWith('..');
      expect(inside(l.env.TM_LEDGER_SECRET_FILE, l.env.TM_LEDGER_DIR)).toBe(false);
      expect(inside(l.env.TM_LEDGER_DIR, l.env.TM_LEDGER_SECRET_FILE)).toBe(false);
      // siblings under one per-run root, so cleanup() removes both
      expect(dirname(dirname(l.env.TM_LEDGER_SECRET_FILE))).toBe(dirname(l.env.TM_LEDGER_DIR));
      expect(Object.keys(l.env).sort()).toEqual(['TM_LEDGER_DIR', 'TM_LEDGER_SECRET_FILE']); // no inline TM_LEDGER_SECRET
    }
    expect(a.env.TM_LEDGER_DIR).not.toBe(b.env.TM_LEDGER_DIR);
    expect(readFileSync(a.env.TM_LEDGER_SECRET_FILE, 'utf8')).not.toBe(readFileSync(b.env.TM_LEDGER_SECRET_FILE, 'utf8'));
  } finally {
    a.cleanup();
    b.cleanup();
  }
  for (const l of [a, b]) {
    expect(existsSync(dirname(l.env.TM_LEDGER_DIR))).toBe(false);
    expect(() => l.cleanup()).not.toThrow(); // second cleanup (error path after close) is harmless
  }
});

test('apiEnv passes the ledger pair and the API start check accepts it (loadConfig + verifyPaths)', async () => {
  const { loadConfig, verifyPaths } = await import('../../apps/api/src/config.ts');
  const l = prepareLedger();
  try {
    const env = apiEnv({ databaseUrl: 'postgres://app@127.0.0.1:1/x', migratorUrl: 'postgres://mig@127.0.0.1:1/x', origin: 'http://127.0.0.1:4000', port: 4001, ledger: l.env });
    expect(env.TM_LEDGER_DIR).toBe(l.env.TM_LEDGER_DIR);
    expect(env.TM_LEDGER_SECRET_FILE).toBe(l.env.TM_LEDGER_SECRET_FILE);
    expect('TM_LEDGER_SECRET' in env).toBe(false);
    const cfg = loadConfig(env);
    expect(() => verifyPaths(cfg)).not.toThrow();
    expect(cfg.ledger.dir).toBe(l.env.TM_LEDGER_DIR);
    expect(cfg.ledger.secretFile).toBe(l.env.TM_LEDGER_SECRET_FILE);
    // the pre-M3 env (no ledger) is what the server refused to start with
    const { TM_LEDGER_DIR: _d, TM_LEDGER_SECRET_FILE: _f, ...old } = env;
    expect(() => loadConfig(old)).toThrow(/TM_LEDGER_DIR is required/);
  } finally {
    l.cleanup();
  }
});
