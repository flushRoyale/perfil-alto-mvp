// Blind-index and code normalizers (§5.4, §5.7). Normalization happens before every HMAC so the same
// person or code always yields the same index.
import { isIP } from 'node:net';
import { normalizePhoneBo } from '../validation/index.ts';
import { normalizeCrockford } from '../ids/crockford.ts';

const DEPARTMENT = /(LP|SC|CB|OR|PT|TJ|CH|BE|PD)$/;

/** CI: NFKC → uppercase → strip spaces, dots, hyphens → drop a trailing department code. "1234567-1B LP" → "12345671B". */
export function normalizeCi(raw: string): string {
  let s = raw.normalize('NFKC').toUpperCase().replace(/[\s.\-]/g, '');
  s = s.replace(DEPARTMENT, '');
  if (!/^E?\d{4,10}[0-9A-Z]{0,2}$/.test(s)) throw new RangeError('invalid CI');
  return s;
}

/** Phone: Bolivian mobile in E.164 (^\+591[67]\d{7}$). */
export function normalizePhone(raw: string): string {
  const p = normalizePhoneBo(raw);
  if (!p) throw new RangeError('invalid phone');
  return p;
}

/** Device: the raw 32-byte cookie secret (base64url in the cookie). */
export function normalizeDeviceSecret(raw: string | Uint8Array): Buffer {
  const b = typeof raw === 'string' ? Buffer.from(raw, 'base64url') : Buffer.from(raw);
  if (b.length !== 32) throw new RangeError('device secret must be 32 bytes');
  return b;
}

/** Payer name: accents removed, uppercase, single spaces. */
export function normalizePersonName(raw: string): string {
  return raw.normalize('NFKD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
}

/** Counterparty: issuer + ':' + (account digits | normalized payer name). Accepts "ISSUER:ref" or separate parts. */
export function normalizeCounterparty(issuerOrJoined: string, ref?: string): string {
  let issuer = issuerOrJoined;
  let r = ref;
  if (r === undefined) {
    const i = issuerOrJoined.indexOf(':');
    if (i < 0) throw new RangeError('counterparty must be "issuer:ref"');
    issuer = issuerOrJoined.slice(0, i);
    r = issuerOrJoined.slice(i + 1);
  }
  const iss = issuer.normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const digits = r.replace(/\D/g, '');
  const rest = digits.length >= 4 ? digits : normalizePersonName(r);
  if (!iss || !rest) throw new RangeError('invalid counterparty');
  return `${iss}:${rest}`;
}

/** IP prefix for same-day velocity checks: IPv4 /24, IPv6 /48 (IPv4-mapped IPv6 treated as IPv4). */
export function normalizeIpPrefix(raw: string): string {
  let ip = raw.trim().toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) ip = mapped[1] as string;
  const kind = isIP(ip);
  if (kind === 4) {
    const [a, b, c] = ip.split('.');
    return `${Number(a)}.${Number(b)}.${Number(c)}.0/24`;
  }
  if (kind === 6) {
    const [head = '', tail = ''] = ip.split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    const full = ip.includes('::') ? [...h, ...new Array<string>(8 - h.length - t.length).fill('0'), ...t] : h;
    const p = full.slice(0, 3).map((x) => Number.parseInt(x || '0', 16).toString(16));
    return `${p.join(':')}::/48`;
  }
  throw new RangeError('invalid IP');
}

/** Codes (OTP, share, request, support, complaint check): uppercase, no spaces/hyphens, O→0, I/L→1 (§5.7). */
export function normalizeCode(code: string): string {
  return normalizeCrockford(code);
}
