import { describe, expect, it } from 'vitest';
import { ROUTES, href, type RouteDef } from '../../src/contracts/routes.ts';
import {
  CEILING_REASONS, DECISION_REASONS, MODULE_KEYS, ROLES_BY_KIND, ROLE_PERMISSIONS, SCOPES, SOD_CONFLICTS, SYSTEM_TX_ALLOWLIST, TIER_LABELS_ES,
  type OrgRole,
} from '../../src/contracts/vocab.ts';
import { SERVICE_OWNERS } from '../../src/contracts/services.ts';
import { EVENT_PRODUCERS } from '../../src/contracts/events.ts';
import {
  AppError, IntegrityError, KeyUnavailableError, NestedTransactionError, NonCanonicalNumberError, ObjectExistsError, ObjectLockedError,
  PROBLEM_STATUS, PlaneDisabledError, ProblemError,
} from '../../src/contracts/errors.ts';
import { DEV_PIN, PERSONAS } from '../../src/contracts/personas.ts';
import { pinPolicyViolation } from '../../src/platform/crypto/pin.ts';
import { isUuid } from '../../src/platform/ids/uuidv7.ts';

const allRoutes = (): (RouteDef & { group: string; name: string })[] =>
  Object.entries(ROUTES).flatMap(([group, defs]) => Object.entries(defs).map(([name, d]) => ({ ...(d as RouteDef), group, name })));

describe('contracts (§20) runtime content', () => {
  it('route constants: app matches the group, owners are modules or foundation, (app, path) unique', () => {
    const owners = new Set<string>([...MODULE_KEYS, 'foundation']);
    const seen = new Map<string, string>();
    for (const r of allRoutes()) {
      expect(r.app, r.name).toBe(r.group);
      expect(owners.has(r.owner), r.name).toBe(true);
      expect(r.path.startsWith('/'), r.name).toBe(true);
      const k = `${r.app} ${r.path}`;
      expect(seen.get(k), `${r.name} duplicates ${seen.get(k)}`).toBeUndefined();
      seen.set(k, r.name);
    }
    expect(allRoutes().length).toBeGreaterThan(150);
  });

  it('href builds paths, encodes parameters and throws on missing ones', () => {
    expect(href(ROUTES.web.consent, { id: 'abc' })).toBe('/s/mis-datos/consentimientos/abc');
    expect(href(ROUTES.partner.applicant, { applicationId: 'a b/c' })).toBe('/p/clientes/a%20b%2Fc');
    expect(href(ROUTES.web.login, {}, { next: '/s/inicio' })).toBe('/entrar?next=%2Fs%2Finicio');
    expect(() => href(ROUTES.web.consent)).toThrow(/missing :id/);
  });

  it('services, events and system-tx labels each have one owner', () => {
    for (const owner of Object.values(SERVICE_OWNERS)) expect(MODULE_KEYS).toContain(owner);
    for (const p of Object.values(EVENT_PRODUCERS)) expect([...MODULE_KEYS, 'foundation']).toContain(p);
    for (const [k, labels] of Object.entries(SYSTEM_TX_ALLOWLIST)) for (const l of labels) expect(l.startsWith(`${k}.`)).toBe(true);
  });

  it('roles, permissions and separation of duties are consistent', () => {
    const roles = Object.values(ROLES_BY_KIND).flat();
    expect(new Set(roles).size).toBe(roles.length);
    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual([...roles].sort());
    for (const [a, b] of SOD_CONFLICTS) { expect(roles).toContain(a); expect(roles).toContain(b); expect(a).not.toBe(b); }
    const conflict = (a: OrgRole, b: OrgRole) => SOD_CONFLICTS.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
    expect(conflict('engineer', 'verification_reviewer')).toBe(true);
    expect(conflict('loan_officer', 'risk_manager')).toBe(false);
  });

  it('vocabularies: scopes, tiers, ceiling and decision reasons', () => {
    expect(Object.keys(SCOPES)).toHaveLength(12);
    expect(TIER_LABELS_ES.self_reported_doc).toBe('Declarado, con documento');
    expect(Object.keys(CEILING_REASONS)).toContain('ESCENARIO_DE_CRISIS');
    expect(DECISION_REASONS.REJ_CAPACITY.decision).toBe('rejected');
  });

  it('errors carry the documented codes and statuses', () => {
    expect(PROBLEM_STATUS.consent_revoked).toBe(403);
    expect(new ProblemError('rate_limited')).toMatchObject({ httpStatus: 429, code: 'rate_limited', userMessageKey: 'err.api' });
    expect(new KeyUnavailableError()).toMatchObject({ httpStatus: 404, code: 'not_found' });
    expect(new NestedTransactionError('BO-B')).toMatchObject({ httpStatus: 500, detail: { plane: 'BO-B' } });
    for (const e of [new PlaneDisabledError('BO-A'), new NonCanonicalNumberError('$.a'), new IntegrityError('documents'), new ObjectExistsError(), new ObjectLockedError()]) {
      expect(e).toBeInstanceOf(AppError);
    }
  });

  it('personas are synthetic and well-formed', () => {
    for (const b of Object.values(PERSONAS.borrowers)) {
      expect(isUuid(b.id)).toBe(true);
      expect(b.phone).toMatch(/^\+591[67]\d{7}$/);
    }
    for (const u of Object.values(PERSONAS.orgUsers)) expect(isUuid(u.id)).toBe(true);
    expect(pinPolicyViolation(DEV_PIN)).toBeNull();
    expect(PERSONAS.borrowers.carmen.ci).toBe(PERSONAS.borrowers.juana.ci);           // duplicate_ci scenario
  });
});
