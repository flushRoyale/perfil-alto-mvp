// RLS probes (§4.6 matrix test item 4, §21.2 nn01/nn05 building blocks): one behavioral probe per predicate tag.
// A borrower reads 0 rows of another borrower; a lender holding consent A reads 0 rows of consent B's borrower and 0
// rows without access_logged(); tiers outside the consent stay hidden; a reviewer without an assignment reads 0 rows;
// cross-tenant inserts are refused; the security officer reads the audit log and writes nothing.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuditActionDef } from '../../src/contracts/module.ts';
import type { Claims } from '../../src/contracts/platform.ts';
import { PERSONAS } from '../../src/contracts/personas.ts';
import type { Uuid } from '../../src/contracts/primitives.ts';
import { createActionRegistry, createAuditService, type PlatformAuditService } from '../../src/platform/audit/index.ts';
import { isPgError, sql, type SqlFragment } from '../../src/platform/db/index.ts';
import {
  BANCOA, adminSql, borrowerClaims, claims, grantConsent, insertBorrower, insertGrantee, openTestPlane, openMigratedDb,
  type BorrowerFixture, type GrantedConsent, type TestPlane,
} from '../harness/index.ts';

const ACTIONS: AuditActionDef[] = [
  { action: 'lender.portal.applicant.view', category: 'data_access', visibleToBorrower: true, requires: ['subject', 'consent_id', 'data_scopes', 'purpose_code'], detailKeys: [] },
];   // staff.review.view is a foundation action (review engine, §15.5)
const OTRO = { id: '0192e009-0000-7000-8000-000000000001', code: 'OTROBANCO', displayName: 'Otro Banco' };
const ana = PERSONAS.orgUsers.ana;
const rev = PERSONAS.orgUsers.revUno;
const sofia = PERSONAS.orgUsers.sofia;
const sara = PERSONAS.orgUsers.sara;

let t: TestPlane;
let audit: PlatformAuditService;
let a: BorrowerFixture;
let b: BorrowerFixture;
let ca: GrantedConsent;
let cb: GrantedConsent;

const denied = (e: unknown): boolean => isPgError(e) && e.code === '42501';
const lender = (consentId: string, lenderId: string = BANCOA.id): Claims => claims.lender(lenderId, ana.id, { consent_id: consentId });

async function rows(role: Parameters<TestPlane['db']['withRole']>[0], c: Claims, q: SqlFragment, before?: (tx: Parameters<Parameters<TestPlane['db']['withRole']>[2]>[0]) => Promise<unknown>): Promise<number> {
  return t.db.withRole(role, c, async (tx) => {
    if (before) await before(tx);
    return (await tx.query(q)).length;
  });
}

const lenderAccess = (borrower: BorrowerFixture, consent: GrantedConsent, scopes: string[]) => (tx: Parameters<Parameters<TestPlane['db']['withRole']>[2]>[0]) =>
  audit.recordDataAccess(tx, { action: 'lender.portal.applicant.view', outcome: 'success', actor: { type: 'lender_user', id: ana.id, orgId: BANCOA.id, label: 'Banco A · Ana P.' },
    subjectBorrowerId: borrower.borrowerId, consentId: consent.consentId as Uuid, purposeCode: 'loan_evaluation', dataScopes: scopes });

