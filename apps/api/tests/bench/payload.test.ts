// M3-07 bench payload (run by hand: `npx vitest run tests/bench/payload.test.ts --dir tests/bench`; not in the gates).
// The generator here is the one the timed bench uses, so these checks cover the exact bodies it sends.
import { describe, expect, it } from 'vitest';
import { eventRejectReason, validator } from '../../src/lib/contract.ts';
import { publicKey } from '../support/fixtures.ts';
import { buildBatches, checkPostcondition, preflight } from './payload.ts';

const envelopeValid = validator('ingest-api', 'IngestBatch');

describe('bench payload generator', () => {
  it('every event of one 20-event batch passes the frozen event contract, and the envelope passes IngestBatch', () => {
    const { bodies, sizes } = buildBatches({ events: 20, batch: 20, key: publicKey() });
    expect(bodies).toHaveLength(1);
    expect(sizes).toEqual([20]);
    const batch = JSON.parse(bodies[0]!) as { events: unknown[] };
    expect(envelopeValid(batch), JSON.stringify(envelopeValid.errors)).toBe(true);
    const invalid = batch.events.map((e, i) => ({ i, reason: eventRejectReason(e) })).filter((x) => x.reason !== null);
    expect(invalid).toEqual([]);
  });

  it('the full 10,000-event workload: 500 bodies, 10,000 unique event ids, preflight ok', () => {
    const { bodies, sizes } = buildBatches({ events: 10_000, batch: 20, key: publicKey() });
    expect(bodies).toHaveLength(500);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(10_000);
    const ids = new Set(bodies.flatMap((b) => (JSON.parse(b) as { events: { id: string }[] }).events.map((e) => e.id)));
    expect(ids.size).toBe(10_000);
    expect(preflight(bodies)).toEqual({ ok: true, batches: 500, events: 10_000 });
  });

  it('a partial last batch keeps the exact event count', () => {
    const { bodies, sizes } = buildBatches({ events: 45, batch: 20, key: publicKey() });
    expect(sizes).toEqual([20, 20, 5]);
    expect(preflight(bodies).ok).toBe(true);
  });
});

describe('bench preflight', () => {
  it('reports an invalid event with its batch and event index (fails before any measurement)', () => {
    const { bodies } = buildBatches({ events: 40, batch: 20, key: publicKey() });
    const b = JSON.parse(bodies[1]!) as { events: { props: { nav: string } }[] };
    b.events[3]!.props.nav = 'push';
    const r = preflight([bodies[0]!, JSON.stringify(b)]);
    expect(r.ok).toBe(false);
    expect(r.ok ? [] : r.problems).toEqual([{ batch: 1, envelope: [], events: [{ i: 3, reason: 'invalid_value' }] }]);
  });

  it('reports an invalid envelope', () => {
    const { bodies } = buildBatches({ events: 20, batch: 20, key: publicKey() });
    const b = JSON.parse(bodies[0]!) as Record<string, unknown>;
    delete b.k;
    const r = preflight([JSON.stringify(b)]);
    expect(r.ok).toBe(false);
    expect(r.ok ? 0 : r.problems[0]!.envelope.length).toBeGreaterThan(0);
  });
});

describe('bench postcondition', () => {
  const good = { requests: 500, event_attempts: 10_000, status: { 202: 500 }, accepted_sum: 10_000, rejected_sum: 0, rows_inserted: 10_000 };
  it('valid only when accepted = attempts = rows = target, rejected 0, every request 202', () => {
    expect(checkPostcondition(10_000, good)).toEqual({ valid: true, failures: [] });
  });
  it.each([
    ['accepted', { accepted_sum: 500 }, 'accepted_sum 500 != 10000'],
    ['rejected', { rejected_sum: 1 }, 'rejected_sum 1 != 0'],
    ['rows', { rows_inserted: 500 }, 'rows_inserted 500 != 10000'],
    ['attempts', { event_attempts: 9_980 }, 'event_attempts 9980 != 10000'],
    ['status', { status: { 202: 499, 429: 1 } }, 'non-202 responses {"429":1}'],
  ])('invalid when %s differs', (_n, patch, msg) => {
    const r = checkPostcondition(10_000, { ...good, ...patch });
    expect(r.valid).toBe(false);
    expect(r.failures).toContain(msg);
  });
});
