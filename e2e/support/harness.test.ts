// Harness helpers: contract validation of collect bodies (frozen schemas) and record filters.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import { parseCollect, queryErrors } from './harness.ts';

const req = createRequire(import.meta.url);
const example = (n: string) => readFileSync(req.resolve(`@trackmaru/contracts/examples/ingest/${n}`), 'utf8');

test('the contract example IngestBatch validates with zero errors', () => {
  const r = parseCollect(example('IngestBatch.json'));
  expect(r.errors).toEqual([]);
  expect(r.batch.events.length).toBeGreaterThan(0);
});

test('a batch carrying site_id is reported', () => {
  expect(parseCollect(example('IngestBatch.site-id.invalid.json')).errors.length).toBeGreaterThan(0);
});

test('an event with an unknown field is reported per event', () => {
  const b = JSON.parse(example('IngestBatch.json'));
  b.events[0].extra = 1;
  const r = parseCollect(JSON.stringify(b));
  expect(r.errors.join(' ')).toContain('event[0]');
});

test('query responses validate against query-api.schema.json (M1 overview example ok, extra field reported)', () => {
  const ok = JSON.parse(readFileSync(req.resolve('@trackmaru/contracts/examples/query/OverviewResponse.m1.json'), 'utf8'));
  const bad = JSON.parse(readFileSync(req.resolve('@trackmaru/contracts/examples/query/OverviewResponse.extra-field.invalid.json'), 'utf8'));
  expect(queryErrors('OverviewResponse', ok)).toEqual([]);
  expect(queryErrors('OverviewResponse', bad).length).toBeGreaterThan(0);
});
