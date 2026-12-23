// Redacting application logger (§2.4, §18.6). Logs carry event names and ids only; it is not the audit log.
import type { Clock, Logger } from '../../contracts/platform.ts';

/** Any key matching this is redacted (§2.4). */
export const REDACT_KEY = /phone|ci|name|pin|otp|code|token|secret|amount|income|text/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPAQUE_ID = /^(req|apl)_[0-9A-Z]{26}$/;
const DIGIT_RUN = /\d{7,}/g;
const MAX_STRING = 200;
const MAX_DEPTH = 4;

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LogRecord {
  at: string; level: LogLevel; event: string;
  ids?: Record<string, unknown>;
  err?: { name: string; code?: string; message?: string; stack?: string };
}
export interface LogSink { write(r: LogRecord): void }

export const REDACTED = '[redacted]';

function isOpaqueId(v: unknown): boolean {
  return typeof v === 'string' && (UUID.test(v) || OPAQUE_ID.test(v));
}

/** Masks long digit runs (CI, phone, account numbers) and truncates long strings. */
export function scrubString(s: string): string {
  if (isOpaqueId(s)) return s;
  const masked = s.replace(DIGIT_RUN, (m) => '#'.repeat(Math.min(m.length, 12)));
  return masked.length > MAX_STRING ? `${masked.slice(0, MAX_STRING)}…` : masked;
}

/** Deep copy with redaction: sensitive keys, long digit runs, bytes and excessive depth. */
export function redact(value: unknown, depth = 0, key?: string): unknown {
  if (key !== undefined && REDACT_KEY.test(key) && !isOpaqueId(value) && value !== null && value !== undefined) return REDACTED;
  if (value === null || value === undefined || typeof value === 'boolean') return value;
  if (typeof value === 'number' || typeof value === 'bigint') return typeof value === 'bigint' ? value.toString() : value;
  if (typeof value === 'string') return scrubString(value);
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : 'Invalid Date';
  if (value instanceof Uint8Array) return `[bytes:${value.length}]`;
  if (depth >= MAX_DEPTH) return '[depth]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redact(v, depth + 1, k);
    return out;
  }
  return `[${typeof value}]`;
}

function describeError(err: unknown, includeStack: boolean): LogRecord['err'] {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    return {
      name: err.name,
      ...(typeof code === 'string' ? { code } : {}),
      message: scrubString(err.message).slice(0, 300),
      ...(includeStack && err.stack ? { stack: err.stack.split('\n').slice(0, 8).join('\n') } : {}),
    };
  }
  return { name: typeof err, message: scrubString(String(err)).slice(0, 300) };
}

/** JSON lines on stdout (stderr for warn/error). */
export const stdoutSink: LogSink = {
  write(r) {
    (r.level === 'warn' || r.level === 'error' ? process.stderr : process.stdout).write(`${JSON.stringify(r)}\n`);
  },
};

/** In-memory sink for tests. */
export function memorySink(): LogSink & { readonly records: LogRecord[]; clear(): void } {
  const records: LogRecord[] = [];
  return { records, write: (r) => { records.push(r); }, clear: () => { records.length = 0; } };
}

export interface PlatformLogger extends Logger {
  /** Logger whose records always include `base` ids (e.g. { module: 'consent' }). */
  child(base: Readonly<Record<string, unknown>>): PlatformLogger;
}

export interface LoggerOptions {
  level?: LogLevel;
  sink?: LogSink;
  clock?: Clock;
  /** Include stack traces (dev and test only; never in staging or pilot). */
  includeStacks?: boolean;
  base?: Readonly<Record<string, unknown>>;
}

export function createLogger(opts: LoggerOptions = {}): PlatformLogger {
  const min = LEVELS[opts.level ?? 'info'];
  const sink = opts.sink ?? stdoutSink;
  const base = opts.base ?? {};
  const emit = (level: LogLevel, event: string, ids?: Readonly<Record<string, unknown>>, err?: unknown): void => {
    if (LEVELS[level] < min) return;
    const merged = { ...base, ...(ids ?? {}) };
    const rec: LogRecord = { at: (opts.clock?.now() ?? new Date()).toISOString(), level, event: scrubString(event) };
    if (Object.keys(merged).length > 0) rec.ids = redact(merged) as Record<string, unknown>;
    if (err !== undefined) rec.err = describeError(err, opts.includeStacks === true);
    try { sink.write(rec); } catch { /* logging never breaks a request */ }
  };
  return {
    debug: (e, ids) => emit('debug', e, ids),
    info: (e, ids) => emit('info', e, ids),
    warn: (e, ids) => emit('warn', e, ids),
    error: (e, ids, err) => emit('error', e, ids, err),
    child: (more) => createLogger({ ...opts, base: { ...base, ...more } }),
  };
}

/** A logger that drops everything (tests that do not inspect logs). */
export const nullLogger: PlatformLogger = createLogger({ sink: { write: () => {} } });
