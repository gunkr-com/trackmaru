// U-LEDGER (backend-test-plan §4.2): pure rules of the external deletion ledger (ADR-012, plan §6.6). V-12's verify
// rules are the specification; this code is a rewrite. Lines are canonical JSON, one per entry, hash chained.
import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GENESIS, anonHmac, makeEntry, makeHeader, secretFingerprint, verifyLedger } from './chain.ts';

const SECRET = 'x'.repeat(40);
const SITE = '6f1c1f2e-8a7b-4c3d-9e8f-0a1b2c3d4e5f';
const ANON = '0b7e2c4d-1a2b-4c3d-8e9f-112233445566';
const AT = '2026-11-20T18:00:00.000Z';

function build(n: number, secret = SECRET) {
  const head = makeHeader(secret, AT);
  let text = head.line;
  let prev = { seq: 0, hash: head.hash };
  const entries = [];
  for (let i = 1; i <= n; i++) {
    const e = makeEntry(prev, i % 2 ? { kind: 'anon', site_id: SITE, anon_hmac: anonHmac(secret, ANON), requested_at: AT } : { kind: 'site', site_id: SITE, anon_hmac: null, requested_at: AT });
    text += e.line;
    prev = { seq: e.seq, hash: e.hash };
    entries.push(e);
  }
  return { text, entries, fp: secretFingerprint(secret) };
}

describe('U-LEDGER hmac and fingerprint', () => {
  it('anon_hmac = HMAC-SHA256(key = LEDGER_SECRET, message = anon_id), hex', () => {
    expect(anonHmac(SECRET, ANON)).toBe(createHmac('sha256', SECRET).update(ANON).digest('hex'));
    expect(anonHmac(SECRET, ANON)).not.toContain(ANON);
  });
  it('secret fingerprint = HMAC(LEDGER_SECRET, "check") and differs per secret', () => {
    expect(secretFingerprint(SECRET)).toBe(createHmac('sha256', SECRET).update('check').digest('hex'));
    expect(secretFingerprint(SECRET)).not.toBe(secretFingerprint('y'.repeat(40)));
  });
});

describe('U-LEDGER line format and chain', () => {
  it('header is seq 0 with the fingerprint; every line ends in exactly one newline', () => {
    const h = makeHeader(SECRET, AT);
    expect(h.line.endsWith('\n')).toBe(true);
    expect(h.line.indexOf('\n')).toBe(h.line.length - 1);
    const j = JSON.parse(h.line);
    expect(j).toMatchObject({ v: 1, ledger_seq: 0, kind: 'init', secret_fp: secretFingerprint(SECRET), prev_hash: GENESIS });
  });
  it('hash = SHA-256(prev_hash + body), body = the line without the hash field', () => {
    const { entries } = build(2);
    const e = entries[1]!;
    const j = JSON.parse(e.line);
    const { hash, ...rest } = j;
    expect(hash).toBe(createHash('sha256').update(j.prev_hash + JSON.stringify(rest)).digest('hex'));
    expect(j.prev_hash).toBe(entries[0]!.hash);
    expect(j.ledger_seq).toBe(2);
  });
  it('entries carry anon_hmac only — never a raw anon_id', () => {
    const { text } = build(3);
    expect(text).not.toContain(ANON);
  });
});

