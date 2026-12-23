// Org roles and permissions (§6.6, §15.1): ROLE_PERMISSIONS is the single source; separation of duties is enforced
// by sod_check() in the control DB and checked here before anything is written. Lender and gremio users work on
// the partner listener, platform staff on the console listener.
import { ROLE_PERMISSIONS, ROLES_BY_KIND, SOD_CONFLICTS, type OrgKind, type OrgRole, type Permission } from '../../../contracts/vocab.ts';

export const appForOrgKind = (kind: OrgKind): 'partner' | 'console' => (kind === 'platform' ? 'console' : 'partner');

export function permissionsFor(roles: readonly OrgRole[]): ReadonlySet<Permission> {
  return new Set(roles.flatMap((r) => ROLE_PERMISSIONS[r] ?? []));
}

/** Pairs of roles in the set that may not be held together (§15.1). */
export function sodConflicts(roles: readonly OrgRole[]): (readonly [OrgRole, OrgRole])[] {
  return SOD_CONFLICTS.filter(([a, b]) => roles.includes(a) && roles.includes(b));
}

/** Roles valid for an org kind (§6.6). */
export const rolesValidFor = (kind: OrgKind, roles: readonly OrgRole[]): boolean => roles.length > 0 && roles.every((r) => ROLES_BY_KIND[kind].includes(r));

/** Roles whose grant needs a second person (§6.2 step 1, A03). */
export const TWO_PERSON_ROLES: readonly OrgRole[] = ['platform_admin', 'security_officer', 'lender_admin'];

/** 'Ana Pérez' → 'Ana P.' (actor labels; never borrower data). */
export function displayLabelOf(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Usuario';
  const first = (parts[0] as string).slice(0, 30);
  const second = parts[1];
  return second ? `${first} ${second.slice(0, 1).toUpperCase()}.` : first;
}

/** The audit actor type of an org user (§18.1): lender_user, staff or promoter. */
export const actorTypeOf = (kind: OrgKind): 'lender_user' | 'staff' | 'promoter' => (kind === 'lender' ? 'lender_user' : kind === 'gremio' ? 'promoter' : 'staff');
