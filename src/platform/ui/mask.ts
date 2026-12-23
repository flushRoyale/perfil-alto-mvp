// Masked forms (§15.3): what support sees by default. Pure functions (also used by module support panels).
export function maskName(full: string): string {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '•••';
  const [first, ...rest] = parts;
  return [first, ...rest.map((p) => `${p.slice(0, 1).toUpperCase()}.`)].join(' ');
}

/** '9990012 LP' / {number:'9990012', expedition:'LP'} → '****012 LP'. */
export function maskCi(ci: string | { number: string; complement?: string | null; expedition?: string | null }): string {
  const o = typeof ci === 'string' ? (() => { const m = /^(\d+)(?:-(\w+))?\s*([A-Z]{2})?$/.exec(ci.trim()); return { number: m?.[1] ?? ci, expedition: m?.[3] ?? null }; })() : ci;
  const digits = o.number.replace(/\D/g, '');
  const tail = digits.slice(-3);
  return `****${tail}${o.expedition ? ` ${o.expedition}` : ''}`;
}

/** '+59170000001' → '+591 7••• ••01'. */
export function maskPhone(e164: string): string {
  const m = /^\+591(\d)(\d{5})(\d{2})$/.exec(e164.replace(/\s/g, ''));
  if (!m) return '•••';
  return `+591 ${m[1]}••• ••${m[3]}`;
}

export const maskAmount = (): string => 'Bs •••';

/** DOB → year only. */
export function maskDob(iso: string): string {
  return /^\d{4}/.test(iso) ? iso.slice(0, 4) : '••••';
}

export type MaskKind = 'name' | 'ci' | 'phone' | 'amount' | 'dob' | 'text';

export function maskValue(kind: MaskKind, value: string): string {
  switch (kind) {
    case 'name': return maskName(value);
    case 'ci': return maskCi(value);
    case 'phone': return maskPhone(value);
    case 'amount': return maskAmount();
    case 'dob': return maskDob(value);
    default: return '•••';
  }
}