describe('U-LEDGER verify', () => {
  it('a well-formed ledger verifies: entries in order, last seq/hash, no torn tail', () => {
    const { text, entries, fp } = build(5);
    const r = verifyLedger(Buffer.from(text), fp);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.entries.map((e) => e.ledger_seq)).toEqual([1, 2, 3, 4, 5]);
    expect(r.last).toEqual({ seq: 5, hash: entries[4]!.hash });
    expect(r.torn).toBeNull();
    expect(r.goodBytes).toBe(Buffer.byteLength(text));
  });
  it('header only: zero entries, last = seq 0', () => {
    const h = makeHeader(SECRET, AT);
    const r = verifyLedger(Buffer.from(h.line), secretFingerprint(SECRET));
    expect(r).toMatchObject({ ok: true, entries: [], last: { seq: 0, hash: h.hash }, torn: null });
  });
  it('an empty buffer is reported as empty (the caller decides with the DB state)', () => {
    expect(verifyLedger(Buffer.alloc(0), secretFingerprint(SECRET))).toEqual({ ok: false, reason: 'empty' });
  });
  it('FX-15(c) last line without a newline is a torn tail: reported with goodBytes, not an error', () => {
    const { text, fp } = build(3);
    const frag = '{"v":1,"ledger_seq":4,"kind":"an';
    const r = verifyLedger(Buffer.from(text + frag), fp);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.torn?.toString()).toBe(frag);
    expect(r.goodBytes).toBe(Buffer.byteLength(text));
    expect(r.last?.seq).toBe(3);
  });
  it('a complete line missing only its newline is still torn (no ACK was sent for it)', () => {
    const { text, entries, fp } = build(3);
    const cut = text.slice(0, -1);
    const r = verifyLedger(Buffer.from(cut), fp);
    expect(r.ok && r.last?.seq).toBe(2);
    expect(r.ok && r.torn?.toString()).toBe(entries[2]!.line.slice(0, -1));
  });
  it('a torn header leaves zero good bytes', () => {
    const r = verifyLedger(Buffer.from('{"v":1,"ledger_seq":0'), secretFingerprint(SECRET));
    expect(r).toMatchObject({ ok: true, goodBytes: 0, entries: [] });
    expect(r.ok && r.last).toBeNull();
  });
  it('FX-15(d) one changed byte in seq 1 → fail (chain or canonical form)', () => {
    const { text, fp } = build(3);
    const lines = text.split('\n');
    const i = lines[1]!.indexOf(SITE) + 2;
    lines[1] = lines[1]!.slice(0, i) + (lines[1]![i] === 'a' ? 'b' : 'a') + lines[1]!.slice(i + 1);
    const r = verifyLedger(Buffer.from(lines.join('\n')), fp);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toBe('chain_mismatch');
    expect(!r.ok && r.line).toBe(2);
  });
  it('whitespace or key-order changes are corruption even when the JSON value is equal', () => {
    const { text, fp } = build(2);
    const lines = text.split('\n');
    lines[1] = lines[1]!.replace('{"v":1,', '{ "v":1,');
    const r = verifyLedger(Buffer.from(lines.join('\n')), fp);
    expect(!r.ok && r.reason).toBe('corrupt_line');
  });
  it('non-JSON middle line → corrupt_line', () => {
    const { text, fp } = build(3);
    const lines = text.split('\n');
    lines[2] = 'garbage';
    const r = verifyLedger(Buffer.from(lines.join('\n')), fp);
    expect(r).toMatchObject({ ok: false, reason: 'corrupt_line', line: 3 });
  });
  it('a seq gap → seq_gap (a re-chained line cannot hide a removed entry)', () => {
    const head = makeHeader(SECRET, AT);
    const e1 = makeEntry({ seq: 0, hash: head.hash }, { kind: 'site', site_id: SITE, anon_hmac: null, requested_at: AT });
    const e3 = makeEntry({ seq: 2, hash: e1.hash }, { kind: 'site', site_id: SITE, anon_hmac: null, requested_at: AT });
    const r = verifyLedger(Buffer.from(head.line + e1.line + e3.line), secretFingerprint(SECRET));
    expect(r).toMatchObject({ ok: false, reason: 'seq_gap', line: 3 });
  });
  it('a removed middle line → chain or seq failure', () => {
    const { text, fp } = build(4);
    const lines = text.split('\n');
    lines.splice(2, 1);
    expect(verifyLedger(Buffer.from(lines.join('\n')), fp).ok).toBe(false);
  });
  it('FX-15(g) another LEDGER_SECRET → secret_mismatch', () => {
    const { text } = build(2);
    expect(verifyLedger(Buffer.from(text), secretFingerprint('z'.repeat(40)))).toEqual({ ok: false, reason: 'secret_mismatch' });
  });
  it('first line not a header, or a second header → bad_header / corrupt_line', () => {
    const { entries, fp } = build(1);
    expect(verifyLedger(Buffer.from(entries[0]!.line), fp)).toMatchObject({ ok: false, reason: 'bad_header' });
    const h = makeHeader(SECRET, AT);
    expect(verifyLedger(Buffer.from(h.line + h.line), fp).ok).toBe(false);
  });
  it('field rules: anon entries need a 64-hex anon_hmac, site entries need null; site_id is a UUID', () => {
    const head = makeHeader(SECRET, AT);
    const prev = { seq: 0, hash: head.hash };
    const bad = [
      makeEntry(prev, { kind: 'anon', site_id: SITE, anon_hmac: null, requested_at: AT }),
      makeEntry(prev, { kind: 'site', site_id: SITE, anon_hmac: 'a'.repeat(64), requested_at: AT }),
      makeEntry(prev, { kind: 'anon', site_id: 'not-a-uuid', anon_hmac: 'a'.repeat(64), requested_at: AT }),
      makeEntry(prev, { kind: 'anon', site_id: SITE, anon_hmac: ANON, requested_at: AT }),
      makeEntry(prev, { kind: 'anon', site_id: SITE, anon_hmac: 'a'.repeat(64), requested_at: 'yesterday' }),
    ];
    for (const e of bad) expect(verifyLedger(Buffer.from(head.line + e.line), secretFingerprint(SECRET)), e.line).toMatchObject({ ok: false, reason: 'corrupt_line', line: 2 });
  });
});
