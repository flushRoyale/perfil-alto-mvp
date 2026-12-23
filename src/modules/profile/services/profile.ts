// ProfileService (§20.4): the income summary, the ceiling inputs (app_system), completeness (app_borrower) and the tier
// downgrade of §16.6 (data-quality flag on the borrower). recomputeSummary writes a new current income_summaries row.
import type { ModuleContext } from '../../../contracts/module.ts';
import type { FieldCrypto, IdService, Tx } from '../../../contracts/platform.ts';
import type { BorrowerId, IsoDate, Uuid } from '../../../contracts/primitives.ts';
import type { CeilingInputs, IncomeSummaryView, ProfileService } from '../../../contracts/services.ts';
import { laPazDate } from '../../../platform/clock/index.ts';
import { sql } from '../../../platform/db/sql.ts';
import { readBusiness, readEssentials, readIncomeMonths, readObligations, readSavings, readSummary } from '../readers.ts';
import { computeSummary, type SummaryStats } from '../summary.ts';

export function toSummaryView(s: { id: Uuid; stats: SummaryStats; inputsHashHex: string; computedAt: Date }): IncomeSummaryView {
  const st = s.stats;
  return {
    summaryId: s.id, algoVersion: st.algoVersion, medianCentavos: st.medianCentavos, meanCentavos: st.meanCentavos,
    best: st.best, worst: st.worst, cv: st.cv, variationEs: st.variationEs, monthsUsed: st.monthsUsed,
    excludedShockMonths: st.excludedShockMonths, tierMix: st.tierMix,
    months: st.months.map((m) => ({ month: m.month, centavos: m.centavos, tier: m.tier, evidence: m.evidence, source: m.source,
      verifiedAt: m.verifiedAt ? new Date(m.verifiedAt) : null, shockPeriodCode: m.shockPeriodCode, flags: m.flags, sourceDocumentId: m.sourceDocumentId })),
    inputsHashHex: s.inputsHashHex, computedAt: s.computedAt,
  };
}

/** app_system: recompute income-summary-v1 from the active income items; supersedes the current row. Returns the new id or null. */
export async function recomputeSummary(tx: Tx, d: { crypto: FieldCrypto; ids: IdService; now: Date }, borrowerId: BorrowerId): Promise<Uuid | null> {
  const months = await readIncomeMonths(tx, d.crypto, borrowerId);
  const stats = computeSummary(months);
  await tx.execute(sql`UPDATE income_summaries SET status = 'superseded' WHERE borrower_id = ${borrowerId} AND status = 'current'`);
  if (!stats) return null;
  const id = d.ids.uuid();
  const inputsHash = d.crypto.sha256(d.crypto.jcs(months.map((m) => [m.itemId, m.month, m.centavos, m.tier])));
  const window = [...months].map((m) => m.month).sort();
  const statsEnc = await d.crypto.seal(tx, { table: 'income_summaries', column: 'stats_enc', rowId: id, owner: { borrowerId } }, stats);
  await tx.execute(sql`INSERT INTO income_summaries (id, borrower_id, algo_version, window_start, window_end, months_used, months_excluded_shock, tier_mix,
      stats_enc, input_item_ids, inputs_hash, status, computed_at)
    VALUES (${id}, ${borrowerId}, ${stats.algoVersion}, ${window[0]}, ${window[window.length - 1]}, ${stats.monthsUsed}, ${stats.excludedShockMonths}::text[],
      ${stats.tierMix}, ${statsEnc}, ${months.map((m) => m.itemId)}::uuid[], ${inputsHash}, 'current', ${d.now})`);
  return id;
}

