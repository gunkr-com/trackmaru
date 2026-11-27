// U-PEER / U-INTERNAL (V-11ip, ADR-008): socket address, TRUST_PROXY CIDRs via net.BlockList,
// rightmost-untrusted X-Forwarded-For hop, IPv6 and IPv4-mapped addresses. Memory only.
import { describe, expect, it } from 'vitest';
import { canonicalCidr, inCidrs, resolvePeer, trustList } from './peer.ts';

describe('resolvePeer', () => {
  it('ignores X-Forwarded-For when the socket is not a trusted proxy', () => {
    expect(resolvePeer('192.0.2.10', '203.0.113.7', trustList([]))).toBe('192.0.2.10');
    expect(resolvePeer('192.0.2.10', '203.0.113.7', trustList(['10.0.0.0/8']))).toBe('192.0.2.10');
  });
  it('takes the rightmost untrusted hop behind trusted proxies', () => {
    const t = trustList(['127.0.0.1/32', '10.0.0.0/8']);
    expect(resolvePeer('127.0.0.1', '203.0.113.7', t)).toBe('203.0.113.7');
    expect(resolvePeer('127.0.0.1', '198.51.100.1, 203.0.113.7, 10.1.2.3', t)).toBe('203.0.113.7');
  });
  it('selects the boundary peer before inspecting earlier forwarding entries', () => {
    const t = trustList(['127.0.0.1/32', '10.0.0.0/8']);
    expect(resolvePeer('127.0.0.1', ', 203.0.113.7, 10.1.2.3', t)).toBe('203.0.113.7');
  });
  it('uses the earliest valid hop when the entire chain is trusted', () => {
    const t = trustList(['127.0.0.1/32', '10.0.0.0/8']);
    expect(resolvePeer('127.0.0.1', '10.2.3.4, 10.1.2.3', t)).toBe('10.2.3.4');
  });
  it('falls back to the socket when XFF is missing, empty or malformed', () => {
    const t = trustList(['127.0.0.1/32']);
    expect(resolvePeer('127.0.0.1', undefined, t)).toBe('127.0.0.1');
    expect(resolvePeer('127.0.0.1', '', t)).toBe('127.0.0.1');
    expect(resolvePeer('127.0.0.1', 'not-an-ip', t)).toBe('127.0.0.1');
    expect(resolvePeer('127.0.0.1', '203.0.113.7, garbage', t)).toBe('127.0.0.1');
  });
  it('handles an IPv6 socket and IPv6 XFF values', () => {
    const t = trustList(['::1/128', 'fd00::/8']);
    expect(resolvePeer('::1', '2001:db8::7', t)).toBe('2001:db8::7');
    expect(resolvePeer('::1', '2001:db8::7, fd00::5', t)).toBe('2001:db8::7');
  });
  it('normalises IPv4-mapped IPv6 sockets so IPv4 trust entries apply', () => {
    const t = trustList(['127.0.0.1/32']);
    expect(resolvePeer('::ffff:127.0.0.1', '203.0.113.7', t)).toBe('203.0.113.7');
    expect(resolvePeer('::ffff:192.0.2.9', undefined, t)).toBe('192.0.2.9');
  });
  it('accepts bare IPs in TRUST_PROXY and rejects invalid entries', () => {
    expect(resolvePeer('127.0.0.1', '203.0.113.7', trustList(['127.0.0.1']))).toBe('203.0.113.7');
    expect(() => trustList(['nope/99'])).toThrow(/TRUST_PROXY/);
  });
});

describe('inCidrs (internal ranges)', () => {
  it('matches IPv4, IPv6 and IPv4-mapped addresses', () => {
    expect(inCidrs('198.51.100.20', ['198.51.100.0/24'])).toBe(true);
    expect(inCidrs('::ffff:198.51.100.20', ['198.51.100.0/24'])).toBe(true);
    expect(inCidrs('198.51.101.20', ['198.51.100.0/24'])).toBe(false);
    expect(inCidrs('2001:db8::1', ['2001:db8::/32'])).toBe(true);
    expect(inCidrs('not-ip', ['198.51.100.0/24'])).toBe(false);
  });
});

