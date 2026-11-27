// Operator CLI: `node src/cli.ts migrate | setup-token` (ADR-005, ADR-007).
import { describe, expect, it } from 'vitest';
import { runCli } from './cli.ts';

describe('runCli', () => {
  const env = { TM_DATABASE_URL: 'postgres://app@db/x', TM_MIGRATOR_DATABASE_URL: 'postgres://mig@db/x' };
  it('migrate runs the migrator with the migrator URL and prints applied versions', async () => {
    const out: string[] = [];
    let url = '';
    const code = await runCli(['migrate'], env, { print: (s) => out.push(s), migrate: async (u) => ((url = u), ['0001_init']), setupToken: async () => 'x' });
    expect(code).toBe(0);
    expect(url).toBe('postgres://mig@db/x');
    expect(out.join()).toContain('0001_init');
  });
  it('setup-token prints the one-time token only', async () => {
    const out: string[] = [];
    const code = await runCli(['setup-token'], env, { print: (s) => out.push(s), migrate: async () => [], setupToken: async () => 'TOKEN123' });
    expect(code).toBe(0);
    expect(out).toEqual(['TOKEN123']);
  });
  it('unknown command or missing URL → exit 2 with usage', async () => {
    const out: string[] = [];
    expect(await runCli(['nope'], env, { print: (s) => out.push(s), migrate: async () => [], setupToken: async () => '' })).toBe(2);
    expect(await runCli(['migrate'], {}, { print: (s) => out.push(s), migrate: async () => [], setupToken: async () => '' })).toBe(2);
    expect(out.join()).toMatch(/usage/i);
  });
  it('M3: backup / restore / ledger route to the ops runner with their arguments; its lines are printed, its code returned', async () => {
    const out: string[] = [];
    const seen: string[] = [];
    const io = { print: (s: string) => out.push(s), migrate: async () => [], setupToken: async () => '',
      ops: async (cmd: string, args: string[]) => (seen.push(`${cmd} ${args.join(' ')}`.trim()), { code: cmd === 'restore' ? 1 : 0, lines: [`did ${cmd}`] }) };
    expect(await runCli(['ledger', 'verify'], env, io)).toBe(0);
    expect(await runCli(['ledger', 'restore', '/b/ledger.jsonl'], env, io)).toBe(0);
    expect(await runCli(['ledger', 'rebuild-from-db', '--confirm-db-is-newest'], env, io)).toBe(0);
    expect(await runCli(['backup', '/var/lib/trackmaru/backup/a.dump'], env, io)).toBe(0);
    expect(await runCli(['restore', '/var/lib/trackmaru/backup/a.dump'], env, io)).toBe(1);
    expect(seen).toEqual(['ledger verify', 'ledger restore /b/ledger.jsonl', 'ledger rebuild-from-db --confirm-db-is-newest', 'backup /var/lib/trackmaru/backup/a.dump', 'restore /var/lib/trackmaru/backup/a.dump']);
    expect(out).toContain('did backup');
  });
  it('M3: malformed ops commands → exit 2 with usage, the runner is not called', async () => {
    const out: string[] = [];
    let called = 0;
    const io = { print: (s: string) => out.push(s), migrate: async () => [], setupToken: async () => '', ops: async () => (called++, { code: 0, lines: [] }) };
    for (const argv of [['ledger'], ['ledger', 'nope'], ['ledger', 'restore'], ['backup'], ['restore'], ['ledger', 'rebuild-from-db', '--yes']]) {
      expect(await runCli(argv, env, io), argv.join(' ')).toBe(2);
    }
    expect(called).toBe(0);
    expect(out.join('\n')).toMatch(/ledger verify/);
  });
});
