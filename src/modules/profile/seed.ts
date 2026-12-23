// Profile seed (§22.2): the Banco A pull of Juana, Mario and Pedro (verified QR months, Mario's verified bank loan),
// then what each persona declared, written as the borrower (business costs, savings, essentials with the benchmark
// check, debts, business assets), then income-summary-v1. Idempotent: a persona with any profile row is skipped.
// The pull authorization (inbound consent, §7.15) is not built in the MVP: the pull row names a placeholder id.
import type { SeedContext } from '../../contracts/module.ts';
import { PERSONAS, type BorrowerPersonaKey } from '../../contracts/personas.ts';
import type { BorrowerId, Uuid, YearMonth } from '../../contracts/primitives.ts';
import type { ReferenceDataService } from '../../contracts/platform.ts';
import { sql } from '../../platform/db/sql.ts';
import { LOOKBACK, PROFILE_SEED, PULL_AT, type ProfileSeed } from './seedData.ts';
import { recomputeSummary } from './services/profile.ts';

const BENCHMARK_VERSION = 'bo-b-2026-10';

export function benchmarkCheck(ref: ReferenceDataService, householdSize: number, amounts: { food: number; transport: number; utilities: number }) {
  const rows = ref.benchmarks(BENCHMARK_VERSION);
  const check = (category: 'food' | 'transport' | 'utilities', v: number): string => {
    const r = rows.find((x) => x.category === category && householdSize >= x.hhMin && householdSize <= x.hhMax);
    if (!r) return 'ok';
    return v < r.p10Centavos ? 'below_p10' : v > r.p90Centavos ? 'above_p90' : 'ok';
  };
  return { version: BENCHMARK_VERSION, food: check('food', amounts.food), transport: check('transport', amounts.transport), utilities: check('utilities', amounts.utilities) };
}

async function hasProfile(ctx: SeedContext, borrowerId: BorrowerId): Promise<boolean> {
  return ctx.system(async (tx) => !!(await tx.maybeOne(sql`SELECT 1 AS x FROM data_items WHERE borrower_id = ${borrowerId}
    UNION ALL SELECT 1 FROM obligations WHERE borrower_id = ${borrowerId} UNION ALL SELECT 1 FROM essentials WHERE borrower_id = ${borrowerId} LIMIT 1`)));
}

async function seedPull(ctx: SeedContext, borrowerId: BorrowerId, s: ProfileSeed): Promise<void> {
  const { crypto, ids, reference } = ctx.platform;
  const at = new Date(PULL_AT);
  const pullId = ids.uuid();
  const months = (s.qrMonthlyBs ?? []).map((bsValue, i) => ({ month: LOOKBACK[i] as YearMonth, centavos: bsValue * 100 }));
  const verifiedDebts = s.obligations.filter((o) => o.verified);
  const responseHash = crypto.sha256(crypto.jcs({ months, debts: verifiedDebts.map((o) => ({ kind: o.kind, monthly: o.monthlyEquivCentavos })) }));
  await ctx.system(async (tx) => {
    await tx.execute(sql`INSERT INTO bancoa_pulls (id, borrower_id, authorization_consent_id, status, requested_at, completed_at, months_covered, response_hash)
      VALUES (${pullId}, ${borrowerId}, ${ids.uuid()}, 'succeeded', ${at}, ${at}, ${months.length}, ${responseHash})`);
    for (const m of months) {
      const id = ids.uuid();
      const shock = reference.shockFor(m.month);
      const valueEnc = await crypto.seal(tx, { table: 'data_items', column: 'value_enc', rowId: id, owner: { borrowerId } }, { centavos: m.centavos });
      await tx.execute(sql`INSERT INTO data_items (id, borrower_id, item_type, period, value_enc, tier, source, source_ref, evidence_hash, verified_at,
          shock_period_code, created_by, created_at)
        VALUES (${id}, ${borrowerId}, 'income.qr_month', ${m.month}, ${valueEnc}, 'verified', 'bancoa_pull', ${pullId}, ${responseHash}, ${at},
          ${shock?.code ?? null}, 'system', ${at})`);
    }
    for (const o of verifiedDebts) {
      const id = ids.uuid();
      const ref = (column: string) => ({ table: 'obligations', column, rowId: id, owner: { borrowerId } });
      await tx.execute(sql`INSERT INTO obligations (id, borrower_id, kind, frequency, details_enc, monthly_equiv_enc, tier, source, source_ref, evidence_hash,
          verified_at, status, created_by, created_at)
        VALUES (${id}, ${borrowerId}, ${o.kind}, ${o.frequency}, ${await crypto.seal(tx, ref('details_enc'), o.details)},
          ${await crypto.seal(tx, ref('monthly_equiv_enc'), o.monthlyEquivCentavos)}, 'verified', 'bancoa_pull', ${pullId}, ${responseHash}, ${at},
          'active', 'system', ${at})`);
    }
  });
}

