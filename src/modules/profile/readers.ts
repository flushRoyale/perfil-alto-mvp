// Readers of the profile tables, shared by ProfileService, the scoped-data providers and the borrower pages. Every read
// runs under the caller's role: RLS decides which rows exist (a lender sees only the tiers its consent covers, after
// its access event), FieldCrypto decrypts with the borrower DEK only when the role may read it (E5).
import type { FieldCrypto, Tx } from '../../contracts/platform.ts';
import type { BorrowerId, DocumentId, Uuid, YearMonth } from '../../contracts/primitives.ts';
import type { BusinessType, DataItemFlag, DataSource, Evidence, Frequency, HousingMode, ObligationKind, Tier } from '../../contracts/vocab.ts';
import { sql } from '../../platform/db/sql.ts';
import type { SummaryMonth, SummaryStats } from './summary.ts';

const enc = (table: string, column: string, rowId: string, borrowerId: BorrowerId) => ({ table, column, rowId, owner: { borrowerId } });

export async function readIncomeMonths(tx: Tx, crypto: FieldCrypto, borrowerId: BorrowerId): Promise<SummaryMonth[]> {
  const rows = await tx.query<{ id: Uuid; item_type: string; period: YearMonth; value_enc: Buffer; tier: Tier; evidence: Evidence | null; source: DataSource;
    verified_at: Date | null; shock_period_code: string | null; flags: DataItemFlag[]; source_document_id: DocumentId | null }>(sql`
    SELECT id, item_type, period, value_enc, tier, evidence, source, verified_at, shock_period_code, flags, source_document_id
    FROM data_items WHERE borrower_id = ${borrowerId} AND item_type = 'income.qr_month' AND status = 'active' AND period IS NOT NULL ORDER BY period DESC`);
  const out: SummaryMonth[] = [];
  for (const r of rows) {
    const v = await crypto.open<{ centavos: number }>(tx, enc('data_items', 'value_enc', r.id, borrowerId), r.value_enc);
    out.push({ month: r.period, centavos: v.centavos, tier: r.tier, evidence: r.evidence, source: r.source, verifiedAt: r.verified_at?.toISOString() ?? null,
      shockPeriodCode: r.shock_period_code, flags: r.flags, sourceDocumentId: r.source_document_id, itemId: r.id });
  }
  return out;
}

export interface StoredSummary { id: Uuid; stats: SummaryStats; inputsHashHex: string; computedAt: Date }
export async function readSummary(tx: Tx, crypto: FieldCrypto, borrowerId: BorrowerId): Promise<StoredSummary | null> {
  const r = await tx.maybeOne<{ id: Uuid; stats_enc: Buffer; inputs_hash: Buffer; computed_at: Date }>(sql`SELECT id, stats_enc, inputs_hash, computed_at
    FROM income_summaries WHERE borrower_id = ${borrowerId} AND status = 'current'`);
  if (!r) return null;
  const stats = await crypto.open<SummaryStats>(tx, enc('income_summaries', 'stats_enc', r.id, borrowerId), r.stats_enc);
  return { id: r.id, stats, inputsHashHex: r.inputs_hash.toString('hex'), computedAt: r.computed_at };
}

export interface ObligationView {
  id: Uuid; kind: ObligationKind; formality: 'formal' | 'informal'; frequency: Frequency; details: Record<string, unknown>;
  monthlyEquivCentavos: number; tier: Tier; evidence: Evidence | null; source: 'self_report' | 'bancoa_pull'; verifiedAt: Date | null; flags: string[];
}
export async function readObligations(tx: Tx, crypto: FieldCrypto, borrowerId: BorrowerId): Promise<ObligationView[]> {
  const rows = await tx.query<{ id: Uuid; kind: ObligationKind; formality: 'formal' | 'informal'; frequency: Frequency; details_enc: Buffer; monthly_equiv_enc: Buffer;
    tier: Tier; evidence: Evidence | null; source: 'self_report' | 'bancoa_pull'; verified_at: Date | null; flags: string[] }>(sql`
    SELECT id, kind, formality, frequency, details_enc, monthly_equiv_enc, tier, evidence, source, verified_at, flags
    FROM obligations WHERE borrower_id = ${borrowerId} AND status = 'active' ORDER BY created_at, id`);
  const out: ObligationView[] = [];
  for (const r of rows) {
    out.push({ id: r.id, kind: r.kind, formality: r.formality, frequency: r.frequency,
      details: await crypto.open<Record<string, unknown>>(tx, enc('obligations', 'details_enc', r.id, borrowerId), r.details_enc),
      monthlyEquivCentavos: await crypto.open<number>(tx, enc('obligations', 'monthly_equiv_enc', r.id, borrowerId), r.monthly_equiv_enc),
      tier: r.tier, evidence: r.evidence, source: r.source, verifiedAt: r.verified_at, flags: r.flags });
  }
  return out;
}

