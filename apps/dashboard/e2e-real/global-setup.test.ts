// Helpers of the real-API e2e global setup. The setup itself (temp DB, API process, bridge) is exercised by
// `pnpm test:real`; here only the readiness/port helpers are checked without PostgreSQL.
import http from 'node:http';
import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import { freePort, prepareLedger, staticMode, waitReady } from './global-setup.ts';

describe('freePort', () => {
  it('returns a loopback port that can be bound right away', async () => {
    const port = await freePort();
    expect(port).toBeGreaterThan(0);
    const s = net.createServer();
    await new Promise<void>((r) => s.listen(port, '127.0.0.1', () => r()));
    await new Promise<void>((r) => s.close(() => r()));
  });
});

describe('waitReady', () => {
  it('resolves once GET /readyz answers 200 (503 before that is retried)', async () => {
    let calls = 0;
    const srv = http.createServer((req, res) => {
      calls += 1;
      res.statusCode = req.url === '/readyz' && calls >= 3 ? 200 : 503;
      res.end();
    });
    const port = await new Promise<number>((r) => srv.listen(0, '127.0.0.1', () => r((srv.address() as net.AddressInfo).port)));
    await waitReady(`http://127.0.0.1:${port}`, () => false, () => '', { tries: 20, delayMs: 10 });
    await new Promise<void>((r) => srv.close(() => r()));
    expect(calls).toBeGreaterThanOrEqual(3);
  });

  it('fails fast with the log when the API process has exited', async () => {
    await expect(waitReady('http://127.0.0.1:1', () => true, () => 'startup failed: boom', { tries: 5, delayMs: 1 })).rejects.toThrow(/boom/);
  });

  it('gives up after the try budget with the log', async () => {
    await expect(waitReady('http://127.0.0.1:1', () => false, () => 'still starting', { tries: 3, delayMs: 1 })).rejects.toThrow(/not ready.*still starting/);
  });
});

// Backend M3 start requirement: TM_LEDGER_DIR (absolute, existing directory) and TM_LEDGER_SECRET_FILE (absolute,
// >= 32 bytes), neither inside the other (apps/api config verifyPaths). One fresh pair per run, removed at teardown.
describe('prepareLedger', () => {
  it('creates an empty ledger directory and a separate 0600 secret file of >= 32 bytes, fresh per run', () => {
    const a = prepareLedger();
    const b = prepareLedger();
    try {
      for (const l of [a, b]) {
        expect(isAbsolute(l.env.TM_LEDGER_DIR) && isAbsolute(l.env.TM_LEDGER_SECRET_FILE)).toBe(true);
        expect(lstatSync(l.env.TM_LEDGER_DIR).isDirectory()).toBe(true);
        expect(readdirSync(l.env.TM_LEDGER_DIR)).toEqual([]);
        const st = lstatSync(l.env.TM_LEDGER_SECRET_FILE);
        expect(st.isFile()).toBe(true);
        expect(st.mode & 0o777).toBe(0o600);
        expect(Buffer.byteLength(readFileSync(l.env.TM_LEDGER_SECRET_FILE, 'utf8'))).toBeGreaterThanOrEqual(32);
        const inside = (x: string, y: string) => !relative(y, x).startsWith('..');
        expect(inside(l.env.TM_LEDGER_SECRET_FILE, l.env.TM_LEDGER_DIR)).toBe(false);
        expect(inside(l.env.TM_LEDGER_DIR, l.env.TM_LEDGER_SECRET_FILE)).toBe(false);
      }
      expect(a.env.TM_LEDGER_DIR).not.toBe(b.env.TM_LEDGER_DIR);
      expect(readFileSync(a.env.TM_LEDGER_SECRET_FILE, 'utf8')).not.toBe(readFileSync(b.env.TM_LEDGER_SECRET_FILE, 'utf8'));
    } finally {
      a.cleanup();
      b.cleanup();
    }
    expect(() => lstatSync(a.env.TM_LEDGER_DIR)).toThrow();
    expect(() => lstatSync(b.env.TM_LEDGER_SECRET_FILE)).toThrow();
  });
});

// Who serves the built dashboard: the test bridge (default) or the API itself (backend M3 static serving with its
// cache and CSP headers, TM_DASHBOARD_DIR) when TM_E2E_STATIC=api.
describe('staticMode', () => {
  it('bridge by default, api on request, anything else is an error', () => {
    expect(staticMode(undefined)).toBe('bridge');
    expect(staticMode('')).toBe('bridge');
    expect(staticMode('api')).toBe('api');
    expect(() => staticMode('nginx')).toThrow(/TM_E2E_STATIC/);
  });
});
