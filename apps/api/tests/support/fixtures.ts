// Test-only fixture loader (frozen contracts/fixtures/FX-*.json): seeds fixture sites directly in the test DB
// and delivers batches through the real collect endpoint with the fixture's received_at, UA, Origin and peer.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { TestDb } from './db.ts';
import type { RawResponse, TestServer } from './server.ts';

export interface FxSite {
  alias: string;
  tz: string;
  origins?: string[];
  internal_ranges?: string[];
  custom_prop_keys?: { key: string; type: string }[];
}
export interface FxBatch {
  delivery: { sent_at: number; received_at: number; agent: string; peer?: string; via_trusted_proxy?: boolean; origin?: string | null; key: string };
  events: any[]; // eslint-disable-line @typescript-eslint/no-explicit-any -- frozen fixture JSON
  expect_status?: number;
}
export interface Fixture {
  id: string;
  now?: string;
  sites?: FxSite[];
  batches?: FxBatch[];
  expected: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- frozen fixture JSON
}

export function loadFixture(id: string): Fixture {
  return JSON.parse(readFileSync(fileURLToPath(import.meta.resolve(`@trackmaru/contracts/fixtures/${id}.json`)), 'utf8'));
}

const ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export function publicKey(): string {
  return `pk_${[...randomBytes(24)].map((b) => ALNUM[b % 62]).join('')}`;
}
export const UNKNOWN_KEY = 'pk_ZZZZZZZZZZZZZZZZZZZZZZZZ';

export interface SeededSite {
  siteId: string;
  key: string;
  keyId: string;
  tz: string;
  origins: string[];
}

export async function seedSite(db: TestDb, s: Omit<FxSite, 'alias'>): Promise<SeededSite> {
  const siteId = randomUUID();
  const keyId = randomUUID();
  const key = publicKey();
  await db.admin(`insert into trackmaru.sites(site_id, name, timezone) values ($1, $2, $3)`, [siteId, `site ${siteId.slice(0, 8)}`, s.tz]);
  await db.admin(`insert into trackmaru.site_keys(key_id, site_id, public_key) values ($1, $2, $3)`, [keyId, siteId, key]);
  for (const o of s.origins ?? []) await db.admin(`insert into trackmaru.site_origins(site_id, origin) values ($1, $2)`, [siteId, o]);
  for (const c of s.internal_ranges ?? []) await db.admin(`insert into trackmaru.internal_ranges(site_id, cidr) values ($1, $2)`, [siteId, c]);
  for (const k of s.custom_prop_keys ?? []) await db.admin(`insert into trackmaru.custom_prop_keys(site_id, key, type) values ($1, $2, $3)`, [siteId, k.key, k.type]);
  return { siteId, key, keyId, tz: s.tz, origins: s.origins ?? [] };
}

export async function seedSites(db: TestDb, sites: FxSite[] = []): Promise<Record<string, SeededSite>> {
  const out: Record<string, SeededSite> = {};
  for (const s of sites) out[s.alias] = await seedSite(db, s);
  return out;
}

/** Envelope stamp of a replayed batch: contract major (`v`) and SDK build (`sdk`). */
export interface Stamp { v: number; sdk: string }
// Fixtures carry no envelope. Replays are stamped as the current SDK (v 2, 0.2.0): a CHOSEN SYNTHETIC cohort, so the
// hand-written fixture values land in the reported scroll sampling 2. They were not produced by the new sampler.
// Old (0.1.0 / v 1) and unregistered builds are tested by passing a stamp explicitly.
export const SYNTHETIC_STAMP: Stamp = { v: 2, sdk: '0.2.0' };
export const OLD_STAMP: Stamp = { v: 1, sdk: '0.1.0' };

export function envelope(key: string, sentAt: number, events: unknown[], stamp: Stamp = SYNTHETIC_STAMP): string {
  return JSON.stringify({ k: key, v: stamp.v, sdk: stamp.sdk, sent_at: sentAt, events });
}

export async function deliver(srv: TestServer, b: FxBatch, sites: Record<string, SeededSite>, extraHeaders: Record<string, string> = {}, stamp: Stamp = SYNTHETIC_STAMP): Promise<RawResponse> {
  const d = b.delivery;
  srv.setNow(d.received_at);
  const key = d.key === 'UNKNOWN' ? UNKNOWN_KEY : sites[d.key]!.key;
  const headers: Record<string, string> = { 'content-type': 'text/plain;charset=UTF-8', 'user-agent': d.agent, ...extraHeaders };
  if (d.origin) headers.origin = d.origin;
  if (d.peer) headers['x-forwarded-for'] = d.peer; // the test server trusts its loopback socket as a proxy
  return srv.req('POST', '/api/v1/collect', { headers, body: envelope(key, d.sent_at, b.events, stamp) });
}

// Every row of every app table as JSON text (for "string X never stored" checks).
export async function dumpDb(db: TestDb): Promise<string> {
  const tables = (await db.admin(`select table_name from information_schema.tables where table_schema = 'trackmaru'`)).rows.map((r) => String(r.table_name));
  let out = '';
  for (const t of tables) {
    const rows = await db.admin(`select row_to_json(x)::text as j from trackmaru."${t}" x`);
    out += rows.rows.map((r) => r.j).join('\n') + '\n';
  }
  return out;
}

// One stored event row inserted directly (M3 retention / deletion tests). Only the columns those tests read vary.
export async function insertEvent(db: TestDb, siteId: string, e: { anon?: string; at: string | Date; type?: string; path?: string }): Promise<string> {
  const id = randomUUID();
  await db.admin(
    `insert into trackmaru.events(site_id, event_id, type, occurred_at, received_at, anon_id, id_persistence, session_id, page_id, seq, path,
       is_bot, is_internal, sdk_version, contract_version)
     values ($1, $2, $3, $4, $4, $5, 'persistent', $6, $7, 1, $8, false, false, '0.1.0', 1)`,
    [siteId, id, e.type ?? 'pageview', e.at, e.anon ?? randomUUID(), randomUUID(), randomUUID(), e.path ?? '/'],
  );
  return id;
}
