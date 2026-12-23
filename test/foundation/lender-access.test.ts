// Lender access E3/E6 (§7.10): withApplicationConsent (lender roles, branch scope, effective consent, 404 otherwise,
// access event before reads, providers only for granted scopes), platform.system() labels (§20.0) and the dataRights
// registry checks.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Context } from 'hono';
import type { AppEnv } from '../../src/contracts/http.ts';
import type { DataRightsContributor, ScopedDataProvider } from '../../src/contracts/module.ts';
import type { ControlPlaneHandle, LenderAccessService, PlatformServices } from '../../src/contracts/platform.ts';
import type { ApplicationId, Uuid } from '../../src/contracts/primitives.ts';
import type { Services } from '../../src/contracts/services.ts';
import type { ObjectStore } from '../../src/contracts/adapters.ts';
import { PERSONAS } from '../../src/contracts/personas.ts';
import { createActionRegistry, createAuditService } from '../../src/platform/audit/index.ts';
import { createPlaneRegistry } from '../../src/platform/config/planes.ts';
import { createDataRights, dataRightsProblems } from '../../src/platform/dataRights/index.ts';
import { sql } from '../../src/platform/db/sql.ts';
import { createLenderAccess } from '../../src/platform/lender-access/index.ts';
import { createReferenceDataService } from '../../src/platform/reference/index.ts';
import { SystemTxLabelError, systemTxFor } from '../../src/platform/system/index.ts';
import { REPO_ROOT, adminSql, grantConsent, insertBorrower, insertGrantee, openTestPlane, planeCrypto, revokeConsent, type BorrowerFixture,
  type GrantedConsent, type TestPlane } from '../harness/index.ts';
import { FakeClock } from '../harness/clock.ts';
import { insertOrgPersonas, orgUser } from '../harness/org.ts';

let bob: TestPlane;
let ctl: TestPlane;
let access: LenderAccessService;
let b: BorrowerFixture;
let consent: GrantedConsent;
const appId = '0192f0ee-0000-7000-8000-000000000001' as ApplicationId;
const reads: { channel: string; scopes: readonly string[] }[] = [];

const provider = (scopeType: 'identity' | 'income' | 'certificate'): ScopedDataProvider => ({
  scopeType,
  async read(ctx) {
    reads.push({ channel: ctx.channel, scopes: ctx.scopes });
    const r = await ctx.tx.one<{ n: number }>(sql`SELECT count(*)::int AS n FROM borrower_identity WHERE borrower_id = ${ctx.borrowerId}`);
    return { scopeType, json: { visible_rows: r.n }, tiers: ['verified'], flags: [] };
  },
  renderPortal: () => null,
});

beforeAll(async () => {
  const clock = new FakeClock('2026-10-12T14:00:00.000Z');
  bob = await openTestPlane({ clock });
  ctl = await openTestPlane({ plane: 'control', clock });
  await insertOrgPersonas(ctl.db, { now: clock.now() });
  await insertGrantee(bob);
  b = await insertBorrower(bob);
  consent = await grantConsent(bob, b, { scopes: ['identity:verified', 'income:verified'] });
  await adminSql(bob.db, `INSERT INTO borrower_identity (borrower_id, full_name_enc, ci_enc, ci_bidx, is_adult, identity_check_id, verified_at)
    VALUES ($1, '\\x01'::bytea, '\\x01'::bytea, '\\x00'::bytea, true, $1, now())`, [b.borrowerId]);
  await adminSql(bob.db, `INSERT INTO loan_applications (id, lender_id, branch_id, application_ref, borrower_id, consent_id, origin, opened_at)
    VALUES ($1, $2, $3, $4, $5, $6, 'assisted', now())`, [appId, PERSONAS.orgs.bancoa.id, PERSONAS.orgs.bancoa.branches['16JUL'].id, consent.applicationRef, b.borrowerId, consent.consentId]);
  const crypto = planeCrypto([bob, ctl]);
  const audit = createAuditService({ registry: createActionRegistry([{ key: 'lender', auditActions: [{ action: 'lender.portal.applicant.view', category: 'data_access',
    visibleToBorrower: true, requires: ['subject', 'consent_id', 'data_scopes'], detailKeys: [] }] }]), crypto, clock, ids: bob.ids, dbFor: (p) => (p === 'control' ? ctl.db : bob.db) });
  const reference = createReferenceDataService({ db: bob.db, rootDir: REPO_ROOT, clock });
  await reference.load();
  const planes = createPlaneRegistry([{ id: 'BO-B', db: bob.db, kms: bob.kms, objects: {} as ObjectStore }], 'BO-B');
  const control: ControlPlaneHandle = { id: 'control', db: ctl.db, kms: ctl.kms, objects: {} as ObjectStore };
  const providers = new Map([['identity', provider('identity')], ['certificate', provider('certificate')]]);
  access = createLenderAccess({ planes: () => planes, control, clock, ids: bob.ids, audit, reference: () => reference,
    providers: (t) => providers.get(t), context: () => ({ platform: {} as PlatformServices, services: {} as Services }), defaultOfficerScope: 'branch' });
});
afterAll(async () => { await bob.close(); await ctl.close(); });

