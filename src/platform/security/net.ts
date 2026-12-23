// IP helpers (§8.6, §19.6, §19.9): canonical addresses, CIDR matching, the client address behind an optional trusted
// proxy (X-Forwarded-For is ignored unless TRUST_PROXY_CIDRS is set), and the private/loopback test used by the
// webhook SSRF guard.
import { isIP } from 'node:net';

/** Lowercase, zone id removed, IPv4-mapped IPv6 (::ffff:a.b.c.d) turned into plain IPv4. Null when not an IP. */
export function canonicalIp(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let ip = raw.trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const pct = ip.indexOf('%');
  if (pct >= 0) ip = ip.slice(0, pct);
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (mapped) ip = mapped[1] as string;
  return isIP(ip) ? ip : null;
}

/** 4 or 16 bytes for an address, else null. */
export function ipToBytes(raw: string): Buffer | null {
  const ip = canonicalIp(raw);
  if (!ip) return null;
  if (isIP(ip) === 4) return Buffer.from(ip.split('.').map(Number));
  const [head = '', tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  // an embedded IPv4 tail (e.g. 64:ff9b::1.2.3.4) counts as two groups
  const expand = (g: string[]): string[] => g.flatMap((x) => {
    if (!x.includes('.')) return [x];
    const b = x.split('.').map(Number);
    return [(((b[0] ?? 0) << 8) | (b[1] ?? 0)).toString(16), (((b[2] ?? 0) << 8) | (b[3] ?? 0)).toString(16)];
  });
  const hh = expand(h);
  const tt = expand(t);
  const groups = ip.includes('::') ? [...hh, ...new Array<string>(8 - hh.length - tt.length).fill('0'), ...tt] : hh;
  if (groups.length !== 8) return null;
  const out = Buffer.alloc(16);
  groups.forEach((g, i) => out.writeUInt16BE(Number.parseInt(g || '0', 16), i * 2));
  return out;
}

/** True when `ip` lies inside `cidr` (IPv4 or IPv6; an IPv4-mapped address matches IPv4 ranges). */
export function ipInCidr(ip: string, cidr: string): boolean {
  const slash = cidr.indexOf('/');
  const base = ipToBytes(slash < 0 ? cidr : cidr.slice(0, slash));
  const addr = ipToBytes(ip);
  if (!base || !addr || base.length !== addr.length) return false;
  const bits = slash < 0 ? base.length * 8 : Number(cidr.slice(slash + 1));
  if (!Number.isInteger(bits) || bits < 0 || bits > base.length * 8) return false;
  const full = Math.floor(bits / 8);
  if (!addr.subarray(0, full).equals(base.subarray(0, full))) return false;
  const rest = bits % 8;
  if (rest === 0) return true;
  const mask = (0xff << (8 - rest)) & 0xff;
  return ((addr[full] as number) & mask) === ((base[full] as number) & mask);
}

export const ipInAny = (ip: string, cidrs: readonly string[]): boolean => cidrs.some((c) => ipInCidr(ip, c));

/**
 * The client address: the socket peer, or - only when the peer is a trusted proxy (TRUST_PROXY_CIDRS) - the
 * right-most X-Forwarded-For entry that is not itself a trusted proxy (§8.6).
 */
export function clientIp(remote: string | undefined, forwardedFor: string | undefined, trustProxyCidrs: readonly string[]): string {
  const peer = canonicalIp(remote) ?? '0.0.0.0';
  if (!forwardedFor || trustProxyCidrs.length === 0 || !ipInAny(peer, trustProxyCidrs)) return peer;
  const hops = forwardedFor.split(',').map((s) => canonicalIp(s)).filter((s): s is string => s !== null);
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i] as string;
    if (!ipInAny(hop, trustProxyCidrs)) return hop;
  }
  return peer;
}

const NON_PUBLIC = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '224.0.0.0/4', '240.0.0.0/4', '::/128', '::1/128', 'fc00::/7', 'fe80::/10', 'ff00::/8',
];

/** Private, loopback, link-local, multicast or reserved (SSRF guard, §19.9). */
export function isNonPublicIp(ip: string): boolean {
  return ipInAny(ip, NON_PUBLIC);
}

export const isLoopbackIp = (ip: string): boolean => ipInAny(ip, ['127.0.0.0/8', '::1/128']);