async function seedDeclared(ctx: SeedContext, k: BorrowerPersonaKey, borrowerId: BorrowerId, s: ProfileSeed): Promise<void> {
  const { crypto, ids, reference } = ctx.platform;
  const at = new Date(new Date(PULL_AT).getTime() + 86_400_000);
  await ctx.asBorrower(k, async (tx) => {
    const item = async (type: 'business.costs_month' | 'savings.balance', centavos: number): Promise<void> => {
      const id = ids.uuid();
      const valueEnc = await crypto.seal(tx, { table: 'data_items', column: 'value_enc', rowId: id, owner: { borrowerId } }, { centavos });
      await tx.execute(sql`INSERT INTO data_items (id, borrower_id, item_type, value_enc, tier, source, created_by, created_at)
        VALUES (${id}, ${borrowerId}, ${type}, ${valueEnc}, 'self_reported', 'self_report', 'borrower', ${at})`);
    };
    if (s.costsCentavos !== null) await item('business.costs_month', s.costsCentavos);
    if (s.savingsCentavos !== null) await item('savings.balance', s.savingsCentavos);
    if (s.essentials) {
      const id = ids.uuid();
      const e = s.essentials;
      await tx.execute(sql`INSERT INTO essentials (id, borrower_id, household_size, students, housing_mode, amounts_enc, benchmark_check, status, created_at)
        VALUES (${id}, ${borrowerId}, ${e.householdSize}, ${e.students}, ${e.housingMode},
          ${await crypto.seal(tx, { table: 'essentials', column: 'amounts_enc', rowId: id, owner: { borrowerId } }, e.amounts)},
          ${benchmarkCheck(reference, e.householdSize, e.amounts)}, 'current', ${at})`);
    }
    for (const o of s.obligations.filter((x) => !x.verified)) {
      const id = ids.uuid();
      const ref = (column: string) => ({ table: 'obligations', column, rowId: id, owner: { borrowerId } });
      await tx.execute(sql`INSERT INTO obligations (id, borrower_id, kind, frequency, details_enc, monthly_equiv_enc, tier, source, status, created_by, created_at)
        VALUES (${id}, ${borrowerId}, ${o.kind}, ${o.frequency}, ${await crypto.seal(tx, ref('details_enc'), o.details)},
          ${await crypto.seal(tx, ref('monthly_equiv_enc'), o.monthlyEquivCentavos)}, 'self_reported', 'self_report', 'active', 'borrower', ${at})`);
    }
    for (const a of s.assets) {
      const id = ids.uuid();
      const ref = (column: string) => ({ table: 'profile_assets', column, rowId: id, owner: { borrowerId } });
      await tx.execute(sql`INSERT INTO profile_assets (id, borrower_id, kind, description_enc, value_enc, acquired_year, created_at)
        VALUES (${id}, ${borrowerId}, ${a.kind}, ${await crypto.seal(tx, ref('description_enc'), a.description)},
          ${await crypto.seal(tx, ref('value_enc'), a.valueCentavos)}, ${a.acquiredYear}, ${at})`);
    }
  });
}

export async function seedProfile(ctx: SeedContext): Promise<void> {
  for (const [k, s] of Object.entries(PROFILE_SEED) as [BorrowerPersonaKey, ProfileSeed][]) {
    const borrowerId = PERSONAS.borrowers[k].id as BorrowerId;
    if (await hasProfile(ctx, borrowerId)) continue;
    if (s.qrMonthlyBs) await seedPull(ctx, borrowerId, s);
    await seedDeclared(ctx, k, borrowerId, s);
    await ctx.system((tx) => recomputeSummary(tx, { crypto: ctx.platform.crypto, ids: ctx.platform.ids, now: new Date(PULL_AT) }, borrowerId) as Promise<Uuid | null>);
  }
}