export interface EssentialsAmounts { rent: number; food: number; school: number; transport: number; utilities: number; health: number }
export interface EssentialsView {
  id: Uuid; householdSize: number; students: number; housingMode: HousingMode; amounts: EssentialsAmounts;
  benchmarkCheck: { version: string; food: string; transport: string; utilities: string }; createdAt: Date;
}
export async function readEssentials(tx: Tx, crypto: FieldCrypto, borrowerId: BorrowerId): Promise<EssentialsView | null> {
  const r = await tx.maybeOne<{ id: Uuid; household_size: number; students: number; housing_mode: HousingMode; amounts_enc: Buffer;
    benchmark_check: EssentialsView['benchmarkCheck']; created_at: Date }>(sql`
    SELECT id, household_size, students, housing_mode, amounts_enc, benchmark_check, created_at FROM essentials WHERE borrower_id = ${borrowerId} AND status = 'current'`);
  if (!r) return null;
  return { id: r.id, householdSize: r.household_size, students: r.students, housingMode: r.housing_mode,
    amounts: await crypto.open<EssentialsAmounts>(tx, enc('essentials', 'amounts_enc', r.id, borrowerId), r.amounts_enc),
    benchmarkCheck: r.benchmark_check, createdAt: r.created_at };
}

export interface AssetView { id: Uuid; kind: 'inventory' | 'equipment' | 'vehicle' | 'other'; description: string; valueCentavos: number; acquiredYear: number | null }
export interface BusinessView {
  type: BusinessType; gremioId: Uuid | null; yearsOperating: number | null; updatedAt: Date;
  costs: { id: Uuid; centavos: number; tier: Tier; createdAt: Date } | null;
  assets: AssetView[];
}
export async function readBusiness(tx: Tx, crypto: FieldCrypto, borrowerId: BorrowerId): Promise<BusinessView | null> {
  const b = await tx.maybeOne<{ business_type: BusinessType; gremio_id: Uuid | null; years_operating: number | null; updated_at: Date }>(sql`
    SELECT business_type, gremio_id, years_operating, updated_at FROM borrower_business WHERE borrower_id = ${borrowerId}`);
  if (!b) return null;
  const c = await tx.maybeOne<{ id: Uuid; value_enc: Buffer; tier: Tier; created_at: Date }>(sql`SELECT id, value_enc, tier, created_at FROM data_items
    WHERE borrower_id = ${borrowerId} AND item_type = 'business.costs_month' AND status = 'active' ORDER BY created_at DESC LIMIT 1`);
  const costs = c ? { id: c.id, centavos: (await crypto.open<{ centavos: number }>(tx, enc('data_items', 'value_enc', c.id, borrowerId), c.value_enc)).centavos,
    tier: c.tier, createdAt: c.created_at } : null;
  const rows = await tx.query<{ id: Uuid; kind: AssetView['kind']; description_enc: Buffer; value_enc: Buffer; acquired_year: number | null }>(sql`
    SELECT id, kind, description_enc, value_enc, acquired_year FROM profile_assets WHERE borrower_id = ${borrowerId} AND status = 'active' ORDER BY kind, created_at`);
  const assets: AssetView[] = [];
  for (const r of rows) {
    assets.push({ id: r.id, kind: r.kind, acquiredYear: r.acquired_year,
      description: await crypto.open<string>(tx, enc('profile_assets', 'description_enc', r.id, borrowerId), r.description_enc),
      valueCentavos: await crypto.open<number>(tx, enc('profile_assets', 'value_enc', r.id, borrowerId), r.value_enc) });
  }
  return { type: b.business_type, gremioId: b.gremio_id, yearsOperating: b.years_operating, updatedAt: b.updated_at, costs, assets };
}

/** Savings are never shared with lenders (no savings scope, §7.6): only app_borrower / app_system read them. */
export async function readSavings(tx: Tx, crypto: FieldCrypto, borrowerId: BorrowerId): Promise<{ id: Uuid; centavos: number; tier: Tier }[]> {
  const rows = await tx.query<{ id: Uuid; value_enc: Buffer; tier: Tier }>(sql`SELECT id, value_enc, tier FROM data_items
    WHERE borrower_id = ${borrowerId} AND item_type = 'savings.balance' AND status = 'active' ORDER BY created_at DESC`);
  const out: { id: Uuid; centavos: number; tier: Tier }[] = [];
  for (const r of rows) out.push({ id: r.id, tier: r.tier, centavos: (await crypto.open<{ centavos: number }>(tx, enc('data_items', 'value_enc', r.id, borrowerId), r.value_enc)).centavos });
  return out;
}
