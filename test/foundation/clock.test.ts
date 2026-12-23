import { describe, expect, it } from 'vitest';
import { FakeClock, addDays, isIsoDate, laPazDate, laPazParts, laPazStartOfDay, laPazYearMonth, parseDuration } from '../../src/platform/clock/index.ts';
import type { IsoDate } from '../../src/contracts/primitives.ts';

describe('clock (La Paz calendar, UTC-4)', () => {
  it('maps instants to La Paz dates and parts', () => {
    expect(laPazDate(new Date('2026-10-12T14:00:00.000Z'))).toBe('2026-10-12');
    expect(laPazDate(new Date('2026-10-13T03:59:59.999Z'))).toBe('2026-10-12');   // 23:59 La Paz
    expect(laPazDate(new Date('2026-10-13T04:00:00.000Z'))).toBe('2026-10-13');
    expect(laPazParts(new Date('2026-10-12T14:32:00.000Z'))).toMatchObject({ hour: 10, minute: 32, weekday: 1 });
    expect(laPazYearMonth(new Date('2026-06-01T03:00:00.000Z'))).toBe('2026-05');
    expect(laPazStartOfDay('2026-10-12' as IsoDate).toISOString()).toBe('2026-10-12T04:00:00.000Z');
    expect(addDays('2026-12-31' as IsoDate, 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01' as IsoDate, -1)).toBe('2026-02-28');
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('2028-02-29')).toBe(true);
  });

  it('parses durations', () => {
    expect(parseDuration('500ms')).toBe(500);
    expect(parseDuration('30s')).toBe(30_000);
    expect(parseDuration('15m')).toBe(900_000);
    expect(parseDuration('24h')).toBe(86_400_000);
    expect(parseDuration('90d')).toBe(90 * 86_400_000);
    expect(() => parseDuration('1w')).toThrow();
  });

  it('fake clock: starts at the §21.1 default, moves only on set/advance, fires timers in order', () => {
    const c = new FakeClock();
    expect(c.now().toISOString()).toBe('2026-10-12T14:00:00.000Z');
    expect(c.today()).toBe('2026-10-12');
    const fired: string[] = [];
    c.setTimer(() => fired.push('b'), 2000);
    const h = c.setTimer(() => fired.push('x'), 1000);
    c.setTimer(() => { fired.push('a'); c.setTimer(() => fired.push('a2'), 500); }, 1000);
    h.cancel();
    c.advance('1s');
    expect(fired).toEqual(['a']);
    expect(c.now().toISOString()).toBe('2026-10-12T14:00:01.000Z');
    c.advance('24h');
    expect(fired).toEqual(['a', 'a2', 'b']);
    expect(c.today()).toBe('2026-10-13');
    c.set('2026-10-01T00:00:00.000Z');                      // backwards: no timers fire
    expect(c.now().toISOString()).toBe('2026-10-01T00:00:00.000Z');
    expect(c.pendingTimers()).toBe(0);
  });
});
