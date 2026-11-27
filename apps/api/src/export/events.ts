// kind=events (export.md): JSONL, line 1 ExportHeader, then one ExportEventRow per stored event of the site whose
// occurred_at is inside the site-local days [from, to] (bounds by PostgreSQL, same as the query API). Bot and
// internal rows are included (is_bot / is_internal are stored columns). One read-only REPEATABLE READ transaction
// gives a single snapshot (hard deletes committed before it are absent, ADR-012); rows are pulled in keyset batches
// so a slow reader applies backpressure instead of buffering the whole site.
import { CONTRACT_VERSION, METRICS_VERSION } from '@trackmaru/contracts/constants';
import type { ExportEventRow, ExportHeader } from '@trackmaru/contracts/export';
import type { Db, Queryable } from '../db/pool.ts';
import { bounds } from '../query/loaders.ts';
import type { SiteContext } from '../types.ts';
import type { ExportRequest } from './params.ts';
import { SNAPSHOT_SQL, snapshotSite } from './snapshot.ts';

// ExportEventRow property order (export.schema.json); site_id is implied by the header and never repeated.
const COLUMNS = [
  'event_id', 'type', 'occurred_at', 'received_at', 'anon_id', 'id_persistence', 'session_id', 'page_id', 'seq', 'path', 'query',
  'referrer_host', 'nav', 'vw', 'browser', 'browser_major', 'os', 'device_type', 'is_bot', 'bot_reason', 'is_internal', 'flags',
  'sdk_version', 'contract_version', 'props',
] as const;
const BATCH = 1000;

type StoredRow = Record<(typeof COLUMNS)[number], unknown>;

export function eventLine(r: StoredRow): string {
  const o: Record<string, unknown> = {};
  for (const k of COLUMNS) {
    const v = r[k];
    o[k] = v instanceof Date ? v.toISOString() : k === 'query' && v === null ? {} : v; // stored query is null off pageviews
  }
  // E3a (ADR-017 addendum): ingest moves pageview q/ref/nav/vw into columns and stores props {}; ExportEventRow binds
  // pageview to PageviewProps, so props is rebuilt from those same stored columns (lossless, no new data).
  if (r.type === 'pageview') o.props = { q: o.query, ref: r.referrer_host, nav: r.nav, vw: r.vw };
  return `${JSON.stringify(o as unknown as ExportEventRow)}\n`;
}

export function exportHeader(
  format: ExportHeader['format'], site: Pick<SiteContext, 'siteId' | 'tz'>, now: Date, from: string | null, to: string | null,
): ExportHeader {
  return {
    format, format_version: 1, contract: CONTRACT_VERSION, metrics_version: METRICS_VERSION,
    site_id: site.siteId, tz: site.tz, exported_at: now.toISOString(), from, to,
  };
}

export function exportFilename(r: ExportRequest): string {
  if (r.kind === 'config') return 'trackmaru-config.json';
  if (r.kind === 'events') return `trackmaru-events-${r.from}-${r.to}.jsonl`;
  return `trackmaru-query_csv-${r.endpoint}-${r.from}-${r.to}.csv`;
}

const SELECT = `select ${COLUMNS.join(', ')}, occurred_at::text as k_at, event_id::text as k_id from events`;

async function batch(q: Queryable, siteId: string, start: number, end: number, after: { at: string; id: string } | null) {
  const params: unknown[] = [siteId, new Date(start), new Date(end), BATCH];
  const keyset = after ? `and (occurred_at, event_id) > ($5::timestamptz, $6::uuid)` : '';
  if (after) params.push(after.at, after.id);
  return q.query<StoredRow & { k_at: string; k_id: string }>(
    `${SELECT} where site_id = $1 and occurred_at >= $2 and occurred_at < $3 ${keyset} order by occurred_at, event_id limit $4`, params,
  );
}

// The transaction is opened (and the site timezone + range read in it) before the response starts, so a DB failure
// there is a JSON 500 and a site gone in the snapshot is null (404). It stays open between pulls: tx() settles only
// when the stream ends (commit), errors (rollback) or is cancelled (commit). After the 200 has started, a failure can
// only abort the connection; the client may stop on a newline or mid-line, so received bytes (a final newline
// included) never prove completeness — only a clean end of the chunked response does.
export async function eventsStream(db: Db, ctx: SiteContext, from: string, to: string, now: Date): Promise<ReadableStream<Uint8Array> | null> {
  const enc = new TextEncoder();
  let q!: Queryable;
  let finish!: () => void;
  let fail!: (e: unknown) => void;
  let txDone!: Promise<unknown>;
  await new Promise<void>((ready, openFailed) => {
    txDone = db
      .tx(async (tq) => {
        await tq.query(SNAPSHOT_SQL);
        q = tq;
        ready();
        await new Promise<void>((res, rej) => ((finish = res), (fail = rej)));
      })
      .catch(openFailed); // before ready() this rejects the open; afterwards it only settles txDone
  });
  let range: { start: number; end: number };
  let site: Pick<SiteContext, 'siteId' | 'tz'>;
  try {
    const snap = await snapshotSite(q, ctx);
    if (!snap) {
      finish();
      await txDone;
      return null;
    }
    site = snap; // header tz and day bounds from the same snapshot as the rows
    range = await bounds(q, site.tz, from, to);
  } catch (e) {
    fail(e);
    await txDone;
    throw e;
  }
  let after: { at: string; id: string } | null = null;
  let done = false;
  const close = async () => {
    if (done) return;
    done = true;
    finish();
    await txDone;
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(enc.encode(`${JSON.stringify(exportHeader('trackmaru-events', site, now, from, to))}\n`));
    },
    async pull(controller) {
      try {
        const rows = await batch(q, site.siteId, range.start, range.end, after);
        if (done) return; // cancelled while the batch ran (tx already ended): never serialise or enqueue into it
        if (rows.length) {
          controller.enqueue(enc.encode(rows.map(eventLine).join('')));
          const last = rows[rows.length - 1]!;
          after = { at: last.k_at, id: last.k_id };
        }
        if (rows.length < BATCH) {
          await close();
          controller.close();
        }
      } catch (e) {
        done = true;
        fail(e);
        await txDone;
        controller.error(e);
      }
    },
    cancel: close,
  }, { highWaterMark: 0 }); // pull only on a pending read: a failure then reaches the writer's read (socket destroyed),
  // never a writer blocked on 'drain', where node-server would end the chunked body cleanly with "Error: …" appended
}
