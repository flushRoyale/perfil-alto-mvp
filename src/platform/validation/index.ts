// Input validation (§19.4): small, strict, dependency-free schema builders. Every route declares
// params/query/body schemas built from `v`. Errors never echo the rejected value.
import { AppError } from '../../contracts/errors.ts';
import type { IsoDate, Money, Uuid, YearMonth } from '../../contracts/primitives.ts';
import { isIsoDate } from '../clock/index.ts';
import { formatCode4x4, isCrockford, normalizeCrockford } from '../ids/crockford.ts';

export * from './words.ts';

export interface Issue { readonly path: string; readonly code: IssueCode }
export type IssueCode =
  | 'required' | 'type' | 'too_short' | 'too_long' | 'pattern' | 'enum' | 'not_integer' | 'too_small' | 'too_big'
  | 'format' | 'unknown_key' | 'too_many_items' | 'too_few_items' | 'too_deep';

/** 400 with field paths and issue codes only (pages map codes to copy; values are never echoed). */
export class ValidationError extends AppError {
  constructor(readonly issues: readonly Issue[]) {
    super('validation.failed', 400, 'err.validation.failed', { issues: issues.length });
    this.name = 'ValidationError';
  }
}

const INVALID: unique symbol = Symbol('invalid');
type Invalid = typeof INVALID;

export interface Schema<T> {
  readonly kind: string;
  /** Returns the parsed value or throws ValidationError. */
  parse(input: unknown): T;
  safeParse(input: unknown): { ok: true; value: T } | { ok: false; issues: readonly Issue[] };
  /** @internal */
  run(input: unknown, path: string, issues: Issue[]): T | Invalid;
}
export interface OptionalSchema<T> extends Schema<T | undefined> { readonly optional: true }
export type Infer<S> = S extends Schema<infer T> ? T : never;

function schema<T>(kind: string, run: (input: unknown, path: string, issues: Issue[]) => T | Invalid): Schema<T> {
  return {
    kind,
    run,
    safeParse(input) {
      const issues: Issue[] = [];
      const value = run(input, '', issues);
      return value === INVALID || issues.length > 0 ? { ok: false, issues } : { ok: true, value };
    },
    parse(input) {
      const r = this.safeParse(input);
      if (!r.ok) throw new ValidationError(r.issues);
      return r.value;
    },
  };
}

const fail = (issues: Issue[], path: string, code: IssueCode): Invalid => { issues.push({ path: path || '$', code }); return INVALID; };
const join = (path: string, key: string | number): string => (path ? `${path}.${key}` : String(key));

// ── strings ──────────────────────────────────────────────────────────────────────────────────────
// C0/C1 controls (newline handled separately), bidi overrides/isolates and zero-width characters.
const CONTROL = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F​-‏‪-‮⁦-⁩﻿]/g;

/** NFC-normalizes, strips control characters; newlines survive only when `multiline` (CRLF → LF). */
export function sanitizeText(s: string, multiline = false): string {
  let t = s.normalize('NFC').replace(/\r\n?/g, '\n').replace(CONTROL, '');
  if (!multiline) t = t.replace(/\n/g, ' ');
  return t;
}

export interface StringOpts { min?: number; max?: number; pattern?: RegExp; trim?: boolean }

function stringSchema(kind: string, multiline: boolean, defMax: number, o: StringOpts): Schema<string> {
  const min = o.min ?? 1;
  const max = o.max ?? defMax;
  if (max > 100_000 || min > max) throw new RangeError(`${kind}: bad bounds`);
  return schema(kind, (input, path, issues) => {
    if (input === undefined || input === null) return fail(issues, path, 'required');
    if (typeof input !== 'string') return fail(issues, path, 'type');
    if (input.length > max * 4 + 16) return fail(issues, path, 'too_long');            // cheap pre-check
    let s = sanitizeText(input, multiline);
    if (o.trim !== false) s = s.trim();
    if (s.length < min) return fail(issues, path, s.length === 0 ? 'required' : 'too_short');
    if (s.length > max) return fail(issues, path, 'too_long');
    if (o.pattern && !o.pattern.test(s)) return fail(issues, path, 'pattern');
    return s;
  });
}

// ── objects ──────────────────────────────────────────────────────────────────────────────────────
type Shape = Readonly<Record<string, Schema<unknown>>>;
type OptionalKeys<S extends Shape> = { [K in keyof S]: S[K] extends OptionalSchema<unknown> ? K : never }[keyof S];
type Simplify<T> = { [K in keyof T]: T[K] } & {};
export type ObjectOut<S extends Shape> = Simplify<
  { [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]> } & { [K in OptionalKeys<S>]?: Exclude<Infer<S[K]>, undefined> }
>;

const MONEY_MAX_CENTAVOS = 1_000_000_000;                                    // Bs 10 000 000

