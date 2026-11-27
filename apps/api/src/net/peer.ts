// Peer address (V-11ip, ADR-008): socket address from getConnInfo; X-Forwarded-For only behind TRUST_PROXY,
// read right to left, first untrusted hop wins. Used in memory only (rate-limit HMAC key, internal-range check).
import { BlockList, isIP } from 'node:net';

export function normalizeIp(a: string): string | null {
  let s = a.trim();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(s);
  if (mapped) s = mapped[1]!;
  return isIP(s) ? s : null;
}

const family = (ip: string) => (isIP(ip) === 6 ? 'ipv6' : 'ipv4');

function blockList(cidrs: readonly string[], label: string): BlockList {
  const bl = new BlockList();
  for (const raw of cidrs) {
    const [addr, bits] = raw.trim().split('/');
    const ip = addr ? normalizeIp(addr) : null;
    const prefix = bits === undefined ? undefined : Number(bits);
    const max = ip && isIP(ip) === 6 ? 128 : 32;
    if (!ip || (prefix !== undefined && !(Number.isInteger(prefix) && prefix >= 0 && prefix <= max))) {
      throw new Error(`${label}: invalid CIDR entry "${raw}"`);
    }
    if (prefix === undefined) bl.addAddress(ip, family(ip));
    else bl.addSubnet(ip, prefix, family(ip));
  }
  return bl;
}

export const trustList = (cidrs: readonly string[]) => blockList(cidrs, 'TRUST_PROXY');

export function resolvePeer(socketAddr: string, xff: string | undefined, trust: BlockList): string {
  const sock = normalizeIp(socketAddr) ?? socketAddr;
  const trusted = (ip: string) => trust.check(ip, family(ip));
  if (!normalizeIp(sock) || !trusted(sock) || !xff || !xff.trim()) return sock;
  const hops = xff.split(',');
  let peer = sock;
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = normalizeIp(hops[i]!);
    if (hop === null) return sock;
    if (!trusted(hop)) return hop;
    peer = hop;
  }
  return peer;
}

// Internal ranges (BE-M2-CIDR01). Unlike TRUST_PROXY entries and peers, the network address keeps its raw family: a
// valid IPv4-mapped network such as ::ffff:a00:0/104 (printed by PostgreSQL as ::ffff:10.0.0.0/104) stays an IPv6 /104,
// which Node's BlockList matches against IPv4 peers. The prefix is required (contract Cidr).
export function parseRange(raw: string): { addr: string; prefix: number; fam: 'ipv4' | 'ipv6' } | null {
  const parts = raw.split('/');
  if (parts.length !== 2) return null;
  const [addr, bits] = parts as [string, string];
  const v = isIP(addr);
  if (!v || addr.includes('%') || !/^\d{1,3}$/.test(bits)) return null;
  const prefix = Number(bits);
  if (prefix > (v === 6 ? 128 : 32)) return null;
  return { addr, prefix, fam: v === 6 ? 'ipv6' : 'ipv4' };
}

// Contract Cidr text (lowercase canonical): IPv6 through the WHATWG URL serializer (compressed hex, no dotted
// tail), IPv4 as is. Null when the text is not a CIDR with an in-range prefix.
export function canonicalCidr(raw: string): string | null {
  const r = parseRange(raw);
  if (!r) return null;
  if (r.fam === 'ipv4') return `${r.addr}/${r.prefix}`;
  try {
    return `${new URL(`http://[${r.addr}]/`).hostname.slice(1, -1)}/${r.prefix}`;
  } catch {
    return null;
  }
}

// Throws when a stored entry cannot be parsed, also for an unknown peer, so the caller can fail closed. The error
// message never contains the entry.
export function inCidrs(ip: string, cidrs: readonly string[]): boolean {
  if (cidrs.length === 0) return false;
  const bl = new BlockList();
  for (const raw of cidrs) {
    const r = parseRange(raw);
    if (!r) throw new Error('internal_ranges: invalid CIDR entry');
    bl.addSubnet(r.addr, r.prefix, r.fam);
  }
  const n = normalizeIp(ip);
  return n ? bl.check(n, family(n)) : false;
}
