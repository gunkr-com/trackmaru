// Structured JSON-lines logger with an allow-list of fields (ADR-008). Request IP, UA, cookies, bodies and
// free-form messages are never written; values that look like IP addresses are dropped even in allowed fields.
import { isIP } from 'node:net';
import type { Clock, LogFields, Logger } from '../types.ts';

const ALLOWED = new Set(['route', 'method', 'status', 'ms', 'code', 'error', 'count', 'applied', 'stage', 'port']);
const EVENT = /^[a-z][a-z0-9_.]{0,63}$/;
// site_id (M2-06 quota warning, ADR-008) must be a lowercase UUID; any other value is dropped.
const SITE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const looksLikeIp = (v: string) => isIP(v.trim()) !== 0 || /\b\d{1,3}(\.\d{1,3}){3}\b/.test(v) || /[0-9a-f]{1,4}(:[0-9a-f]{0,4}){2,7}/i.test(v);

export function createLogger(write: (line: string) => void = (l) => process.stderr.write(`${l}\n`), now: () => Date = () => new Date()): Logger {
  const emit = (level: string, event: string, fields: LogFields = {}) => {
    const out: Record<string, unknown> = { t: now().toISOString(), level, event: EVENT.test(event) ? event : 'invalid_event_name' };
    for (const [k, v] of Object.entries(fields)) {
      if (k === 'site_id') {
        if (typeof v === 'string' && SITE_ID.test(v)) out[k] = v;
        continue;
      }
      // ledger_seq (M3 deletion / replay logs) must be a non-negative safe integer; any other value is dropped.
      if (k === 'ledger_seq') {
        if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) out[k] = v;
        continue;
      }
      if (!ALLOWED.has(k)) continue;
      if (typeof v === 'string' && looksLikeIp(v)) continue;
      out[k] = v;
    }
    write(JSON.stringify(out));
  };
  return {
    info: (e, f) => emit('info', e, f),
    warn: (e, f) => emit('warn', e, f),
    error: (e, f) => emit('error', e, f),
  };
}

export const systemClock: Clock = { now: () => new Date() };
