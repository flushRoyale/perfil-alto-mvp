// Scoped-data providers of the profile (§8.3, §9.4, E6): income, obligations, essentials, business. Each runs inside the
// lender's transaction (consent_id + access_event_id claims set): RLS returns only the rows of tiers the consent covers,
// so `income:verified` never exposes self-reported months. JSON shapes follow §8.3; every value carries its tier.
// The obligations section is an object { items, monthly_total_centavos } (the API maps items to the §8.3 array).
// The business section adds the declared business costs and the business assets (DESIGN §27.3); savings are never shared.
import type { LenderReadCtx, ScopedDataProvider, ScopedSection } from '../../contracts/module.ts';
import type { ScopeTier, Tier } from '../../contracts/vocab.ts';
import { formatMonthEs } from '../../platform/i18n/es.ts';
import { Money, TierBadge } from '../../platform/ui/index.ts';
import { COPY_ES } from './copy.es.ts';
import { readBusiness, readEssentials, readIncomeMonths, readObligations, readSummary } from './readers.ts';

const P = COPY_ES.portal;
const uniqTiers = (xs: readonly Tier[]): ScopeTier[] => [...new Set(xs)];

// ── income ───────────────────────────────────────────────────────────────────────────────────────────
export interface IncomeSectionJson {
  summary: { median_centavos: number; best: { month: string; centavos: number }; worst: { month: string; centavos: number }; cv: string;
    months_used: number; excluded_shock_months: string[]; tier_mix: string; algo_version: string } | null;
  months: { month: string; centavos: number; tier: Tier; evidence: string | null; source: string; verified_at: string | null; shock_period: string | null; flags: string[] }[];
}
export const incomeProvider: ScopedDataProvider = {
  scopeType: 'income',
  async read(ctx: LenderReadCtx) {
    if (!ctx.scopes.some((s) => s.startsWith('income:'))) return null;
    const crypto = ctx.platform.crypto;
    const months = await readIncomeMonths(ctx.tx, crypto, ctx.borrowerId);
    if (months.length === 0) return null;
    const s = await readSummary(ctx.tx, crypto, ctx.borrowerId);           // RLS: visible only when every month's tier is covered
    const json: IncomeSectionJson = {
      summary: s ? { median_centavos: s.stats.medianCentavos, best: s.stats.best, worst: s.stats.worst, cv: s.stats.cv, months_used: s.stats.monthsUsed,
        excluded_shock_months: s.stats.excludedShockMonths, tier_mix: s.stats.tierMix, algo_version: s.stats.algoVersion } : null,
      months: months.map((m) => ({ month: m.month, centavos: m.centavos, tier: m.tier, evidence: m.evidence, source: m.source, verified_at: m.verifiedAt,
        shock_period: m.shockPeriodCode, flags: m.flags })),
    };
    return { scopeType: 'income', json: json as unknown as Record<string, unknown>, tiers: uniqTiers(months.map((m) => m.tier)), flags: [] };
  },
  renderPortal(section: ScopedSection) {
    const j = section.json as unknown as IncomeSectionJson;
    return (
      <section class="card section-income">
        <h2>{P.income}</h2>
        {j.summary ? (
          <p>{P.typical}: <strong><Money centavos={j.summary.median_centavos} /></strong> · {P.months}: {j.summary.months_used}
            {j.summary.excluded_shock_months.length ? ` · ${P.excluded}: ${j.summary.excluded_shock_months.map(formatMonthEs).join(', ')}` : ''}</p>
        ) : null}
        <table class="table figures"><tbody>{j.months.map((m) => (
          <tr><td>{formatMonthEs(m.month)}</td><td><Money centavos={m.centavos} /></td>
            <td><TierBadge tier={m.tier} evidence={m.evidence === 'document_attached' ? 'document_attached' : null} at={m.verified_at ? new Date(m.verified_at) : null} />
              {m.shock_period ? ` · ${COPY_ES.profile.shockMonth}` : ''}</td></tr>
        ))}</tbody></table>
      </section>
    );
  },
};

// ── obligations ──────────────────────────────────────────────────────────────────────────────────────
export interface ObligationsSectionJson {
  items: { kind: string; frequency: string; monthly_equivalent_centavos: number; details: Record<string, unknown>; tier: Tier; evidence: string | null;
    source: string; verified_at: string | null; flags: string[] }[];
  monthly_total_centavos: number;
}
export const obligationsProvider: ScopedDataProvider = {
  scopeType: 'obligations',
  async read(ctx) {
    if (!ctx.scopes.some((s) => s.startsWith('obligations:'))) return null;
    const rows = await readObligations(ctx.tx, ctx.platform.crypto, ctx.borrowerId);
    const items = rows.map((o) => ({ kind: o.kind, frequency: o.frequency, monthly_equivalent_centavos: o.monthlyEquivCentavos, details: o.details,
      tier: o.tier, evidence: o.evidence, source: o.source, verified_at: o.verifiedAt?.toISOString() ?? null, flags: o.flags }));
    const json: ObligationsSectionJson = { items, monthly_total_centavos: items.reduce((a, o) => a + o.monthly_equivalent_centavos, 0) };
    return { scopeType: 'obligations', json: json as unknown as Record<string, unknown>, tiers: uniqTiers(rows.map((o) => o.tier)), flags: [] };
  },
  renderPortal(section) {
    const j = section.json as unknown as ObligationsSectionJson;
    return (
      <section class="card section-obligations">
        <h2>{P.debts}</h2>
        {j.items.length === 0 ? <p>{COPY_ES.profile.debtsNone}</p> : (
          <table class="table figures"><tbody>{j.items.map((o) => (
            <tr><td>{COPY_ES.kinds[o.kind as keyof typeof COPY_ES.kinds] ?? o.kind}</td><td><Money centavos={o.monthly_equivalent_centavos} /> {COPY_ES.profile.perMonth}</td>
              <td><TierBadge tier={o.tier} at={o.verified_at ? new Date(o.verified_at) : null} /></td></tr>
          ))}</tbody></table>
        )}
        <p>{P.monthlyTotal}: <strong><Money centavos={j.monthly_total_centavos} /></strong></p>
      </section>
    );
  },
};

