// Reference content (content/reference/{benchmarks,shock-periods,holidays}*, §3.6 step 4, §14.3, §14.8, §10.13.2):
// the synthetic files are well-formed and load into the versioned tables as app_system (CHECKs hold), and the
// versioned rows are append-only.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isIsoDate } from '../../src/platform/clock/index.ts';
import { sql } from '../../src/platform/db/index.ts';
import { REPO_ROOT, adminExec, claims, openTestPlane, type TestPlane } from '../harness/index.ts';

const read = <T>(f: string): T => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'content', 'reference', f), 'utf8')) as T;
interface Bench { version: string; effective_from: string; source_label: string; rows: { category: string; hh_min: number; hh_max: number; p10_centavos: number; p50_centavos: number; p90_centavos: number }[] }
interface Shocks { periods: { code: string; name_es: string; kind: string; region: string; start_date: string; end_date: string; params: Record<string, number>; source_label: string; approved_ref: string | null }[] }
interface Holidays { years: number[]; holidays: { date: string; name_es: string; scope: string }[] }

let t: TestPlane;
beforeAll(async () => { t = await openTestPlane(); });
afterAll(() => t.close());

describe('reference content', () => {
  it('benchmarks bo-b-2026-10 load into benchmarks (p10 floors of §14.3) and are append-only', async () => {
    const b = read<Bench>('benchmarks.bo-b.2026-10.json');
    expect(b.version).toBe('bo-b-2026-10');
    const food = b.rows.filter((r) => r.category === 'food').map((r) => r.p10_centavos / 100);
    expect(food).toEqual([600, 1000, 1300]);
    await t.db.withRole('app_system', claims.system('reference.load'), async (tx) => {
      for (const r of b.rows) {
        await tx.execute(sql`INSERT INTO benchmarks (id, version, category, hh_min, hh_max, p10_centavos, p50_centavos, p90_centavos, source_label, effective_from)
          VALUES (${t.ids.uuid()}, ${b.version}, ${r.category}, ${r.hh_min}, ${r.hh_max}, ${r.p10_centavos}, ${r.p50_centavos}, ${r.p90_centavos}, ${b.source_label}, ${b.effective_from})`);
      }
    });
    await expect(adminExec(t.db, 'UPDATE benchmarks SET p10_centavos = 1')).rejects.toThrow(/append-only/);
  });

  it('the 2026 blockade loads into shock_periods with integer params only', async () => {
    const s = read<Shocks>('shock-periods.bo-b.json');
    const p = s.periods.find((x) => x.code === 'blockade-2026-05');
    expect(p).toMatchObject({ kind: 'blockade', start_date: '2026-05-04', end_date: '2026-06-27', params: { durationDays: 55, incomeLossDepthPpm: 550000 } });
    for (const v of Object.values(p?.params ?? {})) expect(Number.isSafeInteger(v)).toBe(true);
    await t.db.withRole('app_system', claims.system('reference.load'), (tx) => tx.execute(sql`INSERT INTO shock_periods (id, code, name_es, kind, region,
      start_date, end_date, params, source_label, approved_ref) VALUES (${t.ids.uuid()}, ${p?.code}, ${p?.name_es}, ${p?.kind}, ${p?.region},
      ${p?.start_date}, ${p?.end_date}, ${p?.params}::jsonb, ${p?.source_label}, ${p?.approved_ref ?? null})`));
  });

  it('holidays 2026-2027 are unique valid dates of the declared years', () => {
    const h = read<Holidays>('holidays.bo.2026-2027.json');
    expect(h.years).toEqual([2026, 2027]);
    const dates = h.holidays.map((x) => x.date);
    expect(new Set(dates).size).toBe(dates.length);
    for (const d of dates) {
      expect(isIsoDate(d)).toBe(true);
      expect(h.years).toContain(Number(d.slice(0, 4)));
    }
    expect(dates).toContain('2026-08-06');
  });
});
