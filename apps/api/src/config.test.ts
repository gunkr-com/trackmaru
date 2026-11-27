// Environment → AppConfig. Insecure cookies only for a loopback http origin; TRUST_PROXY parsed strictly.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig, verifyPaths } from './config.ts';

const SECRET = 'k'.repeat(32);
const base = { TM_DATABASE_URL: 'postgres://app@db/x', TM_PUBLIC_ORIGIN: 'https://analytics.example', TM_LEDGER_DIR: '/var/lib/trackmaru/ledger', TM_LEDGER_SECRET: SECRET };
const TMP = mkdtempSync(join(tmpdir(), 'tm-t1vn-config-'));
afterAll(() => {
  if (TMP.startsWith(join(tmpdir(), 'tm-t1vn-config-'))) rmSync(TMP, { recursive: true });
});

describe('loadConfig', () => {
  it('requires the database URL and the public origin', () => {
    expect(() => loadConfig({})).toThrow(/TM_DATABASE_URL/);
    expect(() => loadConfig({ TM_DATABASE_URL: 'postgres://x' })).toThrow(/TM_PUBLIC_ORIGIN/);
  });
  it('defaults: secure cookies, no trusted proxy, loopback bind, documented limits', () => {
    const c = loadConfig(base);
    expect(c.app).toMatchObject({ publicOrigin: 'https://analytics.example', cookieSecure: true, trustProxy: [] });
    expect(c.app.limits).toEqual({
      collectPerKeyPerMin: 3000, collectPerPeerPerMin: 600, authPerPeerPerMin: 20, authPerLoginPerMin: 10,
      quotaSiteDaily: 1_000_000, suspiciousPeerEventsPerMin: 300, // M2-06 provisional defaults (stage M2 only)
    });
    expect(c).toMatchObject({ host: '127.0.0.1', port: 8787, metricsPort: 9464, migratorUrl: null, databaseUrl: 'postgres://app@db/x' });
  });
  it('allows TM_COOKIE_SECURE=false only for an http loopback origin', () => {
    expect(loadConfig({ ...base, TM_PUBLIC_ORIGIN: 'http://localhost:8787', TM_COOKIE_SECURE: 'false' }).app.cookieSecure).toBe(false);
    expect(() => loadConfig({ ...base, TM_COOKIE_SECURE: 'false' })).toThrow(/TM_COOKIE_SECURE/);
  });
  it('API-m03: TM_PUBLIC_ORIGIN follows the contract Origin (bracketed IPv6, port ≤ 65535, lowercase, no path)', () => {
    for (const o of ['http://[::1]:8787', 'https://[2001:db8::1]', 'https://analytics.example:65535']) {
      expect(loadConfig({ ...base, TM_PUBLIC_ORIGIN: o }).app.publicOrigin, o).toBe(o);
    }
    for (const o of ['https://analytics.example:65536', 'https://analytics.example:99999', 'http://::1:8787', 'http://[::1]/x', 'https://Analytics.example', 'https://analytics.example/']) {
      expect(() => loadConfig({ ...base, TM_PUBLIC_ORIGIN: o }), o).toThrow(/TM_PUBLIC_ORIGIN/);
    }
  });
  it('API-m03: the IPv6 loopback http origin may use insecure cookies like localhost / 127.0.0.1', () => {
    expect(loadConfig({ ...base, TM_PUBLIC_ORIGIN: 'http://[::1]:8787', TM_COOKIE_SECURE: 'false' }).app.cookieSecure).toBe(false);
    expect(() => loadConfig({ ...base, TM_PUBLIC_ORIGIN: 'http://[2001:db8::1]:8787', TM_COOKIE_SECURE: 'false' })).toThrow(/TM_COOKIE_SECURE/);
  });
  it('M2-06: TM_QUOTA_SITE_DAILY and TM_SUSPICIOUS_PEER_EVENTS_PER_MIN are positive integers', () => {
    const c = loadConfig({ ...base, TM_QUOTA_SITE_DAILY: '5000', TM_SUSPICIOUS_PEER_EVENTS_PER_MIN: '42' });
    expect([c.app.limits.quotaSiteDaily, c.app.limits.suspiciousPeerEventsPerMin]).toEqual([5000, 42]);
    expect(() => loadConfig({ ...base, TM_QUOTA_SITE_DAILY: '0' })).toThrow(/TM_QUOTA_SITE_DAILY/);
    expect(() => loadConfig({ ...base, TM_SUSPICIOUS_PEER_EVENTS_PER_MIN: 'x' })).toThrow(/TM_SUSPICIOUS_PEER_EVENTS_PER_MIN/);
  });
  it('parses TRUST_PROXY, ports and limits; rejects bad values', () => {
    const c = loadConfig({ ...base, TM_TRUST_PROXY: '127.0.0.1/32, ::1/128', PORT: '0', TM_METRICS_PORT: '0', TM_LIMIT_COLLECT_KEY: '10' });
    expect(c.app.trustProxy).toEqual(['127.0.0.1/32', '::1/128']);
    expect([c.port, c.metricsPort, c.app.limits.collectPerKeyPerMin]).toEqual([0, 0, 10]);
    expect(() => loadConfig({ ...base, TM_TRUST_PROXY: 'nope' })).toThrow(/TRUST_PROXY/);
    expect(() => loadConfig({ ...base, PORT: 'x' })).toThrow(/PORT/);
    expect(() => loadConfig({ ...base, TM_PUBLIC_ORIGIN: 'https://a.example/path' })).toThrow(/TM_PUBLIC_ORIGIN/);
  });
});

