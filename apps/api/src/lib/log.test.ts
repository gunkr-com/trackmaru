// Structured logger never writes request IP, UA, cookies, bodies or free text (ADR-008, FX-07(m)).
import { describe, expect, it } from 'vitest';
import { createLogger } from './log.ts';

describe('createLogger', () => {
  it('writes one JSON line with level, event and only allow-listed fields', () => {
    const lines: string[] = [];
    const log = createLogger((l) => lines.push(l), () => new Date('2026-11-20T00:00:00Z'));
    log.info('request', { route: '/api/v1/collect', method: 'POST', status: 202, ms: 3, ip: '203.0.113.7', ua: 'Mozilla', cookie: 'x', body: '{}' });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual({ t: '2026-11-20T00:00:00.000Z', level: 'info', event: 'request', route: '/api/v1/collect', method: 'POST', status: 202, ms: 3 });
  });
  it('drops allow-listed string values that look like IP addresses', () => {
    const lines: string[] = [];
    createLogger((l) => lines.push(l)).warn('x', { code: '203.0.113.7', error: '2001:db8::7' });
    expect(lines[0]).not.toContain('203.0.113.7');
    expect(lines[0]).not.toContain('2001:db8');
  });
  it('M2-06: site_id is written only as a lowercase UUID (quota warning), anything else is dropped', () => {
    const lines: string[] = [];
    const log = createLogger((l) => lines.push(l));
    log.warn('site_quota_exceeded', { site_id: '9b2f6a1e-3c4d-4e5f-8a9b-0c1d2e3f4a5b' });
    log.warn('site_quota_exceeded', { site_id: 'Site One' });
    log.warn('site_quota_exceeded', { site_id: '203.0.113.7' });
    expect(JSON.parse(lines[0]!).site_id).toBe('9b2f6a1e-3c4d-4e5f-8a9b-0c1d2e3f4a5b');
    expect(JSON.parse(lines[1]!).site_id).toBeUndefined();
    expect(JSON.parse(lines[2]!).site_id).toBeUndefined();
  });
  it('rejects event names that are not simple identifiers', () => {
    const lines: string[] = [];
    createLogger((l) => lines.push(l)).error('user 203.0.113.7 failed');
    expect(JSON.parse(lines[0]!).event).toBe('invalid_event_name');
  });
  it('M3: ledger_seq is written only as a non-negative safe integer (deletion / replay logs); no other ledger field', () => {
    const lines: string[] = [];
    const log = createLogger((l) => lines.push(l));
    log.info('deletion_accepted', { ledger_seq: 7, anon_id: '0b7e2c4d-1a2b-4c3d-8e9f-112233445566', anon_hmac: 'ab'.repeat(32) });
    log.info('x', { ledger_seq: '7' });
    log.info('x', { ledger_seq: -1 });
    expect(JSON.parse(lines[0]!)).toMatchObject({ event: 'deletion_accepted', ledger_seq: 7 });
    expect(lines[0]).not.toContain('anon');
    expect(JSON.parse(lines[1]!).ledger_seq).toBeUndefined();
    expect(JSON.parse(lines[2]!).ledger_seq).toBeUndefined();
  });
});