const ctxOf = (u: ReturnType<typeof orgUser>): Context<AppEnv> => ({ var: { orgUser: u } }) as unknown as Context<AppEnv>;

describe('withApplicationConsent (E3, E6)', () => {
  it('lets the branch officer in, logs the access first, and runs only granted providers', async () => {
    const out = await access.withApplicationConsent(ctxOf(orgUser('ana')), appId, async (a) => {
      expect(a).toMatchObject({ consentId: consent.consentId, borrowerId: b.borrowerId, purpose: 'loan_evaluation', applicationRef: consent.applicationRef });
      expect([...a.scopes].sort()).toEqual(['identity:verified', 'income:verified']);
      const before = await a.readSections(['identity:verified']);
      expect(before[0]?.json).toEqual({ visible_rows: 0 });                         // RLS: nothing before the access event
      await a.recordAccess('lender.portal.applicant.view', ['identity:verified', 'income:verified']);
      return a.readSections(['identity:verified', 'certificate:signed']);          // certificate not granted → not called
    });
    expect(out.map((s) => s.scopeType)).toEqual(['identity']);
    expect(out[0]?.json).toEqual({ visible_rows: 1 });
    expect(reads.every((r) => r.channel === 'portal')).toBe(true);
    const ev = await adminSql<{ actor_label: string; consent_id: string }>(bob.db, `SELECT actor_label, consent_id FROM audit_events WHERE action = 'lender.portal.applicant.view'`);
    expect(ev).toEqual([{ actor_label: `Banco A · ${orgUser('ana').displayLabel} · Agencia 16 de Julio`, consent_id: consent.consentId }]);
  });

  it('is 404 for other branches (branch scope), non-applicant roles and unknown applications; risk managers see all branches', async () => {
    const otherBranch = { ...orgUser('ana'), branchId: PERSONAS.orgs.bancoa.branches.CEJA.id as Uuid };
    await expect(access.withApplicationConsent(ctxOf(otherBranch), appId, async () => 1)).rejects.toMatchObject({ code: 'not_found' });
    await expect(access.withApplicationConsent(ctxOf(orgUser('lucia')), appId, async () => 1)).rejects.toMatchObject({ code: 'not_found' });
    await expect(access.withApplicationConsent(ctxOf(orgUser('ana')), '0192f0ee-0000-7000-8000-0000000000ff' as ApplicationId, async () => 1)).rejects.toMatchObject({ code: 'not_found' });
    expect(await access.withApplicationConsent(ctxOf(orgUser('raul')), appId, async () => 'ok')).toBe('ok');
  });

  it('is 404 as soon as the consent is revoked', async () => {
    await revokeConsent(bob, b, consent);
    await expect(access.withApplicationConsent(ctxOf(orgUser('ana')), appId, async () => 1)).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('platform.system() and dataRights', () => {
  it('accepts only the module allowlist labels and sets the job claim', async () => {
    const planes = createPlaneRegistry([{ id: 'BO-B', db: bob.db, kms: bob.kms, objects: {} as ObjectStore }], 'BO-B');
    const sys = systemTxFor('outputs', { planes: () => planes, requestId: () => 'req_test_sys' });
    const job = await sys('outputs.certificate_store', (tx) => tx.one<{ j: string }>(sql`SELECT app_claim('job') AS j`));
    expect(job.j).toBe('outputs.certificate_store');
    await expect(sys('onboarding.pause_all', async () => 1)).rejects.toThrow(SystemTxLabelError);
    await expect(systemTxFor('documents', { planes: () => planes, requestId: () => 'r' })('documents.anything', async () => 1)).rejects.toThrow(SystemTxLabelError);
  });

  it('dataRights: unique sections, steps 3-6, executed in step order', () => {
    const c = (section: string, eraseStep: 3 | 4 | 5 | 6): DataRightsContributor => ({ section, eraseStep, export: async () => ({ section, data: {} }),
      erase: async () => ({ rowsDeleted: {}, objectsDeleted: 0, retained: [] }) });
    expect(dataRightsProblems([{ key: 'profile', dataRights: c('profile', 4) }, { key: 'documents', dataRights: c('profile', 3) }])).toHaveLength(1);
    expect(dataRightsProblems([{ key: 'profile', dataRights: { ...c('profile', 4), eraseStep: 7 as 6 } }])).toHaveLength(1);
    const reg = createDataRights([{ key: 'profile', dataRights: c('profile', 4) }, { key: 'documents', dataRights: c('documents', 3) }, { key: 'onboarding', dataRights: c('identity', 4) }]);
    expect(reg.contributors().map((x) => x.module)).toEqual(['documents', 'onboarding', 'profile']);
  });
});
