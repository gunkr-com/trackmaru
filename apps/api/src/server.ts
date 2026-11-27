// Process entry: `node src/server.ts` (Node type stripping). Start order: path checks → ledger singleton lock (held →
// start fails, ADR-012; also excludes a running restore) → migrations (if TM_MIGRATOR_DATABASE_URL) → DB + tzdata once
// (ADR-006) → listen (every /api 503 meanwhile) → ledger start check + replay → one retention pass (P03) → ready; retention then
// runs hourly. /metrics on a separate loopback port.
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { loadConfig, verifyPaths, type ServerConfig } from './config.ts';
import { runMigrations } from './db/migrate.ts';
import { createDb, type Db } from './db/pool.ts';
import { createLogger, systemClock } from './lib/log.ts';
import { createMetrics, startMetricsServer } from './metrics.ts';
import { createLedger, type LedgerHooks, type LedgerService } from './ledger/service.ts';
import { SingletonHeld, acquireSingleton, pgLockClient, type LockClient } from './ledger/singleton.ts';
import { runRetention } from './retention/job.ts';

const RETENTION_EVERY_MS = 3_600_000;
import { DEFAULT_STAGE } from './types.ts';

export interface Running {
  port: number;
  metricsPort: number | null;
  close(): Promise<void>;
}

export async function startServer(
  cfg: ServerConfig,
  // lockClient / ledgerHooks: test injection only (never from env).
  opts: { makeDb?: (url: string) => Db; log?: (line: string) => void; lockClient?: () => LockClient; ledgerHooks?: LedgerHooks } = {},
): Promise<Running> {
  const logger = createLogger(opts.log);
  verifyPaths(cfg);
  // The singleton comes first (parent review): a restore or another instance holding it means this process must not
  // migrate or touch the DB at all. A lock lost before the ledger exists fails the start; after that → fail-closed.
  const box: { ledger?: LedgerService } = {};
  let lockLost = false;
  let lock: Awaited<ReturnType<typeof acquireSingleton>>;
  try {
    lock = await acquireSingleton(opts.lockClient ?? pgLockClient(cfg.databaseUrl), () => {
      lockLost = true;
      box.ledger?.failClosed('singleton_lost');
    });
  } catch (e) {
    if (e instanceof SingletonHeld) logger.error('ledger_singleton_held', { code: e.name });
    throw e;
  }
  // From here on every resource is tracked; any start failure closes what exists (timer, servers, DB) and the lock.
  let db: Db | undefined;
  let server: http.Server | undefined;
  let metricsServer: http.Server | null = null;
  let timer: NodeJS.Timeout | undefined;
  const closeServer = (s: http.Server | null | undefined) => (s?.listening ? new Promise<void>((r) => s.close(() => r())) : Promise.resolve());
  const cleanup = async () => {
    if (timer) clearInterval(timer);
    await closeServer(server).catch(() => {});
    await closeServer(metricsServer).catch(() => {});
    await db?.close().catch(() => {});
    await lock.release().catch(() => {});
  };
  let port = 0;
  try {
    if (cfg.migratorUrl) {
      const { applied } = await runMigrations({ connectionString: cfg.migratorUrl, dir: cfg.app.migrationsDir });
      logger.info('migrations_applied', { count: applied.length });
    }
    db = (opts.makeDb ?? ((url) => createDb({ connectionString: url })))(cfg.databaseUrl);
    if (lockLost) throw new Error('ledger singleton lost during start');
    const theDb = db;
    const tzdata = await theDb.tzdataVersion();
    const metrics = createMetrics();
    const retention = async () => {
      const r = await runRetention(theDb, systemClock.now());
      logger.info('retention_run', { count: r.events });
    };
    const ledger = createLedger({ db: theDb, dir: cfg.ledger.dir, secret: cfg.ledger.secret, clock: systemClock, logger, hooks: opts.ledgerHooks, beforeReady: retention });
    box.ledger = ledger;
    if (lockLost) ledger.failClosed('singleton_lost'); // lost between the DB step and here: never forgotten
    const app = createApp({ db: theDb, clock: systemClock, config: cfg.app, logger, ledger, deletions: ledger, static: cfg.static, tzdata, metrics, stage: DEFAULT_STAGE });
    server = await new Promise<http.Server>((resolve, reject) => {
      const s = serve({ fetch: app.fetch, port: cfg.port, hostname: cfg.host }, () => {
        s.off('error', reject);
        resolve(s as http.Server);
      }) as http.Server;
      s.once('error', reject); // EADDRINUSE etc.: reject instead of hanging
    });
    port = (server.address() as AddressInfo).port;
    logger.info('server_listening', { port });
    await ledger.start();
    timer = setInterval(() => {
      if (ledger.ready()) retention().catch((e: Error) => logger.error('retention_failed', { code: e.name }));
    }, RETENTION_EVERY_MS);
    timer.unref();
    if (cfg.metricsPort !== null) {
      metricsServer = await startMetricsServer(metrics, cfg.metricsPort);
      logger.info('metrics_listening', { port: (metricsServer.address() as AddressInfo).port });
    }
  } catch (e) {
    await cleanup();
    throw e;
  }
  return {
    port,
    metricsPort: metricsServer ? (metricsServer.address() as AddressInfo).port : null,
    async close() {
      await cleanup();
      logger.info('server_stopped');
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const fatal = createLogger();
  try {
    const running = await startServer(loadConfig(process.env));
    const stop = () => void running.close().then(() => process.exit(0), () => process.exit(1));
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  } catch (e) {
    fatal.error('startup_failed', { code: (e as Error).name });
    process.stderr.write(`startup failed: ${(e as Error).message.replace(/postgres(ql)?:\/\/\S+/g, '[url]')}\n`);
    process.exit(1);
  }
}