describe('M3 ledger / static / backup configuration (ADR-012, ADR-013, architect M3 boundary)', () => {
  it('the ledger is mandatory: TM_LEDGER_DIR absolute, exactly one of TM_LEDGER_SECRET_FILE / TM_LEDGER_SECRET', () => {
    const { TM_LEDGER_DIR: _d, ...noDir } = base;
    expect(() => loadConfig(noDir)).toThrow(/TM_LEDGER_DIR/);
    expect(() => loadConfig({ ...base, TM_LEDGER_DIR: 'ledger' })).toThrow(/TM_LEDGER_DIR/);
    const { TM_LEDGER_SECRET: _s, ...noSecret } = base;
    expect(() => loadConfig(noSecret)).toThrow(/TM_LEDGER_SECRET/);
    expect(() => loadConfig({ ...base, TM_LEDGER_SECRET_FILE: '/run/secrets/x' })).toThrow(/both/);
    expect(() => loadConfig({ ...base, TM_LEDGER_SECRET: 'short' })).toThrow(/32 bytes/);
    expect(loadConfig(base).ledger).toEqual({ dir: '/var/lib/trackmaru/ledger', secret: SECRET, secretFile: null });
  });
  it('TM_LEDGER_SECRET_FILE is read once (one trailing newline stripped); the value never appears in error text', () => {
    const f = join(TMP, 'secret');
    writeFileSync(f, `${SECRET}\n`);
    const { TM_LEDGER_SECRET: _s, ...noSecret } = base;
    expect(loadConfig({ ...noSecret, TM_LEDGER_SECRET_FILE: f }).ledger).toEqual({ dir: base.TM_LEDGER_DIR, secret: SECRET, secretFile: f });
    writeFileSync(f, 'tooshort-secret-value');
    let msg = '';
    try {
      loadConfig({ ...noSecret, TM_LEDGER_SECRET_FILE: f });
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/32 bytes/);
    expect(msg).not.toContain('tooshort');
    expect(() => loadConfig({ ...noSecret, TM_LEDGER_SECRET_FILE: 'relative/secret' })).toThrow(/absolute/);
  });
  it('static roots and the backup dir are optional absolute paths', () => {
    expect(loadConfig(base)).toMatchObject({ static: { dashboard: null, sdk: null }, backupDir: null });
    const c = loadConfig({ ...base, TM_DASHBOARD_DIR: '/app/static/dashboard', TM_SDK_DIR: '/app/static/sdk', TM_BACKUP_DIR: '/var/lib/trackmaru/backup' });
    expect(c).toMatchObject({ static: { dashboard: '/app/static/dashboard', sdk: '/app/static/sdk' }, backupDir: '/var/lib/trackmaru/backup' });
    for (const k of ['TM_DASHBOARD_DIR', 'TM_SDK_DIR', 'TM_BACKUP_DIR']) expect(() => loadConfig({ ...base, [k]: 'static' }), k).toThrow(new RegExp(k));
  });
  it('verifyPaths: existing dirs, realpath-disjoint both ways (static roots, ledger dir, secret file, backup dir)', () => {
    const mk = (n: string) => (mkdirSync(join(TMP, n), { recursive: true }), join(TMP, n));
    const dash = mk('d1/dashboard'), sdk = mk('d1/sdk'), led = mk('d1/ledger'), bak = mk('d1/backup');
    writeFileSync(join(dash, 'index.html'), '<!doctype html>');
    const sec = join(TMP, 'd1/secret');
    writeFileSync(sec, SECRET);
    const env = { ...base, TM_LEDGER_DIR: led, TM_LEDGER_SECRET: undefined, TM_LEDGER_SECRET_FILE: sec, TM_DASHBOARD_DIR: dash, TM_SDK_DIR: sdk, TM_BACKUP_DIR: bak };
    expect(() => verifyPaths(loadConfig(env))).not.toThrow();
    expect(() => verifyPaths(loadConfig({ ...env, TM_LEDGER_DIR: mk('d1/dashboard/ledger') }))).toThrow(/inside/);
    expect(() => verifyPaths(loadConfig({ ...env, TM_BACKUP_DIR: join(TMP, 'd1') }))).toThrow(/inside/); // parent of all
    const secInSdk = join(sdk, 'secret');
    writeFileSync(secInSdk, SECRET);
    expect(() => verifyPaths(loadConfig({ ...env, TM_LEDGER_SECRET_FILE: secInSdk }))).toThrow(/inside/);
    rmSync(secInSdk);
    symlinkSync(dash, join(TMP, 'd1/dash-link'));
    expect(() => verifyPaths(loadConfig({ ...env, TM_LEDGER_DIR: join(TMP, 'd1/dash-link') }))).toThrow(/inside/); // realpath
    expect(() => verifyPaths(loadConfig({ ...env, TM_LEDGER_DIR: join(TMP, 'd1/missing') }))).toThrow(/TM_LEDGER_DIR/);
    expect(() => verifyPaths(loadConfig({ ...env, TM_SDK_DIR: join(TMP, 'd1/missing') }))).toThrow(/TM_SDK_DIR/);
  });
  it('verifyPaths: a symlink or a dotfile inside a static root fails the start (ADR-013, S-STATIC-05)', () => {
    const mk = (n: string) => (mkdirSync(join(TMP, n), { recursive: true }), join(TMP, n));
    const dash = mk('d2/dashboard'), led = mk('d2/ledger');
    mkdirSync(join(dash, 'assets'));
    const env = { ...base, TM_LEDGER_DIR: led, TM_DASHBOARD_DIR: dash };
    writeFileSync(join(dash, 'assets/.env'), 'x');
    expect(() => verifyPaths(loadConfig(env))).toThrow(/dotfile/);
    rmSync(join(dash, 'assets/.env'));
    symlinkSync('/etc/hosts', join(dash, 'assets/hosts'));
    expect(() => verifyPaths(loadConfig(env))).toThrow(/symlink/);
  });
});
