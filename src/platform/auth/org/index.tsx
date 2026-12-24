// Org-user authentication (§6.2): enrollment by invitation only (72 h, single use), passkeys with user verification
// (no password or SMS path: MFA coverage is 100 % by construction), discoverable-credential login at /entrar,
// sessions, fresh assertion (≤ 5 min) for sensitive actions, permissions from ROLE_PERMISSIONS, logout, and
// OrgAuthService (invite with two-person requests for privileged roles, same-day offboarding: one control-plane
// transaction, then the BO-B staff-device markers and emergency mirror rows).
import { randomBytes } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { AppError } from '../../../contracts/errors.ts';
import type { AppEnv, OrgUserCtx } from '../../../contracts/http.ts';
import type { JobDef, RouteBuilder } from '../../../contracts/module.ts';
import type { OrgAuthService, Tx } from '../../../contracts/platform.ts';
import type { OrgId, OrgUserId, Uuid } from '../../../contracts/primitives.ts';
import { ROUTES, href } from '../../../contracts/routes.ts';
import type { OrgKind, OrgRole, Permission } from '../../../contracts/vocab.ts';
import { safeEqual, sha256 } from '../../crypto/hash.ts';
import { sql } from '../../db/sql.ts';
import { scratch, setScratch } from '../../http/context.ts';
import { clearCookie } from '../../http/cookies.ts';
import { FLOW_COOKIES, ensureFlow, flowBinding } from '../../http/flow.ts';
import type { SessionLayer } from '../../http/app.ts';
import type { PageGuards } from '../../http/routeBuilder.ts';
import { StatusView, renderPage } from '../../http/views.tsx';
import { LayoutFor } from '../../ui/layouts.tsx';
import { rateTake, RateLimitedError, ORG_SESSION_LIMIT } from '../../security/rateLimit.ts';
import { v } from '../../validation/index.ts';
import { issueStaffMarkerToken } from '../borrower/staffMarker.ts';
import { ORG_GUARDS, type OrgGuards } from '../guards.ts';
import {
  CHALLENGE_TTL_MS, assertionCredentialId, authenticationOptions, clientChallenge, newChallenge, registrationOptions, verifyAssertion, verifyRegistration,
} from '../webauthn.ts';
import { actorTypeOf, appForOrgKind, rolesValidFor, sodConflicts, TWO_PERSON_ROLES } from './permissions.ts';
import { createOrgSession, loadOrgSession, revokeOrgSessions, sessionCookieOf, sysClaims, type OrgAuthDeps } from './sessions.ts';
import { localized } from '../../i18n/index.ts';

export * from './permissions.ts';
export { ORG_IDLE_MS, ORG_ABSOLUTE_MS, revokeOrgSessions, type OrgAuthDeps } from './sessions.ts';

export const INVITE_TTL_MS = 72 * 3_600_000;

/** Audit reference of a passkey credential: 'cr:' + the first 16 base64url characters of its id. The prefix keeps the
 *  value starting with a letter (base64url may start with '-' or '_'), and a run of 7+ digits is cut to 6, so the value
 *  always passes the audit detail rule (§18.1). Without it ~3 % of enrollments failed with a 500. */
export const credentialRef = (credentialId: Buffer): string => `cr:${credentialId.toString('base64url').slice(0, 16).replace(/\d{7,}/g, (m) => m.slice(0, 6))}`;
export const FRESH_ASSERTION_MAX_S = 300;

export const ORG_COPY_ES = {
  loginTitle: 'Entrar',
  loginButton: 'Entrar con llave de acceso',
  loginHelp: 'Usa la llave de acceso (huella o PIN del equipo) que registraste.',
  loginFailed: 'No pudimos confirmar tu llave de acceso. Intenta otra vez.',
  reauth: 'Confirma otra vez con tu llave de acceso para seguir.',
  entering: 'Entrando…',
  continue: 'Continuar',
  inviteTitle: 'Activa tu cuenta',
  inviteName: 'Tu nombre completo',
  inviteAup: 'Leí y acepto la política de uso aceptable.',
  inviteButton: 'Registrar mi llave de acceso',
  inviteSecond: 'Te recomendamos registrar una segunda llave de acceso cuando entres.',
  inviteInvalid: 'Esta invitación no es válida o ya venció. Pide una nueva a tu administrador.',
  loggedOut: 'Cerraste sesión.',
  loginAgain: 'Entrar otra vez',
  travelRefused: 'No pudimos confirmar tu entrada. Avisamos al equipo de seguridad.',
} as const;
const ORG_COPY = localized(ORG_COPY_ES, {
  loginTitle: 'Sign in',
  loginButton: 'Sign in with a passkey',
  loginHelp: 'Use the passkey (fingerprint or device PIN) you registered.',
  loginFailed: 'We could not confirm your passkey. Try again.',
  reauth: 'Confirm again with your passkey to continue.',
  entering: 'Signing in…',
  continue: 'Continue',
  inviteTitle: 'Activate your account',
  inviteName: 'Your full name',
  inviteAup: 'I have read and accept the acceptable use policy.',
  inviteButton: 'Register my passkey',
  inviteSecond: 'We recommend registering a second passkey after you sign in.',
  inviteInvalid: 'This invitation is not valid or has expired. Ask your administrator for a new one.',
  loggedOut: 'You signed out.',
  loginAgain: 'Sign in again',
  travelRefused: 'We could not confirm your sign-in. We told the security team.',
});

