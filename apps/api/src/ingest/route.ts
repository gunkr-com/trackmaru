// POST /api/v1/collect — contracts/ingest-api.md processing order 1–13. Only route with CORS.
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, Hono } from 'hono';
import { INGEST } from '@trackmaru/contracts/constants';
import type { IngestRejection } from '@trackmaru/contracts/ingest';
import { eventRejectReason, validator } from '../lib/contract.ts';
import { apiError } from '../lib/http.ts';
import { inCidrs, resolvePeer, trustList } from '../net/peer.ts';
import { createRateLimiter } from '../net/ratelimit.ts';
import { createEventCounter } from '../net/anomaly.ts';
import { stageOf, type AppDeps, type Env } from '../types.ts';
import { acceptedCollectType, readBounded } from './body.ts';
import { buildRow, type EventRow, type ValidEvent } from './process.ts';
import { bumpQuality, bumpRejections, insertEvents, originKnown, reserveQuota, resolveKey } from './store.ts';
import { classifyUa } from './ua.ts';

const KEY = new RegExp(INGEST.public_key_pattern);

export function peerOf(c: Context<Env>, trust: ReturnType<typeof trustList>): string {
  let sock = 'unknown';
  try {
    sock = getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    /* no socket (in-process request) */
  }
  return resolvePeer(sock, c.req.header('x-forwarded-for'), trust);
}

