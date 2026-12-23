// 5-field cron expressions in America/La_Paz wall time (§3.5, JobSchedule { cron }): "m h dom mon dow".
// Fields accept '*', numbers, lists 'a,b', ranges 'a-b' and steps '*/n' / 'a-b/n'. dow 0-6 (0 = Sunday, 7 = Sunday).
// When both dom and dow are restricted, a day matches if EITHER matches (classic cron semantics).
import { LA_PAZ_OFFSET_MS, laPazParts } from '../clock/index.ts';

export interface CronSpec { minute: Set<number>; hour: Set<number>; dom: Set<number>; month: Set<number>; dow: Set<number>; domAny: boolean; dowAny: boolean }

export class CronError extends Error {
  constructor(expr: string, why: string) { super(`bad cron "${expr}": ${why}`); this.name = 'CronError'; }
}

function field(expr: string, text: string, min: number, max: number): { set: Set<number>; any: boolean } {
  const set = new Set<number>();
  const any = text === '*';
  for (const part of text.split(',')) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) throw new CronError(expr, `field "${text}"`);
    const step = m[4] ? Number(m[4]) : 1;
    let lo = min;
    let hi = max;
    if (m[1] !== '*') {
      lo = Number(m[2]);
      hi = m[3] !== undefined ? Number(m[3]) : (m[4] ? max : lo);
    }
    if (step < 1 || lo < min || hi > max || lo > hi) throw new CronError(expr, `range "${part}"`);
    for (let v = lo; v <= hi; v += step) set.add(v);
  }
  return { set, any };
}

export function parseCron(expr: string): CronSpec {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) throw new CronError(expr, 'needs 5 fields');
  const [mi, h, dom, mon, dow] = parts as [string, string, string, string, string];
  const d = field(expr, dow, 0, 7);
  if (d.set.has(7)) { d.set.delete(7); d.set.add(0); }
  const dm = field(expr, dom, 1, 31);
  return { minute: field(expr, mi, 0, 59).set, hour: field(expr, h, 0, 23).set, dom: dm.set, month: field(expr, mon, 1, 12).set, dow: d.set, domAny: dm.any, dowAny: d.any };
}

/** True when the La Paz wall-clock minute of `at` matches. */
export function cronMatches(spec: CronSpec, at: Date): boolean {
  const p = laPazParts(at);
  if (!spec.minute.has(p.minute) || !spec.hour.has(p.hour) || !spec.month.has(p.month)) return false;
  const domOk = spec.dom.has(p.day);
  const dowOk = spec.dow.has(p.weekday);
  if (spec.domAny && spec.dowAny) return true;
  if (spec.domAny) return dowOk;
  if (spec.dowAny) return domOk;
  return domOk || dowOk;
}

const MINUTE = 60_000;
const floorMinute = (t: number): number => Math.floor(t / MINUTE) * MINUTE;
const MAX_SCAN_MINUTES = 366 * 24 * 60;

/** The latest fire time at or before `at` (scans back up to a year), or null. */
export function prevFire(spec: CronSpec, at: Date): Date | null {
  let t = floorMinute(at.getTime());
  for (let i = 0; i <= MAX_SCAN_MINUTES; i++, t -= MINUTE) {
    // skip whole hours/days quickly when they cannot match
    const p = laPazParts(new Date(t));
    if (!spec.month.has(p.month) || !(spec.domAny && spec.dowAny ? true : cronDayOk(spec, p.day, p.weekday))) {
      const startOfDay = Date.UTC(p.year, p.month - 1, p.day) - LA_PAZ_OFFSET_MS;
      i += Math.floor((t - startOfDay) / MINUTE);
      t = startOfDay;
      continue;
    }
    if (!spec.hour.has(p.hour)) { const back = p.minute; i += back; t -= back * MINUTE; continue; }
    if (spec.minute.has(p.minute)) return new Date(t);
  }
  return null;
}

/** The first fire time strictly after `after` (scans forward up to a year), or null. */
export function nextFire(spec: CronSpec, after: Date): Date | null {
  let t = floorMinute(after.getTime()) + MINUTE;
  for (let i = 0; i <= MAX_SCAN_MINUTES; i++, t += MINUTE) {
    if (cronMatches(spec, new Date(t))) return new Date(t);
  }
  return null;
}

function cronDayOk(spec: CronSpec, day: number, weekday: number): boolean {
  const domOk = spec.dom.has(day);
  const dowOk = spec.dow.has(weekday);
  if (spec.domAny) return dowOk;
  if (spec.dowAny) return domOk;
  return domOk || dowOk;
}