// BE-M2-CIDR01: PostgreSQL stores a valid IPv4-mapped network such as ::ffff:a00:0/104 and prints it as
// ::ffff:10.0.0.0/104. Internal ranges keep the raw address family (no peer-style IPv4 normalisation), so the entry
// stays an IPv6 /104 that Node's BlockList matches against IPv4 peers. TRUST_PROXY parsing is unchanged.
describe('internal ranges with IPv4-mapped / IPv4-compatible IPv6 networks (CIDR01)', () => {
  it('PostgreSQL mixed notation and hex notation of the same mapped network match the same peers', () => {
    for (const r of ['::ffff:10.0.0.0/104', '::ffff:a00:0/104']) {
      expect(inCidrs('10.1.2.3', [r]), r).toBe(true);
      expect(inCidrs('::ffff:10.1.2.3', [r]), r).toBe(true);
      expect(inCidrs('203.0.113.9', [r]), r).toBe(false);
      expect(inCidrs('11.0.0.1', [r]), r).toBe(false);
    }
    expect(inCidrs('192.0.2.9', ['::ffff:192.0.2.0/120'])).toBe(true);
    expect(inCidrs('192.0.3.1', ['::ffff:192.0.2.0/120'])).toBe(false);
  });
  it('an IPv4-compatible network (::a00:0/104) is not the IPv4 range', () => {
    expect(inCidrs('10.1.2.3', ['::10.0.0.0/104'])).toBe(false);
    expect(inCidrs('::a01:203', ['::10.0.0.0/104'])).toBe(true);
  });
  it('boundaries: /0 and host-length prefixes for both families', () => {
    expect(inCidrs('203.0.113.9', ['0.0.0.0/0'])).toBe(true);
    expect(inCidrs('255.255.255.255', ['255.255.255.255/32'])).toBe(true);
    expect(inCidrs('255.255.255.254', ['255.255.255.255/32'])).toBe(false);
    expect(inCidrs('::1', ['::1/128'])).toBe(true);
    expect(inCidrs('::2', ['::1/128'])).toBe(false);
    expect(inCidrs('2001:db8::1', ['::/0'])).toBe(true);
  });
  it('an unparsable stored entry throws even for an unknown peer (the caller fails closed), never matches silently', () => {
    for (const bad of [['not-a-cidr'], ['10.0.0.0/33'], ['::/129'], ['10.0.0.0'], ['198.51.100.0/24', 'nope/8']]) {
      expect(() => inCidrs('10.1.2.3', bad), bad.join()).toThrow();
      expect(() => inCidrs('unknown', bad), bad.join()).toThrow();
    }
  });
  it('TRUST_PROXY parsing is unchanged: a mapped entry with an IPv6 prefix is still rejected', () => {
    expect(() => trustList(['::ffff:127.0.0.1/128'])).toThrow(/TRUST_PROXY/);
    expect(resolvePeer('127.0.0.1', '203.0.113.7', trustList(['::ffff:127.0.0.1']))).toBe('203.0.113.7');
  });
});

describe('canonicalCidr (contract Cidr text for internal ranges)', () => {
  it('turns PostgreSQL text into lowercase canonical text: IPv6 in compressed hex, IPv4 unchanged', () => {
    const cases: [string, string][] = [
      ['::ffff:10.0.0.0/104', '::ffff:a00:0/104'], ['::10.0.0.0/104', '::a00:0/104'],
      ['::ffff:255.255.255.255/128', '::ffff:ffff:ffff/128'], ['::ffff:0.0.0.0/96', '::ffff:0:0/96'],
      ['::ffff:192.0.2.0/120', '::ffff:c000:200/120'], ['2001:0db8:0:0:0:0:0:0/128', '2001:db8::/128'],
      ['1:0:0:2:0:0:0:3/128', '1:0:0:2::3/128'], ['::/0', '::/0'], ['::1/128', '::1/128'], ['fe80::/10', 'fe80::/10'],
      ['10.0.0.0/8', '10.0.0.0/8'], ['0.0.0.0/0', '0.0.0.0/0'], ['255.255.255.255/32', '255.255.255.255/32'],
    ];
    for (const [pg, want] of cases) expect(canonicalCidr(pg), pg).toBe(want);
  });
  it('returns null for text that is not a CIDR with an in-range prefix', () => {
    for (const bad of ['not-a-cidr', '10.0.0.0', '10.0.0.0/33', '::/129', '10.0.0.0/-1', '10.0.0.0/8/8', '']) expect(canonicalCidr(bad), bad).toBeNull();
  });
});
