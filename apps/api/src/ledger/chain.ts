// External deletion ledger: pure line format and verification (ADR-012, plan §6.6, V-12 rules rewritten).
// File = append-only JSONL. Line 1 is a seq-0 header carrying the secret fingerprint HMAC(LEDGER_SECRET, "check").
// Every later line is one deletion: {v, ledger_seq, kind, site_id, anon_hmac, requested_at, prev_hash, hash} with
// hash = SHA-256(prev_hash + body) and body = the canonical JSON of the line without `hash`. Only anon_hmac =
// HMAC-SHA256(key LEDGER_SECRET, anon_id) is written; the raw anon_id never reaches a ledger.
import { createHash, createHmac } from 'node:crypto';

export const GENESIS = '0'.repeat(64);
export type LedgerKind = 'site' | 'anon';

export interface EntryFields {
  kind: LedgerKind;
  site_id: string;
  anon_hmac: string | null;
  requested_at: string;
}
export interface Entry extends EntryFields {
  ledger_seq: number;
  prev_hash: string;
  hash: string;
}
export interface Tip {
  seq: number;
  hash: string;
}

export type VerifyFailure = 'empty' | 'bad_header' | 'corrupt_line' | 'chain_mismatch' | 'seq_gap' | 'secret_mismatch';
export type VerifyResult =
  | { ok: true; entries: Entry[]; last: Tip | null; goodBytes: number; torn: Buffer | null }
  | { ok: false; reason: VerifyFailure; line?: number };

const HEX64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const anonHmac = (secret: string, anonId: string): string => createHmac('sha256', secret).update(anonId).digest('hex');
export const secretFingerprint = (secret: string): string => createHmac('sha256', secret).update('check').digest('hex');

function seal(body: Record<string, unknown>): { line: string; hash: string } {
  const text = JSON.stringify(body);
  const hash = sha256(String(body.prev_hash) + text);
  return { line: `${text.slice(0, -1)},"hash":"${hash}"}\n`, hash };
}

const headerBody = (fp: string, createdAt: string) => ({ v: 1, ledger_seq: 0, kind: 'init', secret_fp: fp, created_at: createdAt, prev_hash: GENESIS });
const entryBody = (seq: number, prev: string, f: EntryFields) => ({
  v: 1, ledger_seq: seq, kind: f.kind, site_id: f.site_id, anon_hmac: f.anon_hmac, requested_at: f.requested_at, prev_hash: prev,
});

export function makeHeader(secret: string, createdAt: string): { line: string; hash: string } {
  return seal(headerBody(secretFingerprint(secret), createdAt));
}

export function makeEntry(prev: Tip, f: EntryFields): { line: string; hash: string; seq: number; entry: Entry } {
  const seq = prev.seq + 1;
  const s = seal(entryBody(seq, prev.hash, f));
  return { ...s, seq, entry: { ...f, ledger_seq: seq, prev_hash: prev.hash, hash: s.hash } };
}

function validFields(j: Record<string, unknown>): boolean {
  if (typeof j.site_id !== 'string' || !UUID.test(j.site_id)) return false;
  if (typeof j.requested_at !== 'string' || !ISO.test(j.requested_at) || Number.isNaN(Date.parse(j.requested_at))) return false;
  if (j.kind === 'anon') return typeof j.anon_hmac === 'string' && HEX64.test(j.anon_hmac);
  if (j.kind === 'site') return j.anon_hmac === null;
  return false;
}

export function verifyLedger(buf: Buffer, expectedFp: string): VerifyResult {
  if (buf.length === 0) return { ok: false, reason: 'empty' };
  const nl = buf.lastIndexOf(0x0a);
  const goodBytes = nl + 1;
  const torn = goodBytes < buf.length ? buf.subarray(goodBytes) : null;
  if (goodBytes === 0) return { ok: true, entries: [], last: null, goodBytes: 0, torn };
  const lines = buf.subarray(0, nl).toString('utf8').split('\n');
  const entries: Entry[] = [];
  let tip: Tip | null = null;
  let fp = '';
  for (const [i, text] of lines.entries()) {
    const at = i + 1;
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(text);
    } catch {
      return { ok: false, reason: 'corrupt_line', line: at };
    }
    if (typeof j !== 'object' || j === null || typeof j.hash !== 'string' || typeof j.prev_hash !== 'string') return { ok: false, reason: i === 0 ? 'bad_header' : 'corrupt_line', line: at };
    if (i === 0) {
      if (j.ledger_seq !== 0 || j.kind !== 'init' || typeof j.secret_fp !== 'string' || typeof j.created_at !== 'string') return { ok: false, reason: 'bad_header', line: at };
      const canon = seal(headerBody(j.secret_fp, j.created_at));
      if (canon.line !== `${text}\n`) return { ok: false, reason: j.prev_hash === GENESIS && j.hash !== canon.hash ? 'chain_mismatch' : 'bad_header', line: at };
      fp = j.secret_fp;
      tip = { seq: 0, hash: canon.hash };
      continue;
    }
    if (j.v !== 1 || !Number.isSafeInteger(j.ledger_seq) || !validFields(j)) return { ok: false, reason: 'corrupt_line', line: at };
    const f = { kind: j.kind as LedgerKind, site_id: j.site_id as string, anon_hmac: j.anon_hmac as string | null, requested_at: j.requested_at as string };
    const canon = seal(entryBody(j.ledger_seq as number, j.prev_hash, f));
    if (canon.line !== `${text}\n`) return { ok: false, reason: canon.line.slice(0, canon.line.lastIndexOf(',"hash"')) === text.slice(0, text.lastIndexOf(',"hash"')) ? 'chain_mismatch' : 'corrupt_line', line: at };
    if (j.ledger_seq !== tip!.seq + 1) return { ok: false, reason: 'seq_gap', line: at };
    if (j.prev_hash !== tip!.hash) return { ok: false, reason: 'chain_mismatch', line: at };
    entries.push({ ...f, ledger_seq: j.ledger_seq as number, prev_hash: j.prev_hash, hash: canon.hash });
    tip = { seq: j.ledger_seq as number, hash: canon.hash };
  }
  if (fp !== expectedFp) return { ok: false, reason: 'secret_mismatch' };
  return { ok: true, entries, last: tip, goodBytes, torn };
}