async function personalRows(p: BorrowerFixture): Promise<void> {
  const now = t.clock.now();
  await adminSql(t.db, `INSERT INTO borrower_identity (borrower_id, full_name_enc, ci_enc, ci_bidx, is_adult, identity_check_id, verified_at)
    VALUES ($1, '\\x01', '\\x01', $2, true, $3, $4)`, [p.borrowerId, t.crypto.bidx('ci', p.borrowerId.slice(-7).replace(/\D/g, '1').padStart(7, '1')), t.ids.uuid(), now]);
  await adminSql(t.db, `INSERT INTO data_items (id, borrower_id, item_type, period, value_enc, tier, source, source_ref, evidence_hash, verified_at, created_by)
    VALUES ($1, $2, 'income.qr_month', '2026-09', '\\x01', 'verified', 'bancoa_pull', $3, '\\x01', $4, 'system'),
           ($5, $2, 'income.other_month', '2026-09', '\\x01', 'self_reported', 'self_report', NULL, NULL, NULL, 'borrower')`,
    [t.ids.uuid(), p.borrowerId, t.ids.uuid(), now, t.ids.uuid()]);
  await adminSql(t.db, `INSERT INTO obligations (id, borrower_id, kind, frequency, details_enc, monthly_equiv_enc, tier, source, status, created_by)
    VALUES ($1, $2, 'pasanaku', 'weekly', '\\x01', '\\x01', 'self_reported', 'self_report', 'active', 'borrower')`, [t.ids.uuid(), p.borrowerId]);
}

beforeAll(async () => {
  t = await openTestPlane();
  audit = createAuditService({ registry: createActionRegistry([{ key: 'lender', auditActions: [ACTIONS[0] as AuditActionDef] }]),
    crypto: t.crypto, clock: t.clock, ids: t.ids, dbFor: () => t.db });
  await insertGrantee(t);
  await insertGrantee(t, OTRO);
  a = await insertBorrower(t, { id: PERSONAS.borrowers.juana.id });
  b = await insertBorrower(t, { id: PERSONAS.borrowers.rosa.id });
  await personalRows(a);
  await personalRows(b);
  ca = await grantConsent(t, a, { scopes: ['identity:verified', 'income:verified', 'obligations:self_reported'] });
  cb = await grantConsent(t, b, { scopes: ['identity:verified', 'income:verified', 'obligations:self_reported'] });
});
afterAll(() => t.close());

describe('own: a borrower sees only its own rows and cannot write for another', () => {
  it('reads 0 rows of another borrower', async () => {
    for (const table of ['borrowers', 'borrower_identity', 'data_items', 'obligations', 'borrower_keys', 'consent_state', 'consent_ledger', 'borrower_devices']) {
      const col = table === 'borrowers' ? 'id' : 'borrower_id';
      expect(await rows('app_borrower', borrowerClaims(a), sql`SELECT 1 FROM ${sql.ident(table)} WHERE ${sql.ident(col)} = ${b.borrowerId}`)).toBe(0);
      expect(await rows('app_borrower', borrowerClaims(a), sql`SELECT 1 FROM ${sql.ident(table)} WHERE ${sql.ident(col)} = ${a.borrowerId}`)).toBeGreaterThan(0);
    }
  });

  it('cannot insert for another borrower, nor claim a Verified tier (NN-9 at the database)', async () => {
    const ins = (borrowerId: string, tier: string, source: string) => t.db.withRole('app_borrower', borrowerClaims(a), (tx) => tx.execute(sql`
      INSERT INTO data_items (id, borrower_id, item_type, period, value_enc, tier, source, created_by)
      VALUES (${t.ids.uuid()}, ${borrowerId}, 'income.other_month', '2026-08', '\\x01', ${tier}, ${source}, 'borrower')`));
    await expect(ins(b.borrowerId, 'self_reported', 'self_report')).rejects.toSatisfy(denied);
    await expect(ins(a.borrowerId, 'verified', 'bancoa_pull')).rejects.toSatisfy((e: unknown) => isPgError(e));
    await expect(ins(a.borrowerId, 'self_reported', 'self_report')).resolves.toEqual({ rowCount: 1 });
  });
});

