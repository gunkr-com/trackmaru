// Operator CLI: `node src/cli.ts migrate` (TM_MIGRATOR_DATABASE_URL) | `setup-token` (TM_DATABASE_URL) |
// M3: `backup <out>` | `restore <file>` (TM_MIGRATOR_DATABASE_URL; pg_dump / pg_restore from PATH) |
// `ledger verify` | `ledger restore <file>` | `ledger rebuild-from-db --confirm-db-is-newest`
// (TM_LEDGER_DIR + TM_LEDGER_SECRET_FILE / TM_LEDGER_SECRET; TM_DATABASE_URL for the DB check and singleton lock).
import { fileURLToPath } from 'node:url';
import { issueSetupToken } from './auth/setup-token.ts';
import { loadOpsEnv } from './config.ts';
import { migrateExclusive } from './db/migrate.ts';
import { createDb } from './db/pool.ts';
import { ledgerRebuild, ledgerRestore, ledgerVerify } from './ledger/ops.ts';
import { acquireSingleton, pgLockClient } from './ledger/singleton.ts';
import { runBackup, runRestore, spawnExec } from './ops/backup.ts';

type OpResult = { code: number; lines: string[] };
interface Io {
  print(s: string): void;
  migrate(url: string): Promise<string[]>;
  setupToken(url: string): Promise<string>;
  ops?(cmd: 'backup' | 'restore' | 'ledger', args: string[]): Promise<OpResult>;
}

const USAGE = [
  'usage: node src/cli.ts migrate | setup-token   (env TM_MIGRATOR_DATABASE_URL / TM_DATABASE_URL)',
  '       node src/cli.ts backup <absolute out file> | restore <absolute archive>   (env TM_MIGRATOR_DATABASE_URL)',
  '       node src/cli.ts ledger verify | ledger restore <file> | ledger rebuild-from-db --confirm-db-is-newest',
].join('\n');

function opsArgs(argv: string[]): { cmd: 'backup' | 'restore' | 'ledger'; args: string[] } | null {
  const [cmd, a, b, ...rest] = argv;
  if ((cmd === 'backup' || cmd === 'restore') && a && b === undefined) return { cmd, args: [a] };
  if (cmd !== 'ledger' || rest.length) return null;
  if (a === 'verify' && b === undefined) return { cmd, args: [a] };
  if (a === 'restore' && b) return { cmd, args: [a, b] };
  if (a === 'rebuild-from-db' && (b === undefined || b === '--confirm-db-is-newest')) return { cmd, args: b ? [a, b] : [a] };
  return null;
}

export async function runCli(argv: string[], env: Record<string, string | undefined>, io: Io): Promise<number> {
  const [cmd] = argv;
  if (cmd === 'migrate' && env.TM_MIGRATOR_DATABASE_URL) {
    const applied = await io.migrate(env.TM_MIGRATOR_DATABASE_URL);
    io.print(applied.length ? `applied: ${applied.join(', ')}` : 'up to date');
    return 0;
  }
  if (cmd === 'setup-token' && env.TM_DATABASE_URL) {
    io.print(await io.setupToken(env.TM_DATABASE_URL));
    return 0;
  }
  const op = opsArgs(argv);
  if (op && io.ops) {
    const r = await io.ops(op.cmd, op.args);
    for (const l of r.lines) io.print(l);
    return r.code;
  }
  io.print(USAGE);
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url));
  const code = await runCli(process.argv.slice(2), process.env, {
    print: (s) => process.stdout.write(`${s}\n`),
    migrate: async (url) => (await migrateExclusive(url, migrationsDir)).applied, // singleton: refused while the app or a restore runs
    setupToken: async (url) => {
      const db = createDb({ connectionString: url });
      try {
        return await issueSetupToken(db);
      } finally {
        await db.close();
      }
    },
    ops: (cmd, args) => runOps(cmd, args, process.env),
  }).catch((e: Error) => {
    process.stderr.write(`error: ${e.message.replace(/postgres(ql)?:\/\/\S+/g, '[url]')}\n`);
    return 1;
  });
  process.exit(code);
}

async function runOps(cmd: 'backup' | 'restore' | 'ledger', args: string[], env: NodeJS.ProcessEnv): Promise<OpResult> {
  const o = loadOpsEnv(env);
  if (cmd === 'backup' || cmd === 'restore') {
    const url = env.TM_MIGRATOR_DATABASE_URL;
    if (!url) return { code: 2, lines: ['TM_MIGRATOR_DATABASE_URL is required (schema owner)'] };
    const q = createDb({ connectionString: url, max: 1 });
    try {
      const deps = { url, exec: spawnExec, q, forbiddenDirs: o.protectedDirs, lock: () => acquireSingleton(pgLockClient(url), () => {}) };
      return cmd === 'backup' ? await runBackup(deps, args[0]!) : await runRestore(deps, args[0]!);
    } finally {
      await q.close();
    }
  }
  if (!o.ledgerDir) return { code: 2, lines: ['TM_LEDGER_DIR is required'] };
  const url = env.TM_DATABASE_URL;
  const db = url ? createDb({ connectionString: url, max: 1 }) : undefined;
  try {
    const ctx = { dir: o.ledgerDir, secret: o.secret(), db, lock: url ? () => acquireSingleton(pgLockClient(url), () => {}) : undefined, now: () => new Date() };
    if (args[0] === 'verify') return await ledgerVerify(ctx);
    if (args[0] === 'restore') return await ledgerRestore(ctx, args[1]!);
    return await ledgerRebuild(ctx, args[1] === '--confirm-db-is-newest');
  } finally {
    await db?.close();
  }
}