/** Parses Bolivian money input: 'Bs 1.250,50', '1250', '1.250', '12,5' or '12.50' → { centavos }. */
export function parseMoneyEs(raw: string): Money | null {
  const s = raw.trim().replace(/^bs\.?/i, '').replace(/\s/g, '');
  if (!/^[0-9.,]+$/.test(s)) return null;
  let intPart: string;
  let dec = '';
  const groups = /^\d{1,3}(\.\d{3})+$/;
  if (s.includes(',')) {
    const parts = s.split(',');
    if (parts.length !== 2) return null;
    [intPart, dec] = parts as [string, string];
    if (!/^\d{1,2}$/.test(dec)) return null;
    if (!/^\d+$/.test(intPart) && !groups.test(intPart)) return null;
  } else if (/^\d+$/.test(s) || groups.test(s)) {
    intPart = s;
  } else if (/^\d+\.\d{1,2}$/.test(s)) {
    [intPart, dec] = s.split('.') as [string, string];
  } else {
    return null;
  }
  const bs = Number(intPart.replace(/\./g, ''));
  const centavos = bs * 100 + Number(dec.padEnd(2, '0') || '0');
  if (!Number.isSafeInteger(centavos) || centavos > MONEY_MAX_CENTAVOS) return null;
  return { centavos };
}