describe('lend(t): a lender reads consented rows only, of the consent\'s borrower, after access_logged()', () => {
  const identity = (x: BorrowerFixture) => sql`SELECT borrower_id FROM borrower_identity WHERE borrower_id = ${x.borrowerId}`;

  it('reads 0 rows without recordDataAccess, then exactly the consent\'s borrower', async () => {
    expect(await rows('app_lender', lender(ca.consentId), identity(a))).toBe(0);
    expect(await rows('app_lender', lender(ca.consentId), identity(a), lenderAccess(a, ca, ['identity:verified']))).toBe(1);
    // consent A never exposes consent B's borrower, even with an access event naming B
    expect(await rows('app_lender', lender(ca.consentId), identity(b), lenderAccess(a, ca, ['identity:verified']))).toBe(0);
    expect(await rows('app_lender', lender(ca.consentId), identity(b), lenderAccess(b, ca, ['identity:verified']))).toBe(0);
  });

  it('the row tier must be covered: income:verified never exposes self-reported income', async () => {
    const q = sql`SELECT tier FROM data_items WHERE borrower_id = ${a.borrowerId}`;
    const tiers = await t.db.withRole('app_lender', lender(ca.consentId), async (tx) => {
      await lenderAccess(a, ca, ['income:verified'])(tx);
      return (await tx.query<{ tier: string }>(q)).map((r) => r.tier);
    });
    expect(tiers).toEqual(['verified']);
  });

  it('another lender holding the same consent id reads nothing; nit_enc is never granted', async () => {
    const other = claims.lender(OTRO.id, ana.id, { consent_id: ca.consentId });
    expect(await rows('app_lender', other, sql`SELECT 1 FROM consent_state`)).toBe(0);
    expect(await rows('app_lender', lender(ca.consentId), sql`SELECT 1 FROM consent_state`)).toBe(2);   // both Banco A consents (lender_id scope)
    await expect(rows('app_lender', lender(ca.consentId), sql`SELECT nit_enc FROM borrower_identity`)).rejects.toSatisfy(denied);
  });

  it('lend*: the borrower DEK is readable only under an effective consent after access_logged()', async () => {
    const keys = sql`SELECT 1 FROM borrower_keys WHERE borrower_id = ${a.borrowerId}`;
    expect(await rows('app_lender', lender(ca.consentId), keys)).toBe(0);
    expect(await rows('app_lender', lender(ca.consentId), keys, lenderAccess(a, ca, ['identity:verified']))).toBe(1);
  });

  it('a lender cannot record a decision on another lender\'s application, nor without an effective consent', async () => {
    const appA = t.ids.uuid();
    await adminSql(t.db, `INSERT INTO loan_applications (id, lender_id, application_ref, borrower_id, consent_id, origin, opened_at)
      VALUES ($1, $2, $3, $4, $5, 'assisted', $6)`, [appA, BANCOA.id, ca.applicationRef, a.borrowerId, ca.consentId, t.clock.now()]);
    const decide = (c: Claims) => t.db.withRole('app_lender', c, (tx) => tx.execute(sql`INSERT INTO lender_decisions (id, application_id, decision,
      reason_code, decided_by_type, decided_by_id, channel) VALUES (${t.ids.uuid()}, ${appA}, 'needs_info', 'NI_DOCUMENTS', 'lender_user', ${ana.id}, 'portal')`));
    await expect(decide(claims.lender(OTRO.id, ana.id, { consent_id: ca.consentId }))).rejects.toSatisfy(denied);
    await expect(decide(lender(cb.consentId))).rejects.toSatisfy(denied);              // consent B does not cover A's application
    await expect(decide(lender(ca.consentId))).resolves.toEqual({ rowCount: 1 });
  });
});