// ── essentials ───────────────────────────────────────────────────────────────────────────────────────
export interface EssentialsSectionJson {
  household_size: number; students: number; housing_mode: string;
  amounts_centavos: { rent: number; food: number; school: number; transport: number; utilities: number; health: number };
  tier: 'self_reported';
  benchmark: { version: string; tier: 'third_party'; food: string; transport: string; utilities: string };
}
export const essentialsProvider: ScopedDataProvider = {
  scopeType: 'essentials',
  async read(ctx) {
    if (!ctx.scopes.includes('essentials:self_reported')) return null;
    const e = await readEssentials(ctx.tx, ctx.platform.crypto, ctx.borrowerId);
    if (!e) return null;
    const json: EssentialsSectionJson = { household_size: e.householdSize, students: e.students, housing_mode: e.housingMode, amounts_centavos: { ...e.amounts },
      tier: 'self_reported', benchmark: { version: e.benchmarkCheck.version, tier: 'third_party', food: e.benchmarkCheck.food, transport: e.benchmarkCheck.transport,
        utilities: e.benchmarkCheck.utilities } };
    return { scopeType: 'essentials', json: json as unknown as Record<string, unknown>, tiers: ['self_reported'], flags: [] };
  },
  renderPortal(section) {
    const j = section.json as unknown as EssentialsSectionJson;
    const total = Object.values(j.amounts_centavos).reduce((a, b) => a + b, 0);
    return (
      <section class="card section-essentials">
        <h2>{P.essentials} <TierBadge tier="self_reported" /></h2>
        <p>{COPY_ES.profile.household}: {j.household_size} · {COPY_ES.housing[j.housing_mode as keyof typeof COPY_ES.housing] ?? j.housing_mode}</p>
        <table class="table figures"><tbody>{(Object.keys(j.amounts_centavos) as (keyof typeof j.amounts_centavos)[]).map((k) => (
          <tr><td>{COPY_ES.amounts[k]}</td><td><Money centavos={j.amounts_centavos[k]} /></td></tr>
        ))}</tbody></table>
        <p>{P.monthlyTotal}: <strong><Money centavos={total} /></strong></p>
      </section>
    );
  },
};

// ── business (+ declared costs and assets) ───────────────────────────────────────────────────────────
export interface BusinessSectionJson {
  business_type: string; years_operating: number | null; gremio: { id: string; name: string } | null; tier: 'self_reported';
  costs_month: { value_centavos: number; tier: Tier; source: 'self_report' } | null;
  assets: { kind: string; description: string; value_centavos: number; acquired_year: number | null; tier: 'self_reported'; source: 'self_report' }[];
}
export const businessProvider: ScopedDataProvider = {
  scopeType: 'business',
  async read(ctx) {
    if (!ctx.scopes.includes('business:self_reported')) return null;
    const b = await readBusiness(ctx.tx, ctx.platform.crypto, ctx.borrowerId);
    if (!b) return null;
    let gremio: BusinessSectionJson['gremio'] = null;
    if (b.gremioId) {
      try { const g = ctx.platform.reference.gremio(b.gremioId); gremio = { id: g.id, name: g.name }; } catch { gremio = null; }
    }
    const json: BusinessSectionJson = { business_type: b.type, years_operating: b.yearsOperating, gremio, tier: 'self_reported',
      costs_month: b.costs ? { value_centavos: b.costs.centavos, tier: b.costs.tier, source: 'self_report' } : null,
      assets: b.assets.map((a) => ({ kind: a.kind, description: a.description, value_centavos: a.valueCentavos, acquired_year: a.acquiredYear, tier: 'self_reported', source: 'self_report' })) };
    return { scopeType: 'business', json: json as unknown as Record<string, unknown>, tiers: ['self_reported'], flags: [] };
  },
  renderPortal(section) {
    const j = section.json as unknown as BusinessSectionJson;
    return (
      <section class="card section-business">
        <h2>{P.business} <TierBadge tier="self_reported" /></h2>
        <p>{COPY_ES.business[j.business_type as keyof typeof COPY_ES.business] ?? j.business_type}
          {j.years_operating !== null ? ` · ${P.years}: ${j.years_operating}` : ''}{j.gremio ? ` · ${P.gremio}: ${j.gremio.name}` : ''}</p>
        {j.costs_month ? <p>{COPY_ES.profile.costs}: <Money centavos={j.costs_month.value_centavos} /></p> : null}
        {j.assets.length ? (
          <table class="table figures"><tbody>{j.assets.map((a) => (
            <tr><td>{COPY_ES.assetKinds[a.kind as keyof typeof COPY_ES.assetKinds] ?? a.kind}</td><td>{a.description}</td><td><Money centavos={a.value_centavos} /></td></tr>
          ))}</tbody></table>
        ) : null}
      </section>
    );
  },
};

export const PROFILE_PROVIDERS = [incomeProvider, obligationsProvider, essentialsProvider, businessProvider] as const;
