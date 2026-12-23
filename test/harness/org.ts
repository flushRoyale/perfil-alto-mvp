// Org fixtures (synthetic, §20.9): the persona orgs, branches and org users in a control test plane, and OrgUserCtx
// objects equal to what the org session layer builds (same permissions and claims), for service-level tests.
// HTTP tests log org users in through the real passkey flow instead (t.asOrgUser, createTestPlatform).
import type { OrgUserCtx } from '../../src/contracts/http.ts';
import type { OrgId, OrgUserId, Uuid } from '../../src/contracts/primitives.ts';
import { PERSONAS, type OrgPersonaKey } from '../../src/contracts/personas.ts';
import type { OrgKind, OrgRole } from '../../src/contracts/vocab.ts';
import { displayLabelOf, permissionsFor } from '../../src/platform/auth/org/permissions.ts';
import { sql } from '../../src/platform/db/sql.ts';
import type { Db } from '../../src/contracts/platform.ts';
import { claims } from './plane.ts';

type OrgKey = keyof typeof PERSONAS.orgs;
const ORG_KIND: Readonly<Record<OrgKey, OrgKind>> = { platform: 'platform', bancoa: 'lender', gremio: 'gremio' };

/** Full name of an org persona (synthetic; the label is what screens show). */
export const orgPersonaName = (k: OrgPersonaKey): string => `${PERSONAS.orgUsers[k].label.replace(/\.$/, '')} Persona`;

/** Inserts the persona orgs, Banco A's branches and every org user (ctl_system). Idempotent. */
export async function insertOrgPersonas(db: Db, o: { status?: 'active' | 'invited'; now?: Date } = {}): Promise<void> {
  const status = o.status ?? 'active';
  const now = o.now ?? new Date('2026-10-01T12:00:00.000Z');
  await db.withRole('ctl_system', claims.system('test.org_personas'), async (tx) => {
    for (const [key, org] of Object.entries(PERSONAS.orgs) as [OrgKey, (typeof PERSONAS.orgs)[OrgKey]][]) {
      await tx.execute(sql`INSERT INTO orgs (id, kind, code, display_name, plane, created_at, updated_at)
        VALUES (${org.id}, ${ORG_KIND[key]}, ${org.code}, ${org.displayName}, ${ORG_KIND[key] === 'lender' ? 'BO-B' : null}, ${now}, ${now})
        ON CONFLICT (id) DO NOTHING`);
    }
    for (const [code, b] of Object.entries(PERSONAS.orgs.bancoa.branches)) {
      await tx.execute(sql`INSERT INTO lender_branches (id, org_id, code, name, city, created_at)
        VALUES (${b.id}, ${PERSONAS.orgs.bancoa.id}, ${code}, ${b.name}, 'El Alto', ${now}) ON CONFLICT (id) DO NOTHING`);
    }
    for (const [key, u] of Object.entries(PERSONAS.orgUsers) as [OrgPersonaKey, (typeof PERSONAS.orgUsers)[OrgPersonaKey]][]) {
      const branch = 'branch' in u ? PERSONAS.orgs.bancoa.branches[u.branch].id : null;
      await tx.execute(sql`INSERT INTO org_users (id, org_id, email, email_lower, full_name, roles, branch_id, status, security_owner, mfa_enrolled_at,
          officer_code, created_at)
        VALUES (${u.id}, ${PERSONAS.orgs[u.org].id}, ${u.email}, ${u.email.toLowerCase()}, ${orgPersonaName(key)}, ${[...u.roles]}::text[], ${branch},
          ${status}, ${'securityOwner' in u && u.securityOwner === true}, ${status === 'active' ? now : null}, ${'officerCode' in u ? u.officerCode : null}, ${now})
        ON CONFLICT (id) DO NOTHING`);
    }
  });
}

/** An OrgUserCtx for a persona, as the session layer builds it (fresh assertion = `freshAt`, default now). */
export function orgUser(k: OrgPersonaKey, o: { freshAt?: Date; requestId?: string; sessionId?: Uuid; app?: 'partner' | 'console' } = {}): OrgUserCtx {
  const u = PERSONAS.orgUsers[k];
  const org = PERSONAS.orgs[u.org];
  const kind = ORG_KIND[u.org];
  const roles = [...u.roles] as OrgRole[];
  const perms = permissionsFor(roles);
  const rolesCsv = roles.join(',');
  const branchId = 'branch' in u ? (PERSONAS.orgs.bancoa.branches[u.branch].id as Uuid) : null;
  const requestId = o.requestId ?? `req_test_org_${k}`;
  return {
    orgUserId: u.id as OrgUserId, orgId: org.id as OrgId, orgKind: kind, roles, branchId, app: o.app ?? (kind === 'platform' ? 'console' : 'partner'),
    sessionId: (o.sessionId ?? '0192e0aa-0000-7000-8000-000000000001') as Uuid, freshAssertionAt: o.freshAt ?? new Date(),
    emergencyGrantId: null, securityOwner: 'securityOwner' in u && u.securityOwner === true,
    displayLabel: displayLabelOf(orgPersonaName(k)), officerCode: 'officerCode' in u ? u.officerCode : null,
    can: (p) => perms.has(p),
    claims: (extra = {}) => ({
      request_id: requestId, org_user_id: u.id, org_id: org.id, org_kind: kind, roles: rolesCsv,
      ...(kind === 'lender' ? { lender_id: org.id, actor_type: 'lender_user' as const, actor_id: u.id } : {}),
      ...(kind === 'platform' ? { staff_id: u.id, staff_roles: rolesCsv, actor_type: 'staff' as const, actor_id: u.id } : {}),
      ...(kind === 'gremio' ? { promoter_user_id: u.id, actor_type: 'public' as const } : {}),
      ...(extra.review_item_id ? { review_item_id: extra.review_item_id } : {}),
      ...(extra.support_case_id ? { support_case_id: extra.support_case_id } : {}),
      ...(extra.emergency_grant_id ? { emergency_grant_id: extra.emergency_grant_id } : {}),
      ...(extra.consent_id ? { consent_id: extra.consent_id } : {}),
    }),
  };
}
