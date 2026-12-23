// Scoped-data provider 'identity' (§8.3, §9.4): full name and CI of a verified borrower, tier verified, source kyc_vendor.
// Runs inside the lender's transaction (consent_id + access_event_id claims set by the caller, E6).
import type { ScopedDataProvider, ScopedSection } from '../../../contracts/module.ts';
import { DateTime, TierBadge } from '../../../platform/ui/index.ts';
import { COPY_ES } from '../copy.es.ts';
import type { CiValue } from '../services/identity.ts';

interface ValueObject<T> { value: T; tier: 'verified'; evidence: null; source: 'kyc_vendor'; verified_at: string; flags: string[] }

export const identityProvider: ScopedDataProvider = {
  scopeType: 'identity',
  async read(ctx) {
    if (!ctx.scopes.includes('identity:verified')) return null;
    const v = await ctx.services.identity.getVerifiedIdentity(ctx.tx, ctx.borrowerId);
    if (!v) return null;
    const at = v.verifiedAt.toISOString();
    const vo = <T,>(value: T): ValueObject<T> => ({ value, tier: 'verified', evidence: null, source: 'kyc_vendor', verified_at: at, flags: [] });
    return {
      scopeType: 'identity',
      json: { full_name: vo(v.fullName), ci: vo({ number: v.ci.number, complement: v.ci.complement, expedition: v.ci.expedition }) },
      tiers: ['verified'],
      flags: [],
    };
  },
  renderPortal(section: ScopedSection) {
    const j = section.json as { full_name: ValueObject<string>; ci: ValueObject<CiValue> };
    const ci = [j.ci.value.number, j.ci.value.complement, j.ci.value.expedition].filter(Boolean).join(' ');
    const at = new Date(j.full_name.verified_at);
    return (
      <section class="card section-identity">
        <h2>{COPY_ES.portal.identityTitle}</h2>
        <dl>
          <dt>{COPY_ES.portal.fullName}</dt><dd>{j.full_name.value} <TierBadge tier="verified" at={at} source="kyc_vendor" /></dd>
          <dt>{COPY_ES.portal.ci}</dt><dd>{ci} <TierBadge tier="verified" at={at} source="kyc_vendor" /></dd>
          <dt>{COPY_ES.portal.verifiedAt}</dt><dd><DateTime at={at} /></dd>
        </dl>
      </section>
    );
  },
};