describe('stf: staff see a borrower only through an assignment, a support case or an emergency grant', () => {
  const reviewer = (extra: Partial<Claims> = {}) => claims.staff(rev.id, 'verification_reviewer', extra);

  it('a reviewer without an assignment reads 0 rows; with the assigned item and the access event, exactly that borrower', async () => {
    const q = sql`SELECT id FROM borrowers`;
    expect(await rows('app_staff', reviewer(), q)).toBe(0);
    const item = t.ids.uuid();
    await adminSql(t.db, `INSERT INTO review_items (id, queue, subject_type, subject_id, borrower_id, reason_codes, status, assigned_to, assigned_at)
      VALUES ($1, 'identity', 'identity_check', $2, $3, '{LOW_FACE_SCORE}', 'assigned', $4, $5)`, [item, t.ids.uuid(), a.borrowerId, rev.id, t.clock.now()]);
    const view = (borrowerId: string) => (tx: Parameters<Parameters<TestPlane['db']['withRole']>[2]>[0]) => audit.recordDataAccess(tx, {
      action: 'staff.review.view', outcome: 'success', actor: { type: 'staff', id: rev.id, label: 'Personal de Perfil Alto (revisión de identidad)' },
      subjectBorrowerId: borrowerId as Uuid, dataScopes: ['identity:verified'], resource: { type: 'review_item', id: item } });
    expect(await rows('app_staff', reviewer({ review_item_id: item }), q)).toBe(0);                     // assignment but no access event
    expect(await rows('app_staff', reviewer({ review_item_id: item }), q, view(a.borrowerId))).toBe(1);
    expect(await rows('app_staff', reviewer({ review_item_id: item }), sql`SELECT id FROM borrowers WHERE id = ${b.borrowerId}`, view(b.borrowerId))).toBe(0);
    // another reviewer with the same item id claim reads nothing
    expect(await rows('app_staff', claims.staff(PERSONAS.orgUsers.revDos.id, 'verification_reviewer', { review_item_id: item }), q)).toBe(0);
  });

  it('open items are visible for counts to the queue members only', async () => {
    await adminSql(t.db, `INSERT INTO review_items (id, queue, subject_type, subject_id, borrower_id, reason_codes) VALUES ($1, 'document', 'document', $2, $3, '{F05}')`,
      [t.ids.uuid(), t.ids.uuid(), b.borrowerId]);
    const open = sql`SELECT id FROM review_items WHERE status = 'open'`;
    expect(await rows('app_staff', reviewer(), open)).toBe(1);
    expect(await rows('app_staff', claims.staff(sofia.id, 'support_agent'), open)).toBe(0);
  });

  it('a support agent redeems a support code and then sees that borrower only', async () => {
    const code = t.crypto.codeHmac('support', '482913');
    await adminSql(t.db, 'INSERT INTO support_codes (id, borrower_id, code_hmac, expires_at, created_at) VALUES ($1, $2, $3, $4, $5)',
      [t.ids.uuid(), b.borrowerId, code, new Date(t.clock.now().getTime() + 5 * 60_000), t.clock.now()]);
    const agent = (extra: Partial<Claims> = {}) => claims.staff(sofia.id, 'support_agent', extra);
    const caseId = await t.db.withRole('app_staff', agent(), (tx) => tx.one<{ c: string | null }>(sql`SELECT support_code_redeem(${code}) AS c`));
    expect(caseId.c).toMatch(/^[0-9a-f-]{36}$/);
    const again = await t.db.withRole('app_staff', agent(), (tx) => tx.one<{ c: string | null }>(sql`SELECT support_code_redeem(${code}) AS c`));
    expect(again.c).toBeNull();                                                       // single use
    const reg2 = createActionRegistry([{ key: 'console', auditActions: [{ action: 'staff.support.view_masked', category: 'data_access', visibleToBorrower: true, requires: ['subject', 'data_scopes'], detailKeys: [] }] }]);
    const a2 = createAuditService({ registry: reg2, crypto: t.crypto, clock: t.clock, ids: t.ids, dbFor: () => t.db });
    const seen = await t.db.withRole('app_staff', agent({ support_case_id: caseId.c as string }), async (tx) => {
      await a2.recordDataAccess(tx, { action: 'staff.support.view_masked', outcome: 'success', actor: { type: 'staff', id: sofia.id },
        subjectBorrowerId: b.borrowerId, dataScopes: ['identity:verified'] });
      return (await tx.query<{ id: string }>(sql`SELECT id FROM borrowers`)).map((r) => r.id);
    });
    expect(seen).toEqual([b.borrowerId]);
    await expect(t.db.withRole('app_staff', claims.staff(rev.id, 'verification_reviewer'), (tx) => tx.query(sql`SELECT support_code_redeem(${code})`)))
      .rejects.toThrow(/support agents only/);
  });

  it('the security officer reads the audit log and every write to a borrower table is denied', async () => {
    const so = claims.staff(sara.id, 'security_officer');
    expect(await rows('app_staff', so, sql`SELECT seq FROM audit_events`)).toBeGreaterThan(0);
    expect(await rows('app_staff', claims.staff(sofia.id, 'support_agent'), sql`SELECT seq FROM audit_events`)).toBe(0);
    for (const q of [sql`UPDATE borrowers SET status = 'locked'`, sql`DELETE FROM data_items`,
      sql`INSERT INTO obligations (id) VALUES (${t.ids.uuid()})`, sql`UPDATE audit_events SET actor_label = 'x'`]) {
      await expect(t.db.withRole('app_staff', so, (tx) => tx.execute(q))).rejects.toSatisfy(denied);
    }
  });
});

