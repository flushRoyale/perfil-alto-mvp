// Lender access helpers (§7.10 E3/E6, §20.2 LenderAccessService): the portal's withApplicationConsent and the
// scoped-data provider orchestrator shared by the portal and the API (E6).
//  E3: the org user is a loan_officer or risk_manager of the consent's lender (loan officers only for their branch
//      while the lender's officer_scope is 'branch'), the application belongs to that lender, and its consent is
//      effective (active ∧ expires_at > now) - otherwise 404, no existence leak.
//  The callback runs in ONE app_lender transaction with the consent_id claim set; `recordAccess` writes the data_access
//  audit event (access_event_id claim → RLS access_logged()) BEFORE any personal read; `readSections` runs only the
//  providers whose scope type the consent (and the request) covers.
import type { Context } from 'hono';
import { AppError } from '../../contracts/errors.ts';
import type { AppEnv, OrgUserCtx } from '../../contracts/http.ts';
import type { LenderReadCtx, ScopedDataProvider, ScopedSection } from '../../contracts/module.ts';
import type { ApplicationAccessCtx, AuditService, ControlPlaneHandle, IdService, LenderAccessService, PlaneRegistry, PlatformServices, ReferenceDataService, Tx } from '../../contracts/platform.ts';
import type { ApplicantId, ApplicationId, BorrowerId, ConsentId, LenderId, Uuid } from '../../contracts/primitives.ts';
import type { Services } from '../../contracts/services.ts';
import type { OutboundScope, PurposeCode, ScopeToken, ScopeType } from '../../contracts/vocab.ts';
import { SCOPES } from '../../contracts/vocab.ts';
import type { PlatformClock } from '../clock/index.ts';
import { sql } from '../db/sql.ts';

const OUTBOUND = new Set<string>(Object.keys(SCOPES).filter((s) => !['repayments:report', 'referral:create', 'bancoa_pull:read'].includes(s)));
export const isOutboundScope = (s: string): s is OutboundScope => OUTBOUND.has(s);

/** Which module provides each scope type (§20.1 ScopedDataProvider comment); a provider of another module is a boot error. */
export const PROVIDER_OWNERS: { readonly [T in ScopeType]: 'onboarding' | 'profile' | 'outputs' } = {
  identity: 'onboarding', income: 'profile', obligations: 'profile', essentials: 'profile', business: 'profile', ceiling: 'outputs', certificate: 'outputs',
};

/** Runs the providers for `requested` ∩ `granted` scopes, one section per scope type (E6). */
export async function readScopedSections(o: {
  providers: (t: ScopeType) => ScopedDataProvider | undefined;
  base: Omit<LenderReadCtx, 'scopes' | 'query'>;
  granted: readonly ScopeToken[]; requested: readonly OutboundScope[]; query?: LenderReadCtx['query'];
}): Promise<ScopedSection[]> {
  const allowed = o.requested.filter((s) => o.granted.includes(s));
  const types = [...new Set(allowed.map((s) => s.split(':')[0] as ScopeType))];
  const out: ScopedSection[] = [];
  for (const type of types) {
    const p = o.providers(type);
    if (!p) continue;
    const s = await p.read({ ...o.base, scopes: allowed.filter((x) => x.startsWith(`${type}:`)), query: o.query ?? {} });
    if (s) out.push(s);
  }
  return out;
}

export interface LenderAccessDeps {
  planes: () => PlaneRegistry;
  control: ControlPlaneHandle;
  clock: PlatformClock;
  ids: Pick<IdService, 'applicantId'>;
  audit: AuditService;
  reference: () => Pick<ReferenceDataService, 'grantee' | 'branch'>;
  providers: (t: ScopeType) => ScopedDataProvider | undefined;
  context: () => { platform: PlatformServices; services: Services };
  /** config.defaults.officerScope when the lender org has no setting. */
  defaultOfficerScope: 'branch' | 'lender';
}

interface AppRow { id: ApplicationId; lender_id: LenderId; branch_id: Uuid | null; application_ref: string; borrower_id: BorrowerId; consent_id: ConsentId }
interface ConsentRow { status: string; expires_at: Date; scope_tokens: ScopeToken[]; purpose_code: PurposeCode; effective: boolean }