export interface PlatformOrgAuthService extends OrgAuthService {
  /** Creates the invite row + ORG_INVITE e-mail inside a ctl_system tx (after a two-person approval too). */
  createInvite(tx: Tx, input: { orgId: OrgId; email: string; roles: readonly OrgRole[]; branchId?: Uuid | null; createdBy: OrgUserId | null }): Promise<{ inviteId: Uuid }>;
  /** BO-B side of offboarding (markers + emergency mirror), idempotent; retried by auth.offboard_sync. */
  offboardDataPlane(userId: OrgUserId): Promise<void>;
}

export interface OrgAuth {
  service: PlatformOrgAuthService;
  /** Session layer, page guards and guards of one org listener. */
  layer(app: 'partner' | 'console'): { session: SessionLayer; pageGuards: PageGuards; guards: OrgGuards };
  registerRoutes(r: RouteBuilder, app: 'partner' | 'console'): void;
  /** auth.offboard_sync (every 5 min): BO-B markers / mirror rows of offboarded users (§15.7 "retried until done"). */
  offboardSyncJob: JobDef;
}

const orgOriginOf = (d: OrgAuthDeps, app: 'partner' | 'console'): string => (app === 'partner' ? d.origins.partner : d.origins.console);
const HOME: Readonly<Record<'partner' | 'console', string>> = { partner: '/p/inicio', console: '/c/inicio' };
const NEXT_RE: Readonly<Record<'partner' | 'console', RegExp>> = { partner: /^\/(p|g)\/[A-Za-z0-9/_-]*$/, console: /^\/c\/[A-Za-z0-9/_-]*$/ };
const homeFor = (kind: OrgKind): string => (kind === 'gremio' ? '/g/inicio' : kind === 'lender' ? '/p/inicio' : '/c/inicio');

/** Options JSON for the page's data attribute (Hono JSX escapes it). */
const optionsAttr = (o: unknown): string => JSON.stringify(o);

