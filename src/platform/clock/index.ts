// Clocks (§2.1 clock/, §21.1): system and fake, both on the America/La_Paz calendar (UTC-4, no DST).
import type { Clock } from '../../contracts/platform.ts';
import type { IsoDate, YearMonth } from '../../contracts/primitives.ts';

/** America/La_Paz is UTC-4 all year (Bolivia has no daylight saving time). */
export const LA_PAZ_OFFSET_MS = -4 * 60 * 60 * 1000;
export const LA_PAZ_TZ = 'America/La_Paz';

export interface TimerHandle { cancel(): void }
/** Timer abstraction so the fake clock can drive timeouts (transaction watchdog, schedulers) in tests. */
export interface TimerSource { setTimer(fn: () => void, ms: number): TimerHandle }
export interface PlatformClock extends Clock, TimerSource {}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

export interface LaPazParts { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number /* 0 = Sunday */ }

/** Wall-clock parts of an instant in La Paz. */
export function laPazParts(d: Date): LaPazParts {
  const t = new Date(d.getTime() + LA_PAZ_OFFSET_MS);
  return {
    year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate(),
    hour: t.getUTCHours(), minute: t.getUTCMinutes(), second: t.getUTCSeconds(), weekday: t.getUTCDay(),
  };
}

/** Calendar date (YYYY-MM-DD) of an instant in La Paz. */
export function laPazDate(d: Date): IsoDate {
  const p = laPazParts(d);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}` as IsoDate;
}

/** Calendar month (YYYY-MM) of an instant in La Paz. */
export function laPazYearMonth(d: Date): YearMonth {
  const p = laPazParts(d);
  return `${pad(p.year, 4)}-${pad(p.month)}` as YearMonth;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar date in YYYY-MM-DD form. */
export function isIsoDate(s: string): s is IsoDate {
  const m = ISO_DATE.exec(s);
  if (!m) return false;
  const [y, mo, da] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, da));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === da;
}

/** The UTC instant of 00:00 in La Paz on `date`. */
export function laPazStartOfDay(date: IsoDate): Date {
  if (!isIsoDate(date)) throw new RangeError(`not an ISO date: ${date}`);
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) - LA_PAZ_OFFSET_MS);
}

/** Adds calendar days to an ISO date. */
export function addDays(date: IsoDate, n: number): IsoDate {
  const start = laPazStartOfDay(date);
  return laPazDate(new Date(start.getTime() + n * 86_400_000 + 12 * 3_600_000));
}

const DURATION = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/;
const UNIT_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** Parses '500ms' | '30s' | '15m' | '24h' | '90d' (or a number of ms). */
export function parseDuration(d: string | number): number {
  if (typeof d === 'number') {
    if (!Number.isFinite(d) || d < 0) throw new RangeError(`bad duration: ${d}`);
    return d;
  }
  const m = DURATION.exec(d.trim());
  if (!m) throw new RangeError(`bad duration: ${d}`);
  return Math.round(Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS]);
}

/** Real time. Timers are unref'd so they never keep the process alive. */
export class SystemClock implements PlatformClock {
  now(): Date { return new Date(); }
  today(): IsoDate { return laPazDate(this.now()); }
  setTimer(fn: () => void, ms: number): TimerHandle {
    const h = setTimeout(fn, ms);
    h.unref?.();
    return { cancel: () => clearTimeout(h) };
  }
}

export const systemClock: PlatformClock = new SystemClock();

/** A clock that can be moved forward (devtools /reloj in dev; FakeClock in tests). */
export interface AdjustableClock { advance(d: string | number): void }
export const isAdjustableClock = (c: unknown): c is PlatformClock & AdjustableClock =>
  typeof (c as Partial<AdjustableClock> | null)?.advance === 'function';

/**
 * System time plus a forward-only offset (§22.6 devtools "moves the app clock"; dev only, the boot never builds it in
 * staging or pilot). Every transaction gets the `now` claim from this clock, so SQL app_now() follows it. The offset
 * never goes back (ledgers and UUIDv7 order assume time moves forward); `onChange` persists it across restarts.
 */
export class OffsetClock extends SystemClock implements AdjustableClock {
  #offsetMs: number;
  readonly #onChange: ((offsetMs: number) => void) | undefined;
  constructor(o: { offsetMs?: number; onChange?: (offsetMs: number) => void } = {}) {
    super();
    this.#offsetMs = Math.max(0, Math.trunc(o.offsetMs ?? 0));
    this.#onChange = o.onChange;
  }
  override now(): Date { return new Date(Date.now() + this.#offsetMs); }
  offsetMs(): number { return this.#offsetMs; }
  advance(d: string | number): void {
    const ms = parseDuration(d);
    if (ms <= 0) return;
    this.#offsetMs += ms;
    this.#onChange?.(this.#offsetMs);
  }
}

interface FakeTimer { id: number; due: number; fn: () => void }

/**
 * Deterministic clock for tests (§21.1): time moves only through set()/advance().
 * Timers registered with setTimer() fire synchronously, in due order, when time passes their due instant.
 */
export class FakeClock implements PlatformClock {
  #t: number;
  #timers: FakeTimer[] = [];
  #nextId = 1;

  constructor(start: string | Date = '2026-10-12T14:00:00.000Z') {
    this.#t = FakeClock.#parse(start);
  }

  static #parse(v: string | Date): number {
    const t = typeof v === 'string' ? Date.parse(v) : v.getTime();
    if (!Number.isFinite(t)) throw new RangeError(`bad instant: ${String(v)}`);
    return t;
  }

  now(): Date { return new Date(this.#t); }
  today(): IsoDate { return laPazDate(this.now()); }

  /** Jumps to an instant (may go backwards; timers fire only when moving forward). */
  set(iso: string | Date): void {
    const t = FakeClock.#parse(iso);
    if (t > this.#t) this.#runUntil(t);
    this.#t = t;
  }

  /** Moves forward by a duration ('24h', '15m', ms number). */
  advance(d: string | number): void {
    this.#runUntil(this.#t + parseDuration(d));
  }

  setTimer(fn: () => void, ms: number): TimerHandle {
    const timer: FakeTimer = { id: this.#nextId++, due: this.#t + Math.max(0, ms), fn };
    this.#timers.push(timer);
    return { cancel: () => { this.#timers = this.#timers.filter((x) => x !== timer); } };
  }

  /** Number of timers not yet fired (tests). */
  pendingTimers(): number { return this.#timers.length; }

  #runUntil(target: number): void {
    for (;;) {
      const due = this.#timers.filter((x) => x.due <= target).sort((a, b) => a.due - b.due || a.id - b.id)[0];
      if (!due) break;
      this.#timers = this.#timers.filter((x) => x !== due);
      if (due.due > this.#t) this.#t = due.due;
      due.fn();
    }
    this.#t = target;
  }
}
