// M3-07 local measurement record (backend-test-plan §4.8). Numbers are recorded, never promised. Run ONCE, only in a
// quiet window approved by the parent, and redirect the full stdout to an evidence file:
//   node tests/bench/m3-07-ingest.ts --events 10000 --batch 20 --concurrency 8 --dup 0.1 > <evidence>/run.txt 2>&1
// What it does, all on its own resources: a fresh run-prefixed DB on the dev PostgreSQL (tm_tpl_bench_<pid>_<rand>),
// a temp ledger dir, the real production server in-process (startServer, stage DEFAULT_STAGE, rate limits and the
// daily quota raised so they do not cap the run), one site, then `events / batch` collect requests with `concurrency`
// in flight, then re-sends `dup` × batches unchanged (duplicates), then reads exact row counts and sizes, then drops
// its DB prefix and temp dir. Throughput separates request attempts, event attempts, 202 / 429 / other statuses,
// response `accepted`, and rows actually inserted (DB count delta). Latency p50/p95/p99 is per collect request
// (client-side wall time over loopback HTTP), for the stated batch size and concurrency. DB size = exact before/after
// pg_relation_size (events heap), pg_indexes_size (events), pg_total_relation_size (events incl. TOAST + indexes) and
// pg_database_size (whole DB), plus per-10k-inserted extrapolation of the deltas.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../src/config.ts';
import { startServer } from '../../src/server.ts';
import { DEFAULT_STAGE } from '../../src/types.ts';
import { APP_CRED, MIGRATOR_CRED, adminQuery, cleanupPrefix, cloneDatabase, newRunPrefix, prepareTemplates, urlFor } from '../support/pg-templates.ts';
import { publicKey } from '../support/fixtures.ts';
import { buildBatches, checkPostcondition, preflight } from './payload.ts';
import { summarize } from './stats.ts';

const arg = (k: string, d: number) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const EVENTS = arg('events', 10_000);
const BATCH = arg('batch', 20);
const CONC = arg('concurrency', 8);
const DUP = arg('dup', 0.1);
const ORIGIN = 'https://bench-site.example';

function post(port: number, body: string) {
  return new Promise<{ status: number; ms: number; text: string }>((resolve, reject) => {
    const t0 = performance.now();
    const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/v1/collect', headers: {
      'content-type': 'text/plain;charset=UTF-8', origin: ORIGIN, 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
      'content-length': String(Buffer.byteLength(body)),
    } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode!, ms: performance.now() - t0, text }));
    });
    r.on('error', reject);
    r.end(body);
  });
}

async function sizes(db: string) {
  const [r] = (await adminQuery(db, `select (select count(*) from trackmaru.events)::bigint as rows,
      pg_relation_size('trackmaru.events') as heap, pg_indexes_size('trackmaru.events') as indexes,
      pg_total_relation_size('trackmaru.events') as total, pg_database_size(current_database()) as db`)).rows;
  const x = r as Record<string, unknown>;
  return { rows: Number(x.rows), heap: Number(x.heap), indexes: Number(x.indexes), total: Number(x.total), db: Number(x.db) };
}