/** Normalizes a Bolivian mobile number to E.164 (+591 6/7 + 7 digits), else null. */
export function normalizePhoneBo(raw: string): string | null {
  const s = raw.replace(/[\s\-().]/g, '');
  const m = /^(?:\+?591)?([67]\d{7})$/.exec(s);
  return m ? `+591${m[1]}` : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EMAIL_RE = /^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

function optional<T>(inner: Schema<T>): OptionalSchema<T> {
  const s = schema<T | undefined>(`optional(${inner.kind})`, (input, path, issues) =>
    input === undefined || input === null || input === '' ? undefined : inner.run(input, path, issues));
  return Object.assign(s, { optional: true as const });
}

export const v = {
  /** Strict object: unknown keys are rejected. `v.optional` fields may be missing, null or ''. */
  object<S extends Shape>(shape: S): Schema<ObjectOut<S>> {
    return schema('object', (input, path, issues) => {
      if (typeof input !== 'object' || input === null || Array.isArray(input)) return fail(issues, path, 'type');
      const rec = input as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      let bad = false;
      for (const k of Object.keys(rec)) if (!Object.hasOwn(shape, k)) { fail(issues, join(path, k), 'unknown_key'); bad = true; }
      for (const [k, s] of Object.entries(shape)) {
        const r = s.run(Object.hasOwn(rec, k) ? rec[k] : undefined, join(path, k), issues);
        if (r === INVALID) bad = true;
        else if (r !== undefined) out[k] = r;
      }
      return bad ? INVALID : (out as ObjectOut<S>);
    });
  },
  /** Single-line text: NFC, controls stripped, trimmed; min 1 / max 200 unless given. */
  string(o: StringOpts = {}): Schema<string> { return stringSchema('string', false, 200, o); },
  /** Multi-line text (newlines kept): min 1 / max 1 000 unless given. */
  longText(o: StringOpts = {}): Schema<string> { return stringSchema('longText', true, 1000, o); },
  enumOf<const T extends readonly string[]>(values: T): Schema<T[number]> {
    return schema('enum', (input, path, issues) =>
      typeof input === 'string' && (values as readonly string[]).includes(input) ? (input as T[number]) : fail(issues, path, input === undefined ? 'required' : 'enum'));
  },
  literal<const T extends string | number | boolean>(value: T): Schema<T> {
    return schema('literal', (input, path, issues) => (input === value ? value : fail(issues, path, input === undefined ? 'required' : 'enum')));
  },
  /** Integer (number, or digit string from a form) within [min, max]. */
  int(o: { min: number; max: number }): Schema<number> {
    return schema('int', (input, path, issues) => {
      let n: number;
      if (typeof input === 'number') n = input;
      else if (typeof input === 'string' && /^-?\d{1,15}$/.test(input.trim())) n = Number(input.trim());
      else return fail(issues, path, input === undefined || input === '' ? 'required' : 'type');
      if (!Number.isSafeInteger(n)) return fail(issues, path, 'not_integer');
      if (n < o.min) return fail(issues, path, 'too_small');
      if (n > o.max) return fail(issues, path, 'too_big');
      return n;
    });
  },
  boolean(): Schema<boolean> {
    return schema('boolean', (input, path, issues) => {
      if (input === true || input === 'true' || input === 'on' || input === '1') return true;
      if (input === false || input === 'false' || input === '0') return false;
      return fail(issues, path, input === undefined ? 'required' : 'type');
    });
  },
  /** Bolivian money text → { centavos } (integer), 0 – Bs 10 000 000. */
  money(): Schema<Money> {
    return schema('money', (input, path, issues) => {
      if (typeof input !== 'string' || input.trim() === '') return fail(issues, path, input === undefined || input === '' ? 'required' : 'type');
      if (input.length > 32) return fail(issues, path, 'too_long');
      return parseMoneyEs(input) ?? fail(issues, path, 'format');
    });
  },
  /** Bolivian mobile → E.164 '+5917xxxxxxx'. */
  phoneBo(): Schema<string> {
    return schema('phoneBo', (input, path, issues) => {
      if (typeof input !== 'string' || input.trim() === '') return fail(issues, path, input === undefined || input === '' ? 'required' : 'type');
      if (input.length > 32) return fail(issues, path, 'too_long');
      return normalizePhoneBo(input) ?? fail(issues, path, 'format');
    });
  },
  /** Crockford base32 of exactly `len` characters, normalized (uppercase, O→0, I/L→1, no hyphens). */
  crockford(len: number): Schema<string> {
    return schema('crockford', (input, path, issues) => {
      if (typeof input !== 'string' || input.trim() === '') return fail(issues, path, input === undefined || input === '' ? 'required' : 'type');
      if (input.length > len * 2 + 8) return fail(issues, path, 'too_long');
      const c = normalizeCrockford(input);
      return isCrockford(c, len) ? c : fail(issues, path, 'format');
    });
  },
  /** Share code → canonical 'XXXX-XXXX'. */
  shareCode(): Schema<string> {
    const inner = v.crockford(8);
    return schema('shareCode', (input, path, issues) => {
      const c = inner.run(input, path, issues);
      return c === INVALID ? INVALID : formatCode4x4(c);
    });
  },
  date(): Schema<IsoDate> {
    return schema('date', (input, path, issues) =>
      typeof input === 'string' && isIsoDate(input.trim()) ? (input.trim() as IsoDate) : fail(issues, path, input === undefined || input === '' ? 'required' : 'format'));
  },
  month(): Schema<YearMonth> {
    return schema('month', (input, path, issues) =>
      typeof input === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(input.trim()) ? (input.trim() as YearMonth) : fail(issues, path, input === undefined || input === '' ? 'required' : 'format'));
  },
  uuid(): Schema<Uuid> {
    return schema('uuid', (input, path, issues) => {
      if (typeof input !== 'string') return fail(issues, path, input === undefined ? 'required' : 'type');
      const s = input.trim().toLowerCase();
      return UUID_RE.test(s) ? (s as Uuid) : fail(issues, path, s === '' ? 'required' : 'format');
    });
  },
  email(): Schema<string> {
    return schema('email', (input, path, issues) => {
      if (typeof input !== 'string' || input.trim() === '') return fail(issues, path, input === undefined || input === '' ? 'required' : 'type');
      const s = input.trim().toLowerCase();
      return s.length <= 254 && EMAIL_RE.test(s) ? s : fail(issues, path, 'format');
    });
  },
  /** Same-origin relative path for `next=` (no open redirects): starts with one '/', matches `re`. */
  relativePath(re: RegExp): Schema<string> {
    return schema('relativePath', (input, path, issues) => {
      if (typeof input !== 'string' || input === '') return fail(issues, path, input === undefined || input === '' ? 'required' : 'type');
      if (input.length > 512) return fail(issues, path, 'too_long');
      if (!input.startsWith('/') || input.startsWith('//') || input.startsWith('/\\') || /[\u0000-\u001F\u007F\\]/.test(input) || input.includes('..')) {
        return fail(issues, path, 'format');
      }
      return re.test(input) ? input : fail(issues, path, 'pattern');
    });
  },
  array<T>(item: Schema<T>, o: { min?: number; max?: number } = {}): Schema<T[]> {
    const max = o.max ?? 1000;
    return schema('array', (input, path, issues) => {
      if (!Array.isArray(input)) return fail(issues, path, input === undefined ? 'required' : 'type');
      if (input.length > max) return fail(issues, path, 'too_many_items');
      if (input.length < (o.min ?? 0)) return fail(issues, path, 'too_few_items');
      const out: T[] = [];
      let bad = false;
      input.forEach((x, i) => { const r = item.run(x, join(path, i), issues); if (r === INVALID) bad = true; else out.push(r); });
      return bad ? INVALID : out;
    });
  },
  /** Field may be missing, null or '' (empty form input) → undefined. */
  optional,
} as const;

/** JSON body limits (§19.4): depth ≤ 10, arrays ≤ 1 000 items. Throws ValidationError. */
export function checkJsonLimits(value: unknown, o: { maxDepth?: number; maxArray?: number } = {}): void {
  const maxDepth = o.maxDepth ?? 10;
  const maxArray = o.maxArray ?? 1000;
  const walk = (x: unknown, depth: number, path: string): void => {
    if (typeof x !== 'object' || x === null) return;
    if (depth > maxDepth) throw new ValidationError([{ path: path || '$', code: 'too_deep' }]);
    if (Array.isArray(x)) {
      if (x.length > maxArray) throw new ValidationError([{ path: path || '$', code: 'too_many_items' }]);
      x.forEach((y, i) => walk(y, depth + 1, join(path, i)));
    } else {
      for (const [k, y] of Object.entries(x as Record<string, unknown>)) walk(y, depth + 1, join(path, k));
    }
  };
  walk(value, 1, '');
}
