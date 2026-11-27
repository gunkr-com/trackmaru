// M3-07 bench payload: the exact bodies the timed bench sends, a contract preflight over all of them (run before any
// measurement), and the workload postcondition checked after the timed phase. Pure functions, no DB, no server.
import { randomUUID } from 'node:crypto';
import { eventRejectReason, errorFields, validator } from '../../src/lib/contract.ts';

export type BenchBatches = { bodies: string[]; sizes: number[] };

export function buildBatches(opts: { events: number; batch: number; key: string; now?: () => number }): BenchBatches {
  const now = opts.now ?? Date.now;
  const bodies: string[] = [];
  const sizes: number[] = [];
  for (let b = 0; b * opts.batch < opts.events; b++) {
    const anon = randomUUID(), sess = randomUUID();
    const n = Math.min(opts.batch, opts.events - b * opts.batch);
    const events = Array.from({ length: n }, (_, i) => ({
      id: randomUUID(), type: 'pageview', ts: now(), anon, idp: 'persistent', sess, page: randomUUID(), seq: i + 1,
      path: `/p/${i % 50}`, props: { q: {}, ref: null, nav: i ? 'spa' : 'initial', vw: 'lg' },
    }));
    bodies.push(JSON.stringify({ k: opts.key, v: 1, sdk: '0.1.0', sent_at: now(), events }));
    sizes.push(n);
  }
  return { bodies, sizes };
}

export type PreflightProblem = { batch: number; envelope: string[]; events: { i: number; reason: string }[] };
export type Preflight = { ok: true; batches: number; events: number } | { ok: false; problems: PreflightProblem[] };

// Same checks as the collect route: envelope against IngestBatch, then each event against its type's branch.
export function preflight(bodies: string[]): Preflight {
  const envelopeValid = validator('ingest-api', 'IngestBatch');
  const problems: PreflightProblem[] = [];
  let events = 0;
  bodies.forEach((body, batch) => {
    const parsed = JSON.parse(body) as { events?: unknown };
    const envelope = (envelopeValid(parsed) as boolean) ? [] : errorFields(envelopeValid.errors);
    const list = Array.isArray(parsed.events) ? parsed.events : [];
    events += list.length;
    const bad: { i: number; reason: string }[] = [];
    list.forEach((e, i) => {
      const reason = eventRejectReason(e);
      if (reason !== null) bad.push({ i, reason });
    });
    if (envelope.length || bad.length) problems.push({ batch, envelope, events: bad });
  });
  return problems.length ? { ok: false, problems } : { ok: true, batches: bodies.length, events };
}

export type PhaseCounts = {
  requests: number; event_attempts: number; status: Record<string, number>; accepted_sum: number; rejected_sum: number; rows_inserted: number;
};

// The timed workload is valid only if every event was accepted and stored and every request answered 202.
export function checkPostcondition(target: number, p: PhaseCounts): { valid: boolean; failures: string[] } {
  const failures: string[] = [];
  if (p.event_attempts !== target) failures.push(`event_attempts ${p.event_attempts} != ${target}`);
  if (p.accepted_sum !== target) failures.push(`accepted_sum ${p.accepted_sum} != ${target}`);
  if (p.rows_inserted !== target) failures.push(`rows_inserted ${p.rows_inserted} != ${target}`);
  if (p.rejected_sum !== 0) failures.push(`rejected_sum ${p.rejected_sum} != 0`);
  const other = Object.fromEntries(Object.entries(p.status).filter(([s]) => s !== '202'));
  if (Object.keys(other).length) failures.push(`non-202 responses ${JSON.stringify(other)}`);
  return { valid: failures.length === 0, failures };
}