async function main() {
  const prefix = newRunPrefix('bench');
  const db = `${prefix}_run`;
  const ledgerDir = mkdtempSync(join(os.tmpdir(), 'tm-t1vn-bench-ledger-'));
  const logs: string[] = [];
  let server: Awaited<ReturnType<typeof startServer>> | null = null;
  try {
    await prepareTemplates(prefix);
    await cloneDatabase(`${prefix}_mig`, db);
    const siteId = randomUUID();
    const key = publicKey();
    await adminQuery(db, `insert into trackmaru.sites(site_id, name, timezone) values ($1, 'bench', 'UTC')`, [siteId]);
    await adminQuery(db, `insert into trackmaru.site_keys(key_id, site_id, public_key) values ($1, $2, $3)`, [randomUUID(), siteId, key]);
    await adminQuery(db, `insert into trackmaru.site_origins(site_id, origin) values ($1, $2)`, [siteId, ORIGIN]);
    const max = '65535000';
    server = await startServer(loadConfig({
      TM_DATABASE_URL: urlFor(db, APP_CRED), TM_MIGRATOR_DATABASE_URL: urlFor(db, MIGRATOR_CRED), TM_PUBLIC_ORIGIN: 'http://localhost:8787', TM_COOKIE_SECURE: 'false',
      PORT: '0', TM_METRICS_PORT: 'off', TM_LEDGER_DIR: ledgerDir, TM_LEDGER_SECRET: `bench-${randomUUID()}-${randomUUID()}`,
      TM_LIMIT_COLLECT_KEY: max, TM_LIMIT_COLLECT_PEER: max, TM_QUOTA_SITE_DAILY: max, TM_SUSPICIOUS_PEER_EVENTS_PER_MIN: max,
    }), { log: (l) => logs.push(l) });
    const before = await sizes(db);

    // Payload from the tested generator (payload.ts); every body is checked against the frozen contract before any
    // request is timed. An invalid workload stops here, before measurement, with exit code 1.
    const { bodies: batches, sizes: sizesOf } = buildBatches({ events: EVENTS, batch: BATCH, key });
    const pre = preflight(batches);
    if (!pre.ok) {
      process.stdout.write(`${JSON.stringify({ what: 'M3-07 preflight FAILED, nothing measured', problems: pre.problems.slice(0, 20) }, null, 2)}\n`);
      process.exitCode = 1;
      return;
    }
    const run = async (bodies: string[]) => {
      const out: { status: number; ms: number; accepted: number; rejected: number }[] = [];
      let next = 0;
      const t0 = performance.now();
      await Promise.all(Array.from({ length: CONC }, async () => {
        while (next < bodies.length) {
          const r = await post(server!.port, bodies[next++]!);
          let accepted = 0, rejected = 0;
          try {
            const j = JSON.parse(r.text);
            accepted = j.accepted ?? 0;
            rejected = (j.rejected ?? []).length;
          } catch { /* non-JSON */ }
          out.push({ status: r.status, ms: r.ms, accepted, rejected });
        }
      }));
      return { out, wallMs: performance.now() - t0 };
    };
    const main = await run(batches);
    const mid = await sizes(db);
    const dupCount = Math.ceil(batches.length * DUP);
    const dups = await run(batches.slice(0, dupCount));
    const after = await sizes(db);
    const [pg] = (await adminQuery(db, 'select version() as v, current_setting(\'server_version\') as sv')).rows;

    const phase = (p: typeof main, rowsDelta: number, eventAttempts: number) => {
      const st: Record<string, number> = {};
      for (const o of p.out) st[o.status] = (st[o.status] ?? 0) + 1;
      return {
        requests: p.out.length, event_attempts: eventAttempts,
        status: st, accepted_sum: p.out.reduce((a, o) => a + o.accepted, 0), rejected_sum: p.out.reduce((a, o) => a + o.rejected, 0),
        rows_inserted: rowsDelta, wall_ms: Math.round(p.wallMs),
        requests_per_s: Math.round((p.out.length / p.wallMs) * 1000 * 10) / 10,
        inserted_events_per_s: Math.round((rowsDelta / p.wallMs) * 1000 * 10) / 10,
        latency_ms_per_request: summarize(p.out.map((o) => o.ms)),
      };
    };
    const per10k = (k: 'heap' | 'indexes' | 'total' | 'db') => (mid.rows - before.rows > 0 ? Math.round(((mid[k] - before[k]) * 10_000) / (mid.rows - before.rows)) : null);
    const mainPhase = phase(main, mid.rows - before.rows, EVENTS);
    const postCheck = checkPostcondition(EVENTS, mainPhase);
    const report = {
      what: 'M3-07 local ingest measurement record (not a promise)',
      workload_valid: postCheck.valid,
      workload_failures: postCheck.failures,
      preflight: pre,
      at: new Date().toISOString(),
      env: { node: process.version, os: `${os.type()} ${os.release()} ${os.arch()}`, cpu: os.cpus()[0]?.model, cpus: os.cpus().length, mem_gb: Math.round(os.totalmem() / 2 ** 30), pg: pg!.sv, stage: DEFAULT_STAGE, transport: 'loopback HTTP/1.1, keep-alive off, in-process server' },
      params: { events: EVENTS, batch_size: BATCH, concurrency: CONC, duplicate_batch_fraction: DUP, event_type: 'pageview', limits: 'collect key/peer limits, daily quota and suspicious threshold raised to 65,535,000' },
      main: mainPhase,
      duplicates: phase(dups, after.rows - mid.rows, sizesOf.slice(0, dupCount).reduce((a, b) => a + b, 0)),
      db_bytes: { before, after_main: mid, after_duplicates: after, per_10k_inserted_after_main: { heap: per10k('heap'), indexes: per10k('indexes'), total: per10k('total'), db: per10k('db') } },
      server_log_events: [...new Set(logs.map((l) => { try { return JSON.parse(l).event; } catch { return 'non-json'; } }))],
    };
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    // The raw report is always written; an invalid timed workload is marked and exits 2.
    if (!postCheck.valid) process.exitCode = 2;
  } finally {
    if (server) await server.close();
    await cleanupPrefix(prefix);
    if (ledgerDir.startsWith(join(os.tmpdir(), 'tm-t1vn-bench-ledger-'))) rmSync(ledgerDir, { recursive: true });
  }
}

await main();
