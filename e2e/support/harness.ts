// Browser-test harness: worker-scoped site + api servers, contract validation of collect bodies, storage snapshot.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test as base, type Page } from '@playwright/test';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { startServer, type Rec, type TestServer } from './server.ts';

const req = createRequire(import.meta.url);
const schema = (n: string) => JSON.parse(readFileSync(req.resolve(`@trackmaru/contracts/schemas/${n}`), 'utf8')) as object;
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats.default(ajv);
ajv.addSchema(schema('common.schema.json')).addSchema(schema('events.schema.json')).addSchema(schema('ingest-api.schema.json')).addSchema(schema('query-api.schema.json'));
const vBatch = ajv.getSchema('urn:trackmaru:contracts:v1:ingest-api.schema.json#/$defs/IngestBatch')!;
const vEvent = ajv.getSchema('urn:trackmaru:contracts:v1:events.schema.json#/$defs/Event')!;

export const KEY = 'pk_AbCdEfGhIjKlMnOpQrStUvWx';
export const KEY_B = 'pk_ZyXwVuTsRqPoNmLkJiHgFeDc';
export const SID = '00000000-0000-4000-8000-000000000100';
export const SID_2 = '00000000-0000-4000-8000-000000000200';

export interface Ev {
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
export interface Batch {
  k: string;
  v: number;
  sdk: string;
  sent_at: number;
  events: Ev[];
}

/** Parse one collect body and validate it against IngestBatch + Event (frozen contract). */
export function parseCollect(body: string): { batch: Batch; errors: string[] } {
  const batch = JSON.parse(body) as Batch;
  const errors: string[] = [];
  if (!vBatch(batch)) errors.push(`batch: ${ajv.errorsText(vBatch.errors)}`);
  (batch.events ?? []).forEach((e, i) => {
    if (!vEvent(e)) errors.push(`event[${i}]: ${ajv.errorsText(vEvent.errors)}`);
  });
  return { batch, errors };
}

/** Errors of `body` against query-api.schema.json#/$defs/<def> (empty = valid). */
export function queryErrors(def: string, body: unknown): string[] {
  const v = ajv.getSchema(`urn:trackmaru:contracts:v1:query-api.schema.json#/$defs/${def}`);
  if (!v) return [`no schema ${def}`];
  return v(body) ? [] : [ajv.errorsText(v.errors)];
}

export const events = (recs: Rec[]): Ev[] => recs.flatMap((r) => parseCollect(r.body).batch.events);
export const schemaErrors = (recs: Rec[]): string[] => recs.flatMap((r) => parseCollect(r.body).errors);
export const scriptRequests = (s: TestServer) => s.records.filter((r) => r.path.startsWith('/s/v1/tm.js'));

export function snippet(api: TestServer, extra: Record<string, string> = {}): Record<string, string> {
  return { 'data-key': KEY, 'data-storage-id': SID, 'data-api': api.origin, ...extra };
}

/** Everything this origin could have stored. */
export async function storageSnapshot(page: Page) {
  const inPage = await page.evaluate(async () => {
    const idb = typeof indexedDB.databases === 'function' ? (await indexedDB.databases()).map((d) => d.name ?? '') : ['<databases() unsupported>'];
    return { local: Object.keys(localStorage).sort(), session: Object.keys(sessionStorage).sort(), cookie: document.cookie, idb };
  });
  return { ...inPage, contextCookies: (await page.context().cookies()).map((c) => `${c.domain}:${c.name}`) };
}

/** Call window.trackmaru('id', cb) and return the value given to cb. */
export const idOf = (page: Page) =>
  page.evaluate(() => new Promise((res) => (window as unknown as { trackmaru: (c: string, cb: (v: unknown) => void) => void }).trackmaru('id', res)));
export const tm = (page: Page, ...args: unknown[]) =>
  page.evaluate((a) => (window as unknown as { trackmaru: (...x: unknown[]) => void }).trackmaru(...a), args);

export const test = base.extend<{ servers: { site: TestServer; api: TestServer } }, { site: TestServer; api: TestServer }>({
  site: [
    async ({}, use) => {
      const s = await startServer('site', 'syn-a.localhost');
      await use(s);
      await s.close();
    },
    { scope: 'worker' },
  ],
  api: [
    async ({}, use) => {
      const s = await startServer('api', 'api.localhost');
      await use(s);
      await s.close();
    },
    { scope: 'worker' },
  ],
  servers: async ({ site, api }, use) => {
    site.reset();
    api.reset();
    await use({ site, api });
  },
});
export { expect } from '@playwright/test';
