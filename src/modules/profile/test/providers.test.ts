// Scoped-data providers (§8.3, E4-E6): a lender reads only what the consent covers, only after its access event; the
// tier rule holds row by row (income:verified never shows self-reported months); savings are never visible to lenders.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LenderReadCtx } from '../../../contracts/module.ts';
import { PERSONAS } from '../../../contracts/personas.ts';
import type { ApplicantId, ConsentId, LenderId } from '../../../contracts/primitives.ts';
import type { OutboundScope } from '../../../contracts/vocab.ts';
import { sql } from '../../../platform/db/sql.ts';
import { createTestPlatform, type TestPlatform } from '../../../../test/harness/createTestPlatform.ts';
import { claims, grantConsent, type TestPlane } from '../../../../test/harness/index.ts';
import type { BusinessSectionJson, EssentialsSectionJson, IncomeSectionJson, ObligationsSectionJson } from '../providers.tsx';
import { businessProvider, essentialsProvider, incomeProvider, obligationsProvider } from '../providers.tsx';

let t: TestPlatform;
const lenderId = PERSONAS.orgs.bancoa.id as LenderId;
const ana = PERSONAS.orgUsers.ana.id;
const ALL: OutboundScope[] = ['identity:verified', 'income:verified', 'obligations:self_reported', 'obligations:verified', 'essentials:self_reported', 'business:self_reported'];

async function consentFor(persona: 'juana' | 'mario', scopes: OutboundScope[]): Promise<ConsentId> {
  const b = await t.asBorrower(persona);
  t.clock.advance('25h');                                          // the seed's first device is not this browser's: cooling-off
  const b2 = await t.asBorrower(persona);
  void b;
  const c = await grantConsent(t.planes[0] as TestPlane, { borrowerId: b2.borrowerId, deviceId: b2.deviceId, sessionId: b2.sessionId, deviceHash: Buffer.alloc(0) }, { scopes });
  return c.consentId as ConsentId;
}

/** Runs the providers in one app_lender transaction, as the portal helper does: access event first, then reads. */
async function read(persona: 'juana' | 'mario', consentId: ConsentId, scopes: OutboundScope[], o: { logAccess?: boolean } = {}) {
  const borrowerId = PERSONAS.borrowers[persona].id;
  const ctx = t.context('profile');
  return t.plane.db.withRole('app_lender', claims.lender(lenderId, ana, { consent_id: consentId }), async (tx) => {
    if (o.logAccess !== false) {
      await ctx.platform.audit.recordDataAccess(tx, { action: 'identity.lender_read', outcome: 'success', actor: { type: 'lender_user', id: ana, orgId: lenderId },
        subjectBorrowerId: borrowerId as never, consentId, purposeCode: 'loan_evaluation', dataScopes: scopes });
    }
    const rc: LenderReadCtx = { tx, lenderId, consentId, borrowerId: borrowerId as never, applicantId: 'apl_test' as ApplicantId, scopes, channel: 'portal', query: {},
      platform: ctx.platform, services: ctx.services };
    return {
      income: await incomeProvider.read(rc), obligations: await obligationsProvider.read(rc), essentials: await essentialsProvider.read(rc),
      business: await businessProvider.read(rc),
      savingsRows: (await tx.query(sql`SELECT id FROM data_items WHERE borrower_id = ${borrowerId} AND item_type = 'savings.balance'`)).length,
      assetRows: (await tx.query(sql`SELECT id FROM profile_assets WHERE borrower_id = ${borrowerId}`)).length,
    };
  });
}

beforeAll(async () => { t = await createTestPlatform({ modules: ['onboarding', 'profile'], fakes: 'others', listeners: [] }); });
afterAll(() => t.close());

describe('profile providers', () => {
  it('a full consent returns the §8.3 sections with tiers; savings stay invisible', async () => {
    const consentId = await consentFor('juana', ALL);
    const r = await read('juana', consentId, ALL);
    const income = r.income?.json as unknown as IncomeSectionJson;
    expect(income.summary).toMatchObject({ median_centavos: 1_340_000, months_used: 6, tier_mix: 'verified', algo_version: 'income-summary-v1' });
    expect(income.months).toHaveLength(12);
    expect(income.months[0]).toMatchObject({ month: '2026-09', centavos: 1_440_000, tier: 'verified', source: 'bancoa_pull', shock_period: null });
    const ob = r.obligations?.json as unknown as ObligationsSectionJson;
    expect(ob.monthly_total_centavos).toBe(73_333);
    expect(ob.items.map((o) => o.kind).sort()).toEqual(['pasanaku', 'supplier_credit']);
    const es = r.essentials?.json as unknown as EssentialsSectionJson;
    expect(es).toMatchObject({ household_size: 4, housing_mode: 'own', tier: 'self_reported', benchmark: { version: 'bo-b-2026-10', tier: 'third_party' } });
    expect(es.amounts_centavos.food).toBe(140_000);
    const bu = r.business?.json as unknown as BusinessSectionJson;
    expect(bu).toMatchObject({ business_type: 'comida_preparada', years_operating: 8, costs_month: { value_centavos: 600_000 } });
    expect(bu.assets.map((a) => a.kind).sort()).toEqual(['equipment', 'inventory']);
    expect(r.savingsRows).toBe(0);                                  // no savings scope exists (§7.6)
  });

  it('without the access event of this transaction, RLS returns nothing', async () => {
    const consentId = await consentFor('mario', ALL);
    const r = await read('mario', consentId, ALL, { logAccess: false });
    expect(r.income).toBeNull();
    expect(r.essentials).toBeNull();
    expect(r.assetRows).toBe(0);
  });

  it('scopes not consented are absent, row by row (business and essentials not shared; self-reported debts not shared)', async () => {
    const scopes: OutboundScope[] = ['identity:verified', 'income:verified', 'obligations:verified'];
    const consentId = await consentFor('mario', scopes);
    const r = await read('mario', consentId, ['income:verified', 'obligations:verified', 'essentials:self_reported', 'business:self_reported']);
    expect(r.income).not.toBeNull();
    expect(r.essentials).toBeNull();                               // RLS: not covered by the consent
    expect(r.business).toBeNull();
    expect(r.assetRows).toBe(0);
    const ob = r.obligations?.json as unknown as ObligationsSectionJson;
    expect(ob.items).toEqual([expect.objectContaining({ kind: 'bank_loan', tier: 'verified' })]);
  });

  it('renders portal blocks with tier badges and no raw source codes', async () => {
    const consentId = await consentFor('juana', ALL);
    const r = await read('juana', consentId, ALL);
    const html = String(incomeProvider.renderPortal(r.income as never)) + String(businessProvider.renderPortal(r.business as never));
    expect(html).toContain('Bs 13.400');
    expect(html).toContain('Verificado');
    expect(html).not.toContain('bancoa_pull');
  });
});