export function createOrgAuth(d: OrgAuthDeps): OrgAuth {
  const now = () => d.clock.now();

  // ── guards ────────────────────────────────────────────────────────────────────────────────────
  function requireOrgUser(o: { app: 'partner' | 'console'; anyRole?: readonly OrgRole[]; permission?: Permission }): MiddlewareHandler<AppEnv> {
    return async (c, next) => {
      const u = c.var.orgUser;
      if (!u || u.app !== o.app) throw new AppError('auth.required', 401, 'err.auth.required');
      if (o.anyRole && !o.anyRole.some((r) => u.roles.includes(r))) throw new AppError('permission.denied', 403, 'err.permission.denied');
      if (o.permission && !u.can(o.permission)) throw new AppError('permission.denied', 403, 'err.permission.denied');
      const role = u.orgKind === 'lender' ? 'app_lender' : u.orgKind === 'platform' ? 'app_staff' : 'app_public';
      const prefix = u.orgKind === 'lender' ? 'lnd' : u.orgKind === 'platform' ? 'stf' : 'pub';
      const t = await d.plane().db.withRole(role, u.claims(), (tx) => rateTake(tx, `${prefix}:s:${u.sessionId}`, ORG_SESSION_LIMIT.capacity, ORG_SESSION_LIMIT.refillPerSec));
      if (!t.allowed) throw new RateLimitedError(t.retryAfterS);
      await next();
    };
  }
  function requireFreshAssertion(maxAgeSec = FRESH_ASSERTION_MAX_S): MiddlewareHandler<AppEnv> {
    return async (c, next) => {
      const u = c.var.orgUser;
      if (!u) throw new AppError('auth.required', 401, 'err.auth.required');
      if (now().getTime() - u.freshAssertionAt.getTime() > maxAgeSec * 1000) throw new AppError('auth.fresh_assertion_required', 401, 'err.auth.fresh_assertion_required');
      await next();
    };
  }
  const guards: OrgGuards = { requireOrgUser, requireFreshAssertion };

  function layer(app: 'partner' | 'console') {
    const spec = FLOW_COOKIES[app]!;
    const hmac = (x: Buffer): Buffer => d.control.kms.hmac('session', x);
    const session: SessionLayer = {
      middleware: async (c, next) => {
        setScratch(c, ORG_GUARDS, guards);
        const u = await loadOrgSession(d, c, app);
        if (u) c.set('orgUser', u);
        await next();
        if (scratch<boolean>(c, 'clearSiteData')) c.res.headers.set('Clear-Site-Data', '"cache", "storage"');
      },
      csrfBinding: (c) => (c.var.orgUser ? `sid:${c.var.orgUser.sessionId}` : flowBinding(c, spec)),
    };
    const pageGuards: PageGuards = {
      preAuth: () => async (c, next) => { ensureFlow(c, spec, hmac); await next(); },
      borrower: () => { throw new AppError('internal', 500, 'err.internal', { guard: 'borrower_on_org_listener' }); },
      borrowerConsentCapable: () => { throw new AppError('internal', 500, 'err.internal', { guard: 'borrower_on_org_listener' }); },
      org: (permission) => requireOrgUser({ app, permission }),
    };
    return { session, pageGuards, guards };
  }

  // ── service ───────────────────────────────────────────────────────────────────────────────────
  const userRow = (tx: Tx, id: string) => tx.maybeOne<{ id: OrgUserId; org_id: OrgId; email: string; status: string; roles: OrgRole[]; offboard_requested_at: Date | null; kind: OrgKind }>(
    sql`SELECT u.id, u.org_id, u.email, u.status, u.roles, u.offboard_requested_at, o.kind FROM org_users u JOIN orgs o ON o.id = u.org_id WHERE u.id = ${id}`);

  /** May `by` manage (offboard, kill sessions of) user `u`? Platform: users.offboard / users.manage; lender admin: own org. */
  const mayManage = (by: OrgUserCtx, u: { org_id: OrgId }, platformPerm: Permission): boolean =>
    by.can(platformPerm) || (by.can('portal.users.manage') && by.orgId === u.org_id);

  async function createInvite(tx: Tx, i: { orgId: OrgId; email: string; roles: readonly OrgRole[]; branchId?: Uuid | null; createdBy: OrgUserId | null }): Promise<{ inviteId: Uuid }> {
    const org = await tx.maybeOne<{ kind: OrgKind; status: string }>(sql`SELECT kind, status FROM orgs WHERE id = ${i.orgId}`);
    if (!org || org.status !== 'active') throw new AppError('not_found', 404, 'err.not_found');
    if (!rolesValidFor(org.kind, i.roles) || sodConflicts(i.roles).length) throw new AppError('validation.failed', 400, 'err.validation.failed');
    const token = randomBytes(32).toString('base64url');
    const id = d.ids.uuid();
    const at = now();
    await tx.execute(sql`INSERT INTO org_invites (id, org_id, email, roles, branch_id, token_hash, expires_at, created_by, created_at)
      VALUES (${id}, ${i.orgId}, ${i.email.toLowerCase()}, ${[...i.roles]}::text[], ${i.branchId ?? null}, ${sha256(token)}, ${new Date(at.getTime() + INVITE_TTL_MS)}, ${i.createdBy}, ${at})`);
    const link = `${orgOriginOf(d, appForOrgKind(org.kind))}${href(ROUTES.partner.invite, { token })}`;
    await d.notify.enqueueOrgIn(tx, { templateId: 'ORG_INVITE', toEmail: i.email, params: { link } });
    await d.audit.append(tx, { action: 'org_user.invited', outcome: 'success', actor: i.createdBy ? { type: 'staff', id: i.createdBy } : { type: 'system' },
      resource: { type: 'org_invite', id }, details: { org_id: i.orgId, roles: [...i.roles].sort().join('/') } });
    return { inviteId: id };
  }

  async function offboardDataPlane(userId: OrgUserId): Promise<void> {
    const at = now();
    await d.plane().db.withRole('app_system', sysClaims(null, 'auth.offboard_sync'), async (tx) => {
      await tx.execute(sql`UPDATE staff_device_markers SET revoked_at = ${at} WHERE org_user_id = ${userId} AND revoked_at IS NULL`);
      await tx.execute(sql`DELETE FROM emergency_access_mirror WHERE staff_id = ${userId}`);
    });
  }

  const service: PlatformOrgAuthService = {
    createInvite,
    offboardDataPlane,

    async invite(by, input) {
      const email = input.email.trim().toLowerCase();
      if (!/^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email)) throw new AppError('validation.failed', 400, 'err.validation.failed');
      return d.control.db.withRole('ctl_system', sysClaims(null, 'auth.org_invite'), async (tx) => {
        const org = await tx.maybeOne<{ kind: OrgKind }>(sql`SELECT kind FROM orgs WHERE id = ${input.orgId} AND status = 'active'`);
        if (!org) throw new AppError('not_found', 404, 'err.not_found');
        const ownLender = by.can('portal.users.manage') && by.orgId === input.orgId && org.kind === 'lender';
        if (!by.can('users.manage') && !ownLender) throw new AppError('permission.denied', 403, 'err.permission.denied');
        if (!rolesValidFor(org.kind, input.roles) || sodConflicts(input.roles).length) throw new AppError('validation.failed', 400, 'err.validation.failed');
        if (input.roles.some((r) => TWO_PERSON_ROLES.includes(r))) {
          const id = d.ids.uuid();
          await tx.execute(sql`INSERT INTO settings_change_requests (id, kind, target_ref, payload, requested_by, requested_at, status)
            VALUES (${id}, 'org_user.role_grant', ${email}, ${{ org_id: input.orgId, email, roles: [...input.roles], branch_id: input.branchId ?? null }}::jsonb,
              ${by.orgUserId}, ${now()}, 'pending')`);
          await d.audit.append(tx, { action: 'settings.change.requested', outcome: 'success', actor: { type: actorTypeOf(by.orgKind), id: by.orgUserId, orgId: by.orgId },
            resource: { type: 'settings_change_request', id }, details: { kind: 'org_user.role_grant' } });
          return { changeRequestId: id };
        }
        return createInvite(tx, { orgId: input.orgId, email, roles: input.roles, branchId: input.branchId ?? null, createdBy: by.orgUserId });
      });
    },

    async requestOffboarding(userId, by) {
      await d.control.db.withRole('ctl_system', sysClaims(null, 'auth.offboard_request'), async (tx) => {
        const u = await userRow(tx, userId);
        if (!u || !mayManage(by, u, 'users.offboard')) throw new AppError('not_found', 404, 'err.not_found');
        await tx.execute(sql`UPDATE org_users SET offboard_requested_at = coalesce(offboard_requested_at, ${now()}) WHERE id = ${userId}`);
      });
    },

    async offboard(userId, reason, by) {
      const at = now();
      await d.control.db.withRole('ctl_system', sysClaims(null, 'auth.offboard'), async (tx) => {
        const u = await userRow(tx, userId);
        if (!u || !mayManage(by, u, 'users.offboard') || u.id === by.orgUserId) throw new AppError('not_found', 404, 'err.not_found');
        if (u.status === 'offboarded') return;
        await revokeOrgSessions(tx, userId, 'offboarded', at);
        await tx.execute(sql`UPDATE webauthn_credentials SET revoked_at = ${at} WHERE org_user_id = ${userId} AND revoked_at IS NULL`);
        await tx.execute(sql`UPDATE org_invites SET revoked_at = ${at} WHERE email = ${u.email.toLowerCase()} AND accepted_at IS NULL AND revoked_at IS NULL`);
        await tx.execute(sql`UPDATE emergency_access_grants SET status = 'revoked', revoked_at = ${at} WHERE requester_id = ${userId}
          AND status IN ('requested', 'approved', 'active')`);
        await tx.execute(sql`UPDATE org_users SET status = 'offboarded', offboarded_at = ${at}, offboarded_by = ${by.orgUserId}, offboard_reason = ${reason.slice(0, 200)}
          WHERE id = ${userId}`);
        const delay = u.offboard_requested_at ? Math.max(0, Math.round((at.getTime() - u.offboard_requested_at.getTime()) / 1000)) : 0;
        await d.audit.append(tx, { action: 'org_user.offboarded', outcome: 'success', actor: { type: actorTypeOf(by.orgKind), id: by.orgUserId, orgId: by.orgId },
          resource: { type: 'org_user', id: userId }, details: { reason_code: 'offboarded', requested_at_delay_s: delay } });
      });
      for (let attempt = 1; attempt <= 3; attempt++) {
        try { await offboardDataPlane(userId); return; } catch (e) { d.log?.error('auth.offboard_data_plane_failed', { org_user_id: userId, attempt }, e); }
      }
    },

    async revokeSessions(userId, by) {
      return d.control.db.withRole('ctl_system', sysClaims(null, 'auth.org_revoke_sessions'), async (tx) => {
        const u = await userRow(tx, userId);
        if (!u || !mayManage(by, u, 'users.offboard')) throw new AppError('not_found', 404, 'err.not_found');
        const n = await revokeOrgSessions(tx, userId, 'admin_revoke', now());
        await d.audit.append(tx, { action: 'auth.org.session_revoked', outcome: 'success', actor: { type: actorTypeOf(by.orgKind), id: by.orgUserId, orgId: by.orgId },
          details: { reason: 'admin_revoke' } });
        return n;
      });
    },
  };

  // ── pages: /entrar, /invitacion/:token, /salir ─────────────────────────────────────────────
  function enterPage(c: Context<AppEnv>, app: 'partner' | 'console', u: OrgUserCtx | { orgUserId: string; orgKind: OrgKind }, next: string | null): Promise<Response> {
    const token = issueStaffMarkerToken(d.webKms(), d.clock, u.orgUserId);
    const back = `${orgOriginOf(d, app)}${next ?? homeFor(u.orgKind)}`;
    const to = `${d.origins.web}${ROUTES.web.staffMarker.path}?${new URLSearchParams({ t: token, next: back }).toString()}`;
    return renderPage(c, (
      <LayoutFor c={c} title={ORG_COPY.entering} bare refreshTo={to}>
        <h1>{ORG_COPY.entering}</h1>
        <p><a href={to}>{ORG_COPY.continue}</a></p>
      </LayoutFor>
    ));
  }

  async function loginFailed(c: Context<AppEnv>, app: 'partner' | 'console', reason: string, user?: { id: string; orgId: string; kind: OrgKind }): Promise<void> {
    await d.audit.appendDetached('control', { action: 'auth.org.login_failed', outcome: 'failure',
      actor: user ? { type: actorTypeOf(user.kind), id: user.id, orgId: user.orgId } : { type: 'public' }, details: { app, reason } }, { requestId: c.var.requestId });
  }

  function registerRoutes(r: RouteBuilder, app: 'partner' | 'console'): void {
    const R = app === 'partner' ? ROUTES.partner : ROUTES.console;
    const origin = () => orgOriginOf(d, app);

    r.get(R.login, { guard: 'pre_auth', schema: { query: v.object({ next: v.optional(v.relativePath(NEXT_RE[app])), reauth: v.optional(v.literal('1')) }) } }, async (c) => {
      const challenge = newChallenge();
      const id = d.ids.uuid();
      await d.control.db.withRole('ctl_system', sysClaims(c, 'auth.org_login'), (tx) => tx.execute(sql`INSERT INTO webauthn_challenges
        (id, purpose, app, challenge, expires_at, created_at) VALUES (${id}, 'authenticate', ${app}, ${challenge}, ${new Date(now().getTime() + CHALLENGE_TTL_MS)}, ${now()})`));
      const opts = await authenticationOptions({ origin: origin(), challenge });
      const reauth = c.req.query('reauth') === '1';
      return renderPage(c, (
        <LayoutFor c={c} title={ORG_COPY.loginTitle} bare scripts={['/static/js/webauthn.js']}>
          <h1>{reauth ? ORG_COPY.reauth : ORG_COPY.loginTitle}</h1>
          <form method="post" action={R.login.path} class="webauthn-login" data-options={optionsAttr(opts)}>
            <input type="hidden" name="_csrf" value={c.var.csrfToken ?? ''} />
            <input type="hidden" name="challenge_id" value={id} />
            <input type="hidden" name="credential" value="" />
            {c.req.query('next') ? <input type="hidden" name="next" value={c.req.query('next')} /> : null}
            {reauth ? <input type="hidden" name="reauth" value="1" /> : null}
            <p>{ORG_COPY.loginHelp}</p>
            <button type="submit">{ORG_COPY.loginButton}</button>
          </form>
        </LayoutFor>
      ));
    });

    r.post(R.login, { guard: 'pre_auth', schema: { body: v.object({ challenge_id: v.uuid(), credential: v.string({ max: 8000 }), next: v.optional(v.relativePath(NEXT_RE[app])),
      reauth: v.optional(v.literal('1')) }) } }, async (c) => {
      const body = (await c.req.parseBody()) as Record<string, string | undefined>;
      let response: unknown;
      try { response = JSON.parse(body.credential ?? ''); } catch { response = null; }
      const credId = assertionCredentialId(response);
      const sent = clientChallenge(response);
      const at = now();
      const fail = async (reason: string, user?: { id: string; orgId: string; kind: OrgKind }) => {
        await loginFailed(c, app, reason, user);
        return renderPage(c, (
          <LayoutFor c={c} title={ORG_COPY.loginFailed} bare>
            <StatusView message={ORG_COPY.loginFailed} homeHref={R.login.path} homeLabel={ORG_COPY.loginAgain} />
          </LayoutFor>), 401);
      };
      if (!credId || !sent) return fail('malformed');
      const found = await d.control.db.withRole('ctl_system', sysClaims(c, 'auth.org_login'), async (tx) => {
        const ch = await tx.maybeOne<{ id: Uuid; challenge: Buffer }>(sql`SELECT id, challenge FROM webauthn_challenges WHERE id = ${body.challenge_id as string}
          AND purpose = 'authenticate' AND app = ${app} AND used_at IS NULL AND expires_at > ${at}`);
        if (!ch || !safeEqual(ch.challenge, sent)) return null;
        await tx.execute(sql`UPDATE webauthn_challenges SET used_at = ${at} WHERE id = ${ch.id}`);
        const cred = await tx.maybeOne<{ id: Uuid; public_key: Buffer; sign_count: number; org_user_id: OrgUserId; status: string; org_id: OrgId; kind: OrgKind; org_status: string }>(
          sql`SELECT w.id, w.public_key, w.sign_count, w.org_user_id, u.status, u.org_id, o.kind, o.status AS org_status
            FROM webauthn_credentials w JOIN org_users u ON u.id = w.org_user_id JOIN orgs o ON o.id = u.org_id
            WHERE w.credential_id = ${credId} AND w.revoked_at IS NULL`);
        return { ch, cred };
      });
      if (!found) return fail('challenge');
      const cred = found.cred;
      if (!cred) return fail('unknown_credential');
      const user = { id: cred.org_user_id, orgId: cred.org_id, kind: cred.kind };
      if (cred.status !== 'active' || cred.org_status !== 'active' || appForOrgKind(cred.kind) !== app) return fail('not_active', user);
      const ok = await verifyAssertion({ response, challenge: found.ch.challenge, origin: origin(), credential: { id: credId, publicKey: cred.public_key, counter: Number(cred.sign_count) } });
      if (!ok) return fail('assertion', user);
      const existing = c.var.orgUser;
      const reauth = body.reauth === '1' && existing && existing.orgUserId === cred.org_user_id;
      const ip = d.clientIp(c);
      const geo = d.geoip.lookup(ip);
      const travel = await d.control.db.withRole('ctl_system', sysClaims(c, 'auth.org_login'), async (tx) => {
        await tx.execute(sql`UPDATE webauthn_credentials SET sign_count = ${ok.newCounter}, last_used_at = ${at} WHERE id = ${cred.id}`);
        if (reauth && existing) {
          await tx.execute(sql`UPDATE org_sessions SET fresh_assertion_at = ${at} WHERE id = ${existing.sessionId}`);
          await d.audit.append(tx, { action: 'auth.org.fresh_assertion', outcome: 'success', actor: { type: actorTypeOf(cred.kind), id: cred.org_user_id, orgId: cred.org_id }, details: { app } });
          return { refused: false };
        }
        // A05: two countries within 2 h → revoke every session of the user (incl. this login) and alert
        const prev = await tx.maybeOne<{ geo_country: string | null }>(sql`SELECT geo_country FROM org_sessions WHERE org_user_id = ${cred.org_user_id}
          AND created_at > ${new Date(at.getTime() - 2 * 3_600_000)} AND geo_country IS NOT NULL ORDER BY created_at DESC LIMIT 1`);
        if (prev?.geo_country && geo && prev.geo_country !== geo.country) {
          await revokeOrgSessions(tx, cred.org_user_id, 'impossible_travel', at);
          return { refused: true };
        }
        if (existing) await tx.execute(sql`UPDATE org_sessions SET revoked_at = ${at}, revoke_reason = 'rotated' WHERE id = ${existing.sessionId} AND revoked_at IS NULL`);
        await createOrgSession(d, c, tx, { orgUserId: cred.org_user_id, app });
        await tx.execute(sql`UPDATE org_users SET last_login_at = ${at} WHERE id = ${cred.org_user_id}`);
        await d.audit.append(tx, { action: 'auth.org.login', outcome: 'success', actor: { type: actorTypeOf(cred.kind), id: cred.org_user_id, orgId: cred.org_id }, details: { app } });
        return { refused: false };
      });
      if (travel.refused) {
        void d.alerts?.raise({ rule: 'A05', severity: 'high', dedupeKey: `travel:${cred.org_user_id}`, subject: { org_user_id: cred.org_user_id } }).catch(() => {});
        return renderPage(c, (<LayoutFor c={c} title={ORG_COPY.travelRefused} bare>
          <StatusView message={ORG_COPY.travelRefused} /></LayoutFor>), 403);
      }
      const next = body.next && NEXT_RE[app].test(body.next) ? body.next : null;
      if (reauth) return c.redirect(next ?? homeFor(cred.kind), 303);
      return enterPage(c, app, { orgUserId: cred.org_user_id, orgKind: cred.kind }, next);
    });

    const inviteParams = v.object({ token: v.string({ min: 43, max: 43, pattern: /^[A-Za-z0-9_-]{43}$/ }) });
    const lookupInvite = (c: Context<AppEnv>, token: string) => d.control.db.withRole('ctl_public', { request_id: c.var.requestId }, (tx) =>
      tx.maybeOne<{ invite_id: Uuid; org_id: OrgId; org_kind: OrgKind; email: string; roles: OrgRole[]; branch_id: Uuid | null; expires_at: Date }>(
        sql`SELECT invite_id, org_id, org_kind, email, roles, branch_id, expires_at FROM org_invite_lookup(${sha256(token)})`));
    const invalidInvite = (c: Context<AppEnv>) => renderPage(c, (<LayoutFor c={c} title={ORG_COPY.inviteInvalid} bare>
      <StatusView message={ORG_COPY.inviteInvalid} /></LayoutFor>), 404);

    r.get(R.invite, { guard: 'pre_auth', schema: { params: inviteParams } }, async (c) => {
      const token = c.req.param('token') as string;
      const inv = await lookupInvite(c, token);
      if (!inv || appForOrgKind(inv.org_kind) !== app) return invalidInvite(c);
      const challenge = newChallenge();
      const id = d.ids.uuid();
      // a pre-created `invited` row of this org + e-mail (seeded personas keep their fixed ids, §20.9) is activated in place
      const userId = await d.control.db.withRole('ctl_system', sysClaims(c, 'auth.org_invite'), async (tx) => {
        const pre = await tx.maybeOne<{ id: OrgUserId }>(sql`SELECT id FROM org_users
          WHERE email_lower = ${inv.email.toLowerCase()} AND org_id = ${inv.org_id} AND status = 'invited'`);
        const uid = pre?.id ?? (d.ids.uuid() as OrgUserId);
        await tx.execute(sql`INSERT INTO webauthn_challenges (id, purpose, org_user_id, invite_id, app, challenge, expires_at, created_at)
          VALUES (${id}, 'register', ${uid}, ${inv.invite_id}, ${app}, ${challenge}, ${new Date(now().getTime() + CHALLENGE_TTL_MS)}, ${now()})`);
        return uid;
      });
      const opts = await registrationOptions({ rpName: 'Perfil Alto', origin: origin(), userId: Buffer.from(userId.replace(/-/g, ''), 'hex'), userName: inv.email,
        userDisplayName: inv.email, challenge, residentKey: 'required' });
      return renderPage(c, (
        <LayoutFor c={c} title={ORG_COPY.inviteTitle} bare scripts={['/static/js/webauthn.js']}>
          <h1>{ORG_COPY.inviteTitle}</h1>
          <form method="post" action={href(R.invite, { token })} class="webauthn-register" data-options={optionsAttr(opts)}>
            <input type="hidden" name="_csrf" value={c.var.csrfToken ?? ''} />
            <input type="hidden" name="challenge_id" value={id} />
            <input type="hidden" name="credential" value="" />
            <label for="nombre">{ORG_COPY.inviteName}</label>
            <input id="nombre" name="nombre" type="text" maxlength={120} required autocomplete="name" />
            <label><input type="checkbox" name="acepto" value="1" required /> {ORG_COPY.inviteAup}</label>
            <button type="submit">{ORG_COPY.inviteButton}</button>
            <p>{ORG_COPY.inviteSecond}</p>
          </form>
        </LayoutFor>
      ));
    });

    r.post(R.invite, { guard: 'pre_auth', schema: { params: inviteParams, body: v.object({ challenge_id: v.uuid(), credential: v.string({ max: 12000 }),
      nombre: v.string({ min: 3, max: 120 }), acepto: v.literal('1') }) } }, async (c) => {
      const token = c.req.param('token') as string;
      const body = (await c.req.parseBody()) as Record<string, string | undefined>;
      const inv = await lookupInvite(c, token);
      if (!inv || appForOrgKind(inv.org_kind) !== app) return invalidInvite(c);
      let response: unknown;
      try { response = JSON.parse(body.credential ?? ''); } catch { response = null; }
      const sent = clientChallenge(response);
      const at = now();
      const ch = await d.control.db.withRole('ctl_public', { request_id: c.var.requestId }, (tx) => tx.maybeOne<{ id: Uuid; purpose: string; org_user_id: OrgUserId; invite_id: Uuid;
        app: string; challenge: Buffer }>(sql`SELECT id, purpose, org_user_id, invite_id, app, challenge FROM webauthn_challenge_lookup(${body.challenge_id as string})`));
      if (!ch || ch.purpose !== 'register' || ch.invite_id !== inv.invite_id || ch.app !== app || !sent || !safeEqual(ch.challenge, sent)) return invalidInvite(c);
      const cred = await verifyRegistration({ response, challenge: ch.challenge, origin: origin() });
      if (!cred) return invalidInvite(c);
      const name = (body.nombre ?? '').trim();
      const officerCode = inv.roles.includes('loan_officer') ? randomBytes(6).toString('base64url').toUpperCase().replace(/[^A-Z0-9]/g, 'X').slice(0, 6) : null;
      await d.control.db.withRole('ctl_system', sysClaims(c, 'auth.org_invite'), async (tx) => {
        await tx.execute(sql`UPDATE webauthn_challenges SET used_at = ${at} WHERE id = ${ch.id} AND used_at IS NULL`);
        const activated = await tx.execute(sql`UPDATE org_users SET full_name = ${name}, roles = ${inv.roles}::text[], branch_id = ${inv.branch_id}, status = 'active',
            mfa_enrolled_at = ${at}, officer_code = coalesce(officer_code, ${officerCode}), last_login_at = ${at}
          WHERE id = ${ch.org_user_id} AND status = 'invited' AND org_id = ${inv.org_id} AND email_lower = ${inv.email.toLowerCase()}`);
        if (activated.rowCount === 0) {
          await tx.execute(sql`INSERT INTO org_users (id, org_id, email, email_lower, full_name, roles, branch_id, status, mfa_enrolled_at, officer_code, created_by, created_at, last_login_at)
            VALUES (${ch.org_user_id}, ${inv.org_id}, ${inv.email}, ${inv.email.toLowerCase()}, ${name}, ${inv.roles}::text[], ${inv.branch_id}, 'active', ${at}, ${officerCode},
              (SELECT created_by FROM org_invites WHERE id = ${inv.invite_id}), ${at}, ${at})`);
        }
        await tx.execute(sql`INSERT INTO webauthn_credentials (id, org_user_id, credential_id, public_key, sign_count, transports, aaguid, device_type, backed_up, created_at, last_used_at)
          VALUES (${d.ids.uuid()}, ${ch.org_user_id}, ${cred.credentialId}, ${cred.publicKey}, ${cred.counter}, ${cred.transports}::text[], ${cred.aaguid}, ${cred.deviceType},
            ${cred.backedUp}, ${at}, ${at})`);
        const acc = await tx.execute(sql`UPDATE org_invites SET accepted_at = ${at}, accepted_user_id = ${ch.org_user_id} WHERE id = ${inv.invite_id} AND accepted_at IS NULL`);
        if (acc.rowCount !== 1) throw new AppError('conflict', 409, 'err.conflict');
        const actor = { type: actorTypeOf(inv.org_kind), id: ch.org_user_id, orgId: inv.org_id };
        await d.audit.append(tx, { action: 'org_user.activated', outcome: 'success', actor, resource: { type: 'org_user', id: ch.org_user_id } });
        await d.audit.append(tx, { action: 'auth.org.passkey_registered', outcome: 'success', actor, details: { credential_ref: credentialRef(cred.credentialId) } });
        await createOrgSession(d, c, tx, { orgUserId: ch.org_user_id, app });
        await d.audit.append(tx, { action: 'auth.org.login', outcome: 'success', actor, details: { app } });
      });
      return enterPage(c, app, { orgUserId: ch.org_user_id, orgKind: inv.org_kind }, null);
    });

    r.post(R.logout, { guard: 'public' }, async (c) => {
      const u = c.var.orgUser;
      if (u) {
        await d.control.db.withRole('ctl_system', sysClaims(c, 'auth.org_logout'), async (tx) => {
          await tx.execute(sql`UPDATE org_sessions SET revoked_at = ${now()}, revoke_reason = 'logout' WHERE id = ${u.sessionId} AND revoked_at IS NULL`);
          await d.audit.append(tx, { action: 'auth.org.session_revoked', outcome: 'success', actor: { type: actorTypeOf(u.orgKind), id: u.orgUserId, orgId: u.orgId },
            details: { session_id: u.sessionId, reason: 'logout' } });
        });
      }
      clearCookie(c, sessionCookieOf(app), 'Strict');
      const res = await renderPage(c, (
        <LayoutFor c={c} title={ORG_COPY.loggedOut} bare>
          <StatusView message={ORG_COPY.loggedOut} homeHref={R.login.path} homeLabel={ORG_COPY.loginAgain} />
        </LayoutFor>));
      res.headers.set('Clear-Site-Data', '"cache", "storage"');
      return res;
    });
  }

  const offboardSyncJob: JobDef = {
    name: 'auth.offboard_sync', schedule: { every: '5m' }, plane: 'data',
    runKey: ({ now: t }) => `sync:${Math.floor(t.getTime() / 300_000)}`,
    async run(ctx) {
      const users = await d.control.db.withRole('ctl_system', sysClaims(null, 'auth.offboard_sync'), (tx) =>
        tx.query<{ id: OrgUserId }>(sql`SELECT id FROM org_users WHERE status = 'offboarded' AND offboarded_at > ${new Date(ctx.now.getTime() - 7 * 86_400_000)}`));
      for (const u of users) await offboardDataPlane(u.id);
      return { stats: { users: users.length } };
    },
  };

  return { service, layer, registerRoutes, offboardSyncJob };
}

export { HOME as ORG_HOME };