const notFound = (): never => { throw new AppError('not_found', 404, 'err.not_found'); };

/** 'Banco A · Ana P. · Agencia 16 de Julio' (actor label of portal access events, §10.7). */
export function lenderActorLabel(lenderName: string, u: Pick<OrgUserCtx, 'displayLabel'>, branchName: string | null): string {
  return [lenderName, u.displayLabel, branchName].filter(Boolean).join(' · ');
}

export function createLenderAccess(d: LenderAccessDeps): LenderAccessService {
  async function officerScope(u: OrgUserCtx): Promise<'branch' | 'lender'> {
    const r = await d.control.db.withRole('ctl_org', u.claims(), (tx) => tx.maybeOne<{ scope: string | null }>(
      sql`SELECT settings->>'officer_scope' AS scope FROM orgs WHERE id = app_uuid('org_id')`));
    return r?.scope === 'lender' || r?.scope === 'branch' ? r.scope : d.defaultOfficerScope;
  }

  return {
    async withApplicationConsent<T>(c: Context<AppEnv>, applicationId: ApplicationId, fn: (a: ApplicationAccessCtx) => Promise<T>): Promise<T> {
      const u = c.var.orgUser;
      if (!u || u.orgKind !== 'lender' || !u.can('portal.applicants.view') || !/^[0-9a-f-]{36}$/i.test(applicationId)) return notFound();
      const branchOnly = u.roles.includes('loan_officer') && !u.roles.includes('risk_manager') && (await officerScope(u)) === 'branch';
      const plane = d.planes().webPlane();
      return plane.db.withRole('app_lender', u.claims(), async (tx: Tx) => {
        const app = await tx.maybeOne<AppRow>(sql`SELECT id, lender_id, branch_id, application_ref, borrower_id, consent_id FROM loan_applications
          WHERE id = ${applicationId} AND lender_id = app_lender_id()`);
        if (!app) return notFound();
        if (branchOnly && (!u.branchId || app.branch_id !== u.branchId)) return notFound();
        await tx.setClaim('consent_id', app.consent_id);
        const cs = await tx.maybeOne<ConsentRow>(sql`SELECT status, expires_at, scope_tokens, purpose_code, (status = 'active' AND expires_at > app_now()) AS effective
          FROM consent_state WHERE consent_id = ${app.consent_id} AND lender_id = app_lender_id() AND direction = 'outbound'`);
        if (!cs || !cs.effective) return notFound();
        const scopes = cs.scope_tokens.filter(isOutboundScope);
        const applicantId = d.ids.applicantId(app.lender_id, app.borrower_id) as ApplicantId;
        const ref = d.reference();
        let lenderName = 'Entidad';
        try { lenderName = ref.grantee(app.lender_id).displayName; } catch { /* reference copy missing: generic label */ }
        let branchName: string | null = null;
        if (u.branchId) { try { branchName = ref.branch(u.branchId).name; } catch { branchName = null; } }
        const label = lenderActorLabel(lenderName, u, branchName);
        const ctx: ApplicationAccessCtx = {
          tx, applicationId: app.id, consentId: app.consent_id, borrowerId: app.borrower_id, applicantId, lenderId: app.lender_id,
          scopes, purpose: cs.purpose_code, applicationRef: app.application_ref, consentExpiresAt: cs.expires_at,
          recordAccess: (action, shown) => d.audit.recordDataAccess(tx, {
            action, outcome: 'success', actor: { type: 'lender_user', id: u.orgUserId, orgId: u.orgId, label },
            subjectBorrowerId: app.borrower_id, consentId: app.consent_id, purposeCode: cs.purpose_code,
            dataScopes: shown.filter((s) => scopes.includes(s)), visibleToBorrower: true, resource: { type: 'loan_application', id: app.id },
          }),
          readSections: (requested, query) => {
            const x = d.context();
            return readScopedSections({
              providers: d.providers,
              base: { tx, lenderId: app.lender_id, consentId: app.consent_id, borrowerId: app.borrower_id, applicantId, channel: 'portal', platform: x.platform, services: x.services },
              granted: scopes, requested, ...(query ? { query } : {}),
            });
          },
        };
        return fn(ctx);
      });
    },
  };
}
