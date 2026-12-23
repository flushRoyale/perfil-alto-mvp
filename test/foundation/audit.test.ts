// AuditService + action registry + AccessLogService (§18.1, §18.2, §18.5): declarations are unique, the borrower
// access log shows only the caller's visible events (after a legal hold) with the declared Spanish text.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuditActionDef } from '../../src/contracts/module.ts';
import { PERSONAS } from '../../src/contracts/personas.ts';
import type { Uuid } from '../../src/contracts/primitives.ts';
import {
  AuditRegistryError, EMPTY_ACCESS_LOG_ES, FOUNDATION_AUDIT_ACTIONS, createAccessLogService, createActionRegistry, createAuditService, joinEs,
} from '../../src/platform/audit/index.ts';
import { BANCOA, borrowerClaims, claims, grantConsent, insertBorrower, insertGrantee, openTestPlane, type BorrowerFixture, type TestPlane } from '../harness/index.ts';

const LENDER_ACTIONS: AuditActionDef[] = [
  { action: 'lender.portal.applicant.view', category: 'data_access', visibleToBorrower: true, requires: ['subject', 'consent_id', 'data_scopes', 'purpose_code'],
    detailKeys: [], borrowerTextEs: '{actor} vio {scopes} · {when} · Para: {purpose}' },
];
let t: TestPlane;
let a: BorrowerFixture;
let b: BorrowerFixture;
const registry = createActionRegistry([{ key: 'lender', auditActions: LENDER_ACTIONS }]);
const accessLog = createAccessLogService({ registry });

beforeAll(async () => {
  t = await openTestPlane();
  await insertGrantee(t);
  a = await insertBorrower(t);
  b = await insertBorrower(t);
});
afterAll(() => t.close());

describe('action registry', () => {
  it('holds the foundation actions and refuses duplicates or visible actions without text', () => {
    expect(registry.get('auth.borrower.device_bound')?.visibleToBorrower).toBe(true);
    expect(registry.ownerOf('lender.portal.applicant.view')).toBe('lender');
    expect(new Set(FOUNDATION_AUDIT_ACTIONS.map((x) => x.action)).size).toBe(FOUNDATION_AUDIT_ACTIONS.length);
    expect(() => createActionRegistry([{ key: 'console', auditActions: [{ ...LENDER_ACTIONS[0] as AuditActionDef }] },
      { key: 'lender', auditActions: LENDER_ACTIONS }])).toThrow(AuditRegistryError);
    expect(() => createActionRegistry([{ key: 'console', auditActions: [{ action: 'x.y', category: 'admin', visibleToBorrower: true, requires: [], detailKeys: [] }] }]))
      .toThrow(/without borrowerTextEs/);
  });
});

describe('the borrower access log', () => {
  it('lists only the caller\'s visible events, newest first, after a visibility hold, rendered in Spanish', async () => {
    const audit = createAuditService({ registry, crypto: t.crypto, clock: t.clock, ids: t.ids, dbFor: () => t.db });
    const c = await grantConsent(t, a, { scopes: ['income:verified', 'obligations:self_reported'] });
    t.clock.set('2026-10-12T14:32:00.000Z');                         // 10:32 La Paz
    await t.db.withRole('app_lender', claims.lender(BANCOA.id, PERSONAS.orgUsers.ana.id, { consent_id: c.consentId }), (tx) =>
      audit.recordDataAccess(tx, { action: 'lender.portal.applicant.view', outcome: 'success',
        actor: { type: 'lender_user', id: PERSONAS.orgUsers.ana.id, orgId: BANCOA.id, label: 'Banco A (Ana P., Agencia 16 de Julio)' },
        subjectBorrowerId: a.borrowerId, consentId: c.consentId as Uuid, purposeCode: 'loan_evaluation',
        dataScopes: ['income:verified', 'obligations:self_reported'] }));
    await t.db.withRole('app_system', claims.system(), async (tx) => {
      await audit.append(tx, { action: 'auth.borrower.device_bound', outcome: 'success', actor: { type: 'system' }, subjectBorrowerId: a.borrowerId,
        details: { device_id: a.deviceId, first_device: false } });
      // a legal order defers visibility (≤ 90 days)
      await audit.append(tx, { action: 'auth.borrower.phone_changed', outcome: 'success', actor: { type: 'system' }, subjectBorrowerId: a.borrowerId,
        visibilityHoldUntil: new Date('2026-11-01T00:00:00.000Z') });
      await audit.append(tx, { action: 'auth.borrower.pin_changed', outcome: 'success', actor: { type: 'system' }, subjectBorrowerId: b.borrowerId });
      await audit.append(tx, { action: 'auth.borrower.login', outcome: 'success', actor: { type: 'system' }, subjectBorrowerId: a.borrowerId });   // not visible
    });
    const entries = await t.db.withRole('app_borrower', borrowerClaims(a), (tx) => accessLog.list(tx, { limit: 50 }));
    expect(entries.map((e) => e.action)).toEqual(['auth.borrower.device_bound', 'lender.portal.applicant.view']);
    const lines = accessLog.toLines(entries);
    expect(lines[1]).toMatchObject({ dayEs: '12/10/2026',
      lineEs: 'Banco A (Ana P., Agencia 16 de Julio) vio tus ingresos y tus deudas · 12/10/2026 10:32 · Para: evaluar tu solicitud de crédito' });
    expect(lines[0]?.lineEs).toMatch(/^Se agregó un teléfono nuevo a tu cuenta · 12\/10\/2026 10:32/);
    const html = String(accessLog.render(entries));
    expect(html).toContain('<h3>12/10/2026</h3>');
    expect(String(accessLog.render([]))).toContain(EMPTY_ACCESS_LOG_ES);
    // the held entry appears after the hold; the other borrower sees only theirs
    t.clock.set('2026-11-02T00:00:00.000Z');
    const later = await t.db.withRole('app_borrower', borrowerClaims(a), (tx) => accessLog.list(tx, { limit: 50, afterSeq: entries[0]?.seq ?? 0 }));
    expect(later.map((e) => e.action)).toEqual(['auth.borrower.phone_changed']);
    const other = await t.db.withRole('app_borrower', borrowerClaims(b), (tx) => accessLog.list(tx, { limit: 50 }));
    expect(other.map((e) => e.action)).toEqual(['auth.borrower.pin_changed']);
  });

  it('joins scope phrases the Spanish way', () => {
    expect(joinEs(['a'])).toBe('a');
    expect(joinEs(['a', 'b'])).toBe('a y b');
    expect(joinEs(['a', 'b', 'c'])).toBe('a, b y c');
  });
});
