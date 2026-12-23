// ProfileService against the seeded personas (the Juana assertions of the shared contract suite, whose Rosa case needs
// the documents module, postponed) and the borrower pages.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../../contracts/personas.ts';
import type { BorrowerId, Uuid } from '../../../contracts/primitives.ts';
import { createTestPlatform, type TestPlatform } from '../../../../test/harness/createTestPlatform.ts';
import { claims } from '../../../../test/harness/index.ts';

let t: TestPlatform;
beforeAll(async () => { t = await createTestPlatform({ modules: ['onboarding', 'profile'], fakes: 'others', listeners: [] }); });
afterAll(() => t.close());

const J = PERSONAS.borrowers.juana.id as BorrowerId;
const M = PERSONAS.borrowers.mario.id as BorrowerId;
const sys = <X>(fn: Parameters<TestPlatform['plane']['db']['withRole']>[2]) => t.plane.db.withRole('app_system', claims.system('test'), fn) as Promise<X>;

describe('ProfileService', () => {
  it('getIncomeSummary: Juana verified, typical Bs 13 400, blockade months excluded', async () => {
    const s = await sys<Awaited<ReturnType<typeof t.services.profile.getIncomeSummary>>>((tx) => t.services.profile.getIncomeSummary(tx, J));
    expect(s).toMatchObject({ algoVersion: 'income-summary-v1', medianCentavos: 1_340_000, monthsUsed: 6, tierMix: 'verified', variationEs: 'poco' });
    expect(s?.excludedShockMonths).toEqual(['2026-05', '2026-06']);
    expect(s?.best).toEqual({ month: '2026-09', centavos: 1_440_000 });
    expect(s?.inputsHashHex).toMatch(/^[0-9a-f]{64}$/);
    expect(s?.months).toHaveLength(12);
    expect(s?.months.every((m) => m.tier === 'verified' && m.verifiedAt instanceof Date)).toBe(true);
    expect(s?.months.filter((m) => m.shockPeriodCode === 'blockade-2026-05').map((m) => m.month).sort()).toEqual(['2026-05', '2026-06']);
  });

  it('getCeilingInputs (app_system): business costs, debts 73 333, savings 1 500', async () => {
    const i = await sys<Awaited<ReturnType<typeof t.services.profile.getCeilingInputs>>>((tx) => t.services.profile.getCeilingInputs(tx, J));
    expect(i.business).toMatchObject({ type: 'comida_preparada', costs: { centavos: 600_000, tier: 'self_reported' } });
    expect(i.obligations.map((o) => o.kind).sort()).toEqual(['pasanaku', 'supplier_credit']);
    expect(i.obligations.reduce((a, o) => a + o.monthlyEquivCentavos, 0)).toBe(73_333);
    expect(i.savings).toEqual([expect.objectContaining({ centavos: 150_000, tier: 'self_reported' })]);
    expect(i.essentials).toMatchObject({ householdSize: 4, housingMode: 'own', benchmarkVersion: 'bo-b-2026-10' });
    expect(i.income.months).toHaveLength(12);
    expect(i.flags).toEqual({ dataQualityFlag: 'none', itemsInReview: 0 });
    const mario = await sys<Awaited<ReturnType<typeof t.services.profile.getCeilingInputs>>>((tx) => t.services.profile.getCeilingInputs(tx, M));
    expect(mario.obligations).toEqual([expect.objectContaining({ kind: 'bank_loan', formality: 'formal', tier: 'verified', monthlyEquivCentavos: 45_000 })]);
  });

  it('getCompleteness (app_borrower): nothing missing for Juana; Pedro misses debts and household', async () => {
    const juana = await t.asBorrower('juana');
    const c = await t.plane.db.withRole('app_borrower', juana.claims(), (tx) => t.services.profile.getCompleteness(tx, J));
    expect(c).toMatchObject({ percent: 100, missing: [] });
    expect(c.verified).toBe(12);
    const pedro = await t.asBorrower('pedro');
    const p = await t.plane.db.withRole('app_borrower', pedro.claims(), (tx) => t.services.profile.getCompleteness(tx, pedro.borrowerId));
    expect([...p.missing].sort()).toEqual(['essentials', 'obligations']);
  });

  it('applyTierDowngrade / liftTierDowngrade set and clear the data-quality flag', async () => {
    const until = new Date(t.clock.now().getTime() + 90 * 86_400_000);
    await sys((tx) => t.services.profile.applyTierDowngrade(tx, M, { flagId: '0192f1aa-0000-7000-8000-000000000001' as Uuid, until }));
    expect((await sys<{ flags: { dataQualityFlag: string } }>((tx) => t.services.profile.getCeilingInputs(tx, M))).flags.dataQualityFlag).toBe('false_information_confirmed');
    await sys((tx) => t.services.profile.liftTierDowngrade(tx, M, { reason: 'appeal_upheld' }));
    expect((await sys<{ flags: { dataQualityFlag: string } }>((tx) => t.services.profile.getCeilingInputs(tx, M))).flags.dataQualityFlag).toBe('none');
  });

  it('the seed is idempotent', async () => {
    const before = await t.sql('BO-B', 'SELECT count(*)::int AS n FROM data_items');
    const { seedContext } = await import('../../../../tools/seed.ts');
    const { seedProfile } = await import('../seed.ts');
    await seedProfile(seedContext(t.p, 'profile'));
    const after = await t.sql('BO-B', 'SELECT count(*)::int AS n FROM data_items');
    expect(after[0]?.['n']).toBe(before[0]?.['n']);
  });
});

describe('borrower pages', () => {
  it('/s/perfil shows the typical income, debts, household, business, assets and private savings', async () => {
    const juana = await t.asBorrower('juana');
    const r = await juana.browser.get('/s/perfil');
    expect(r.status).toBe(200);
    expect(r.text).toContain('Bs 13.400');
    expect(r.text).toContain('Pasanaku');
    expect(r.text).toContain('Cocina industrial');
    expect(r.text).toContain('Tus ahorros no se comparten');
    expect(r.text).not.toContain('Camioneta');                     // Mario's asset never shows on Juana's page
  });

  it('/s/perfil/ingresos lists 12 months with the blockade months marked', async () => {
    const juana = await t.asBorrower('juana');
    const r = await juana.browser.get('/s/perfil/ingresos');
    expect(r.status).toBe(200);
    expect((r.text.match(/<tr><td>/g) ?? []).length).toBe(12);
    expect((r.text.match(/Mes de bloqueo/g) ?? []).length).toBe(2);
  });

  it('requires a session', async () => {
    const r = await t.browser('web').get('/s/perfil');
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toContain('/entrar');
  });
});