export function createProfileService(ctx: ModuleContext): ProfileService {
  const { crypto, clock } = ctx.platform;
  return {
    async getIncomeSummary(tx, borrowerId) {
      const s = await readSummary(tx, crypto, borrowerId);
      return s ? toSummaryView(s) : null;
    },

    async getCeilingInputs(tx, borrowerId): Promise<CeilingInputs> {
      if (tx.role !== 'app_system') throw new Error('ProfileService.getCeilingInputs: app_system only');
      const summary = await readSummary(tx, crypto, borrowerId);
      const months = await readIncomeMonths(tx, crypto, borrowerId);
      const business = await readBusiness(tx, crypto, borrowerId);
      const essentials = await readEssentials(tx, crypto, borrowerId);
      const obligations = await readObligations(tx, crypto, borrowerId);
      const savings = await readSavings(tx, crypto, borrowerId);
      const flag = await tx.one<{ data_quality_flag: 'none' | 'false_information_confirmed' }>(sql`SELECT data_quality_flag FROM borrowers WHERE id = ${borrowerId}`);
      const downgraded = flag.data_quality_flag !== 'none';
      return {
        asOf: laPazDate(clock.now()) as IsoDate,
        income: { summaryId: summary?.id ?? ('00000000-0000-0000-0000-000000000000' as Uuid),
          months: [...months].reverse().map((m) => ({ month: m.month, shock: m.shockPeriodCode !== null,
            items: [{ id: m.itemId as Uuid, centavos: m.centavos, tier: m.tier, evidence: m.evidence, downgraded }] })) },
        business: { type: business?.type ?? 'otro', costs: business?.costs ? { id: business.costs.id, centavos: business.costs.centavos, tier: business.costs.tier } : null },
        essentials: essentials ? { id: essentials.id, householdSize: essentials.householdSize, housingMode: essentials.housingMode,
          benchmarkVersion: essentials.benchmarkCheck.version, amounts: { ...essentials.amounts } } : null,
        obligations: obligations.map((o) => ({ id: o.id, kind: o.kind, formality: o.formality, monthlyEquivCentavos: o.monthlyEquivCentavos,
          tier: o.tier === 'verified' ? 'verified' : 'self_reported' })),
        savings: savings.map((s) => ({ id: s.id, centavos: s.centavos, tier: s.tier })),
        flags: { dataQualityFlag: flag.data_quality_flag, itemsInReview: 0 },
      };
    },

    async getCompleteness(tx, borrowerId) {
      const months = await readIncomeMonths(tx, crypto, borrowerId);
      const obligations = await readObligations(tx, crypto, borrowerId);
      const essentials = await readEssentials(tx, crypto, borrowerId);
      const business = await readBusiness(tx, crypto, borrowerId);
      const noDebts = await tx.maybeOne(sql`SELECT 1 AS x FROM obligations WHERE borrower_id = ${borrowerId} AND status = 'closed' LIMIT 1`);
      const missing: ('income' | 'obligations' | 'essentials' | 'business')[] = [];
      if (months.length === 0) missing.push('income');
      if (obligations.length === 0 && !noDebts) missing.push('obligations');
      if (!essentials) missing.push('essentials');
      if (!business) missing.push('business');
      const items = [...months.map((m) => m.tier), ...obligations.map((o) => o.tier), ...(essentials ? ['self_reported'] : []), ...(business ? ['self_reported'] : [])];
      return { percent: Math.round(((4 - missing.length) / 4) * 100), verified: items.filter((t) => t === 'verified').length,
        selfReported: items.filter((t) => t !== 'verified').length, missing };
    },

    async applyTierDowngrade(tx, borrowerId, input) {
      await tx.execute(sql`UPDATE borrowers SET data_quality_flag = 'false_information_confirmed', data_quality_flag_until = ${input.until}, updated_at = ${clock.now()}
        WHERE id = ${borrowerId}`);
    },
    async liftTierDowngrade(tx, borrowerId) {
      await tx.execute(sql`UPDATE borrowers SET data_quality_flag = 'none', data_quality_flag_until = NULL, updated_at = ${clock.now()} WHERE id = ${borrowerId}`);
    },
  };
}