export function mountIngest(app: Hono<Env>, deps: AppDeps): void {
  const { db, clock, config } = deps;
  const trust = trustList(config.trustProxy);
  const perKey = createRateLimiter({ limit: config.limits.collectPerKeyPerMin, windowMs: 60_000, clock });
  const perPeer = createRateLimiter({ limit: config.limits.collectPerPeerPerMin, windowMs: 60_000, clock });
  const envelopeValid = validator('ingest-api', 'IngestBatch');
  // M2-06 (ADR-008): site daily quota and suspicious-volume flag exist only on a stage 'M2' app.
  const m2 = stageOf(deps) === 'M2';
  const peerEvents = createEventCounter({ windowMs: 60_000, clock });

  const cors = (c: Context<Env>, origin: string) => {
    c.header('Access-Control-Allow-Origin', origin);
    c.header('Vary', 'Origin');
  };

  // Best-effort attribution of envelope-level failures to a site (install-status / data quality).
  const attribute = async (k: unknown, reason: 'malformed_batch' | 'too_large', atIso: string) => {
    if (typeof k !== 'string' || !KEY.test(k)) return;
    const site = await resolveKey(db, k);
    if (site) await bumpRejections(db, site.siteId, site.tz, atIso, { [reason]: 1 });
  };

  app.options(INGEST.path, async (c) => {
    if (!deps.ledger.ready()) return apiError(c, 503, 'unavailable');
    const origin = c.req.header('origin');
    if (!origin || origin === 'null' || !(await originKnown(db, origin))) return apiError(c, 403, 'key_or_origin');
    cors(c, origin);
    c.header('Access-Control-Allow-Methods', 'POST');
    c.header('Access-Control-Allow-Headers', 'Content-Type');
    c.header('Access-Control-Max-Age', '600');
    return c.body(null, 204);
  });

  app.post(INGEST.path, async (c) => {
    // 1. deletion-ledger start check
    if (!deps.ledger.ready()) return apiError(c, 503, 'unavailable');
    const receivedAt = clock.now().getTime();
    const atIso = new Date(receivedAt).toISOString();
    // 2. size (stream read up to the limit)
    const body = await readBounded(c.req.raw, INGEST.max_body_bytes);
    if (!body.ok && body.reason === 'too_large') return apiError(c, 413, 'too_large');
    if (!acceptedCollectType(c.req.header('content-type')) || !body.ok) return apiError(c, 400, 'malformed_batch');
    // 3. JSON
    let batch: { k?: unknown; v?: number; sent_at?: number; sdk?: string; events?: unknown };
    try {
      batch = JSON.parse(body.text);
    } catch {
      return apiError(c, 400, 'malformed_batch');
    }
    if (typeof batch !== 'object' || batch === null || Array.isArray(batch)) return apiError(c, 400, 'malformed_batch');
    // 4. event count
    if (Array.isArray(batch.events) && batch.events.length > INGEST.max_events_per_batch) {
      await attribute(batch.k, 'too_large', atIso);
      return apiError(c, 413, 'too_large');
    }
    // 5. envelope schema (event contents not yet)
    if (!(envelopeValid(batch) as boolean)) {
      await attribute(batch.k, 'malformed_batch', atIso);
      return apiError(c, 400, 'malformed_batch');
    }
    // 6. key → site
    const site = await resolveKey(db, batch.k as string);
    if (!site) return apiError(c, 403, 'key_or_origin');
    // 7/7a. Origin allow-list (missing / 'null' / other → 403)
    const origin = c.req.header('origin');
    if (!origin || origin === 'null' || !site.origins.includes(origin)) {
      await bumpRejections(db, site.siteId, site.tz, atIso, { origin_denied: 1 });
      return apiError(c, 403, 'key_or_origin');
    }
    // 8. rate limits: key bucket + HMAC(peer) bucket (memory only)
    const peer = peerOf(c, trust);
    const k = perKey.hit(site.keyId);
    const p = perPeer.hit(peer);
    if (!k.ok || !p.ok) {
      await bumpRejections(db, site.siteId, site.tz, atIso, { rate_limited: 1 });
      // O-F1: key and Origin are already verified here, so the allowed Origin gets CORS (ingest-api.md) and the browser
      // delivers the 429 to the SDK (which retries once); Retry-After is not exposed to JS (no Expose-Headers in the
      // contract). Earlier rejections (bad key / Origin, envelope) stay without CORS headers.
      cors(c, origin);
      return apiError(c, 429, 'rate_limited', { retryAfterSec: Math.max(k.retryAfterSec, p.retryAfterSec) });
    }
    // BE-M2-CIDR01: classify the peer before anything is reserved or stored. A stored range the parser cannot read (not
    // expected from a PostgreSQL cidr column) fails closed: 503 unavailable, nothing stored, only the site id is logged;
    // the owner repairs it by replacing the ranges.
    let internal: boolean;
    try {
      internal = inCidrs(peer, site.internalRanges);
    } catch {
      deps.logger.warn('internal_range_invalid', { site_id: site.siteId });
      cors(c, origin);
      return apiError(c, 503, 'unavailable');
    }
    const events = batch.events as unknown[];
    // 8 (M2-06). Site daily quota on event attempts (before per-event validation), shared by all keys of the site.
    // A refused batch adds nothing; the first refusal of a site-local day logs one warning (site id only).
    if (m2) {
      const quota = await reserveQuota(db, site.siteId, site.tz, atIso, events.length, config.limits.quotaSiteDaily);
      if (!quota.ok) {
        await bumpRejections(db, site.siteId, site.tz, atIso, { quota_exceeded: 1 });
        if (quota.firstWarning) deps.logger.warn('site_quota_exceeded', { site_id: site.siteId });
        cors(c, origin);
        return apiError(c, 429, 'quota_exceeded', { retryAfterSec: quota.retryAfterSec });
      }
    }
    // M2-06 suspicious volume: events per (site, peer) per minute in memory (HMAC keys). The event at batch position i
    // has ordinal before + i + 1; only events whose ordinal passes the threshold get flags 'suspicious' (still stored,
    // is_bot untouched). An unknown peer address shares the single 'unknown' bucket of its site.
    const before = m2 ? peerEvents.add(`${site.siteId}|${peer}`, events.length) - events.length : 0;
    const suspicious = (i: number) => m2 && before + i + 1 > config.limits.suspiciousPeerEventsPerMin;
    // 9–11. per-event transport validation, sanitisation, server values
    const rejected: IngestRejection[] = [];
    const rejectCounts: Record<string, number> = {};
    const quality: { eventId: string; occurredAt: string; counters: Record<string, number> }[] = [];
    const rows: EventRow[] = [];
    const seen = new Set<string>();
    let accepted = 0;
    const ua = classifyUa(c.req.header('user-agent'));
    const ctx = {
      siteId: site.siteId, receivedAt, sentAt: batch.sent_at as number, sdk: batch.sdk as string, v: batch.v as number, ua, internal,
      origins: site.origins, queryAllow: site.queryAllow, customKeys: site.customKeys,
    };
    events.forEach((e, i) => {
      const reason = eventRejectReason(e);
      if (reason) {
        rejected.push({ i, reason });
        rejectCounts[reason] = (rejectCounts[reason] ?? 0) + 1;
        return;
      }
      accepted++;
      // Q9-BATCHDUP: a repeated id inside one batch is accepted (step 13) but only its first occurrence is stored
      // (step 12) and counted, so the data-quality counters always describe the stored row.
      const id = (e as ValidEvent).id;
      if (seen.has(id)) return;
      seen.add(id);
      const { row, counters } = buildRow(e as ValidEvent, ctx);
      if (suspicious(i)) row.flags = [...row.flags, 'suspicious'];
      rows.push(row);
      quality.push({ eventId: row.event_id, occurredAt: row.occurred_at, counters });
    });
    // 12. idempotent insert
    await db.tx(async (q) => {
      const inserted = await insertEvents(q, rows);
      await bumpRejections(q, site.siteId, site.tz, atIso, rejectCounts);
      // Q9: only rows inserted now (not duplicates), dated by occurred_at; rejections above stay on the receive day
      await bumpQuality(q, site.siteId, site.tz, quality.filter((r) => inserted.has(r.eventId)));
    });
    // 13.
    cors(c, origin);
    return c.json({ accepted, rejected }, 202);
  });
}
