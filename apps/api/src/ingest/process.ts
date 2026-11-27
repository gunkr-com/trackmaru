// Per-event processing after transport validation (ingest-api steps 10–11). Pure: no I/O.
import { EVENT } from '@trackmaru/contracts/constants';
import { occurredAt } from './clock.ts';
import { putOwn, sanitizePath, sanitizeQuery, sanitizeRef } from './sanitize.ts';
import type { UaInfo } from './ua.ts';

export type PropType = 'slug' | 'number' | 'bool';

export interface BatchContext {
  siteId: string;
  receivedAt: number;
  sentAt: number;
  sdk: string;
  /** Envelope major the batch was received with (validated IngestBatch.v: 1 or 2). Stored per row as contract_version. */
  v: number;
  ua: UaInfo;
  internal: boolean;
  origins: readonly string[];
  queryAllow: readonly string[];
  customKeys: Readonly<Record<string, PropType>>;
}

export interface EventRow {
  site_id: string;
  event_id: string;
  type: string;
  occurred_at: string;
  received_at: string;
  anon_id: string;
  id_persistence: string;
  session_id: string;
  page_id: string;
  seq: number;
  path: string;
  query: Record<string, string> | null;
  referrer_host: string | null;
  nav: string | null;
  vw: string | null;
  browser: string | null;
  browser_major: number | null;
  os: string | null;
  device_type: string;
  is_bot: boolean;
  bot_reason: string | null;
  is_internal: boolean;
  flags: string[];
  sdk_version: string;
  contract_version: number;
  props: Record<string, unknown>;
}

// A transport-valid event (events.schema.json); typed loosely because the union is checked by Ajv first.
export interface ValidEvent {
  id: string;
  type: string;
  ts: number;
  anon: string;
  idp: string;
  sess: string;
  page: string;
  seq: number;
  path: string;
  props: Record<string, unknown>;
}

const SLUG = new RegExp(EVENT.slug_pattern);
const DIGIT_RUN = new RegExp(`[0-9]{${EVENT.slug_forbidden_digit_run},}`);
const typeOk = (t: PropType, v: unknown) =>
  t === 'slug' ? typeof v === 'string' && SLUG.test(v) && !DIGIT_RUN.test(v)
    : t === 'number' ? typeof v === 'number' && Number.isFinite(v)
      : typeof v === 'boolean';

export function buildRow(e: ValidEvent, ctx: BatchContext): { row: EventRow; counters: Record<string, number> } {
  const counters: Record<string, number> = {};
  const add = (k: string, n = 1) => (counters[k] = (counters[k] ?? 0) + n);
  let masked = false;

  const p = sanitizePath(e.path);
  masked ||= p.masked;
  const t = occurredAt(e.ts, ctx.sentAt, ctx.receivedAt);

  let query: EventRow['query'] = null;
  let referrer: string | null = null;
  let nav: string | null = null;
  let vw: string | null = null;
  let props: Record<string, unknown> = { ...e.props };

  if (e.type === 'pageview') {
    const q = sanitizeQuery((e.props.q ?? {}) as Record<string, string>, ctx.queryAllow);
    masked ||= q.masked;
    query = q.q;
    referrer = sanitizeRef((e.props.ref as string | null) ?? null, ctx.origins);
    nav = e.props.nav as string;
    vw = e.props.vw as string;
    props = {};
  } else if (e.type === 'click' && typeof e.props.dpath === 'string') {
    const d = sanitizePath(e.props.dpath);
    masked ||= d.masked;
    props.dpath = d.path;
  } else if (e.type === 'custom') {
    const kept: Record<string, unknown> = {};
    for (const [k, v] of Object.entries((e.props.attrs ?? {}) as Record<string, unknown>)) {
      // Own properties only: an inherited name (constructor, __proto__) is not a registration (OWNKEY-API01).
      const reg = Object.hasOwn(ctx.customKeys, k) ? ctx.customKeys[k] : undefined;
      if (!reg) add('prop_unregistered');
      else if (!typeOk(reg, v)) add('prop_invalid');
      else putOwn(kept, k, v);
    }
    // Stored shape = export.schema.json StoredCustomProps: interactive is required; the event contract defaults it to true.
    props = { name: e.props.name, interactive: e.props.interactive !== false, attrs: kept };
  }
  if (masked) add('masked_path_events');

  return {
    row: {
      site_id: ctx.siteId,
      event_id: e.id,
      type: e.type,
      occurred_at: new Date(t.at).toISOString(),
      received_at: new Date(ctx.receivedAt).toISOString(),
      anon_id: e.anon,
      id_persistence: e.idp,
      session_id: e.sess,
      page_id: e.page,
      seq: e.seq,
      path: p.path,
      query,
      referrer_host: referrer,
      nav,
      vw,
      browser: ctx.ua.browser,
      browser_major: ctx.ua.browser_major,
      os: ctx.ua.os,
      device_type: ctx.ua.device_type,
      is_bot: ctx.ua.is_bot,
      bot_reason: ctx.ua.bot_reason,
      is_internal: ctx.internal,
      flags: t.adjusted ? ['clock_adjusted'] : [],
      sdk_version: ctx.sdk,
      contract_version: ctx.v, // the received major, never this server's CONTRACT_VERSION (ingest-api.md 서버 부가값)
      props,
    },
    counters,
  };
}
