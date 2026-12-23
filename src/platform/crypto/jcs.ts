// Canonical JSON (§5.8): RFC 8785 restricted to objects, arrays, strings, safe integers, booleans and null.
// Dates serialize as RFC 3339 UTC with milliseconds; bytes as base64url strings. Floats throw.
import { NonCanonicalNumberError } from '../../contracts/errors.ts';

function ser(v: unknown, path: string): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'boolean':
      return v ? 'true' : 'false';
    case 'number':
      if (!Number.isSafeInteger(v)) throw new NonCanonicalNumberError(path);
      return Object.is(v, -0) ? '0' : String(v);
    case 'string':
      if (!v.isWellFormed()) throw new TypeError(`jcs: lone surrogate at ${path}`);
      return JSON.stringify(v);
    case 'bigint':
      throw new NonCanonicalNumberError(path);
    case 'object': {
      if (v instanceof Date) {
        if (!Number.isFinite(v.getTime())) throw new TypeError(`jcs: invalid date at ${path}`);
        return JSON.stringify(v.toISOString());
      }
      if (v instanceof Uint8Array) return JSON.stringify(Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64url'));
      if (Array.isArray(v)) {
        return `[${v.map((x: unknown, i) => {
          if (x === undefined) throw new TypeError(`jcs: undefined at ${path}[${i}]`);
          return ser(x, `${path}[${i}]`);
        }).join(',')}]`;
      }
      const proto = Object.getPrototypeOf(v) as unknown;
      if (proto !== Object.prototype && proto !== null) throw new TypeError(`jcs: unsupported object at ${path}`);
      const rec = v as Record<string, unknown>;
      const keys = Object.keys(rec).filter((k) => rec[k] !== undefined).sort();   // UTF-16 code unit order
      return `{${keys.map((k) => {
        if (!k.isWellFormed()) throw new TypeError(`jcs: lone surrogate in key at ${path}`);
        return `${JSON.stringify(k)}:${ser(rec[k], `${path}.${k}`)}`;
      }).join(',')}}`;
    }
    default:
      throw new TypeError(`jcs: unsupported ${typeof v} at ${path}`);
  }
}

/** Canonical JSON text. Object properties whose value is `undefined` are omitted. */
export function canonicalize(value: unknown): string {
  return ser(value, '$');
}

/** Canonical JSON as UTF-8 bytes (what gets hashed and signed). */
export function jcs(value: unknown): Buffer {
  return Buffer.from(canonicalize(value), 'utf8');
}
