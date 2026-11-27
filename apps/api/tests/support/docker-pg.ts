// Test-only argv adapter (parent GO, option (a)): runs pg_dump / pg_restore inside the project dev DB container
// `trackmaru-dev-db-1` with `docker exec`, because the host has no PostgreSQL client. No shell string is built; the
// connection secret travels as `-e NAME` (value from this process's child env, never in argv). Every call is checked
// to target an isolated DB of this test run (name prefix), so the dev DB and other DBs are never dumped or written.
// The product CLI itself uses the tools from PATH (spawnExec); the final image smoke re-runs it there.
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import type { Exec } from '../../src/ops/backup.ts';

export const DEV_CONTAINER = 'trackmaru-dev-db-1';

export function devContainerExec(dbPrefix: string): Exec & { argv: string[][]; containerId: string } {
  const info = execFileSync('docker', ['inspect', '--format', '{{.Id}}|{{.Name}}|{{json .NetworkSettings.Ports}}', DEV_CONTAINER], { encoding: 'utf8' }).trim();
  const [id, name, ports] = info.split('|') as [string, string, string];
  if (name !== `/${DEV_CONTAINER}` || !/"HostIp":"127\.0\.0\.1","HostPort":"55432"/.test(ports)) throw new Error(`unexpected dev DB container: ${name}`);
  const argv: string[][] = [];
  return {
    argv,
    containerId: id,
    run(tool, args, env, io) {
      if (!env.PGDATABASE?.startsWith(dbPrefix)) throw new Error('refusing a DB outside this test run');
      const a = ['exec', '-i', '-e', 'PGHOST=127.0.0.1', '-e', 'PGPORT=5432', '-e', 'PGUSER', '-e', 'PGPASSWORD', '-e', 'PGDATABASE', id, tool, ...args];
      argv.push(a);
      return new Promise((resolve, reject) => {
        const stdin = io.stdinFile ? openSync(io.stdinFile, 'r') : 'ignore';
        const child = spawn('docker', a, {
          env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', PGUSER: env.PGUSER!, PGPASSWORD: env.PGPASSWORD!, PGDATABASE: env.PGDATABASE! },
          stdio: [stdin, io.stdoutFd ?? 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout?.on('data', (b) => (stdout += b));
        child.stderr!.on('data', (b) => (stderr += b));
        let done = false;
        const finish = (fn: () => void) => {
          if (done) return;
          done = true;
          if (typeof stdin === 'number') closeSync(stdin);
          fn();
        };
        child.on('error', (e) => finish(() => reject(e)));
        child.on('close', (code) => finish(() => resolve({ code, stdout, stderr })));
      });
    },
  };
}