describe('app_public reaches data only through its definer functions', () => {
  it('direct reads of certificates, complaints and share codes are refused', async () => {
    for (const table of ['certificates', 'complaints', 'share_codes', 'borrowers', 'promoter_tickets']) {
      await expect(rows('app_public', claims.public(), sql`SELECT 1 FROM ${sql.ident(table)}`)).rejects.toSatisfy(denied);
    }
  });
});

describe('control plane (ctl_org)', () => {
  it('a lender admin sees the users of its own org, a loan officer only itself, a platform admin everyone', async () => {
    const db = await openMigratedDb({ plane: 'control' });
    try {
      const o = PERSONAS.orgs;
      await adminSql(db, `INSERT INTO orgs (id, kind, code, display_name) VALUES ($1, 'platform', $2, $3), ($4, 'lender', $5, $6), ($7, 'gremio', $8, $9)`,
        [o.platform.id, o.platform.code, o.platform.displayName, o.bancoa.id, o.bancoa.code, o.bancoa.displayName, o.gremio.id, o.gremio.code, o.gremio.displayName]);
      const orgOf = { bancoa: o.bancoa.id, platform: o.platform.id, gremio: o.gremio.id } as const;
      for (const u of Object.values(PERSONAS.orgUsers)) {
        await adminSql(db, `INSERT INTO org_users (id, org_id, email, email_lower, full_name, roles, status, mfa_enrolled_at) VALUES ($1, $2, $3, $3, $4, $5, 'active', now())`,
          [u.id, orgOf[u.org], u.email, u.label, [...u.roles]]);
      }
      const count = async (c: Claims) => db.withRole('ctl_org', c, async (tx) => (await tx.query(sql`SELECT id FROM org_users`)).length);
      const u = PERSONAS.orgUsers;
      expect(await count(claims.org(u.lucia.id, o.bancoa.id, 'lender', 'lender_admin'))).toBe(3);
      expect(await count(claims.org(u.ana.id, o.bancoa.id, 'lender', 'loan_officer'))).toBe(1);
      expect(await count(claims.org(u.pablo.id, o.platform.id, 'platform', 'platform_admin'))).toBe(Object.keys(u).length);
      // separation of duties holds even for direct SQL (sod_check)
      await expect(adminSql(db, "UPDATE org_users SET roles = '{engineer,verification_reviewer}' WHERE id = $1", [u.ivan.id])).rejects.toThrow(/sod:/);
      await expect(adminSql(db, "UPDATE org_users SET roles = '{loan_officer}' WHERE id = $1", [u.revUno.id])).rejects.toThrow(/sod: roles do not belong/);
    } finally {
      await db.close();
    }
  });
});
