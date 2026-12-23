// Org-user sessions (§6.2): `__Host-pp_sid` (partner) / `__Host-cs_sid` (console), Strict, 256-bit token stored as
// SHA-256 in control org_sessions; idle 15 min (partner) / 10 min (console), absolute 8 h, rotated at login,
// fresh_assertion_at = the last user-verified passkey assertion. Idle expiry also sends Clear-Site-Data.
import { randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import type { Kms, GeoIp } from '../../../contracts/adapters.ts';
import type { AppEnv, OrgUserCtx } from '../../../contracts/http.ts';
import type { AlertService, Clock, ControlPlaneHandle, Logger, PlaneHandle, Tx } from '../../../contracts/platform.ts';
import type { OrgId, OrgUserId, Uuid } from '../../../contracts/primitives.ts';
import type { OrgKind, OrgRole } from '../../../contracts/vocab.ts';
import type { PlatformAuditService } from '../../audit/service.ts';
import type { PlatformFieldCrypto } from '../../crypto/field.ts';
import { sha256 } from '../../crypto/hash.ts';
import { sql } from '../../db/sql.ts';
import { setScratch, scratch } from '../../http/context.ts';
import { COOKIES, clearCookie, readCookie, writeCookie } from '../../http/cookies.ts';
import type { PlatformNotifyService } from '../../notify/service.ts';
import { uaFamily } from '../borrower/deps.ts';
import { displayLabelOf, permissionsFor } from './permissions.ts';

export const ORG_IDLE_MS: Readonly<Record<'partner' | 'console', number>> = { partner: 15 * 60_000, console: 10 * 60_000 };
export const ORG_ABSOLUTE_MS = 8 * 3_600_000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export interface OrgAuthDeps {
  control: ControlPlaneHandle;
  /** The web plane (staff-device markers, rate limits, emergency mirror). */
  plane: () => PlaneHandle;
  /** Web plane KMS (staff-marker tokens). */
  webKms: () => Kms;
  crypto: PlatformFieldCrypto;
  clock: Clock;
  ids: { uuid(): Uuid };
  audit: PlatformAuditService;
  notify: PlatformNotifyService;
  geoip: GeoIp;
  origins: { web: string; partner: string; console: string };
  launchMode: 'dev' | 'staging' | 'pilot';
  clientIp: (c: Context<AppEnv>) => string;
  alerts?: Pick<AlertService, 'raise'>;
  log?: Logger;
}

export const sessionCookieOf = (app: 'partner' | 'console') => (app === 'partner' ? COOKIES.partnerSession : COOKIES.consoleSession);

export interface OrgSessionRow {
  session_id: Uuid; org_user_id: OrgUserId; app: 'partner' | 'console'; idle_expires_at: Date; absolute_expires_at: Date; revoked_at: Date | null;
  fresh_assertion_at: Date; emergency_grant_id: Uuid | null; ua_family: string | null; org_id: OrgId; org_kind: OrgKind; roles: OrgRole[]; branch_id: Uuid | null;
  status: string; security_owner: boolean; full_name: string; officer_code: string | null; org_status: string;
}

export function orgUserContext(c: Context<AppEnv>, r: OrgSessionRow): OrgUserCtx {
  const perms = permissionsFor(r.roles);
  const rolesCsv = r.roles.join(',');
  return {
    orgUserId: r.org_user_id, orgId: r.org_id, orgKind: r.org_kind, roles: r.roles, branchId: r.branch_id, app: r.app, sessionId: r.session_id,
    freshAssertionAt: r.fresh_assertion_at, emergencyGrantId: r.emergency_grant_id, securityOwner: r.security_owner,
    displayLabel: displayLabelOf(r.full_name), officerCode: r.officer_code,
    can: (p) => perms.has(p),
    claims: (extra = {}) => ({
      request_id: c.var.requestId, org_user_id: r.org_user_id, org_id: r.org_id, org_kind: r.org_kind, roles: rolesCsv,
      ...(r.org_kind === 'lender' ? { lender_id: r.org_id, actor_type: 'lender_user' as const, actor_id: r.org_user_id } : {}),
      ...(r.org_kind === 'platform' ? { staff_id: r.org_user_id, staff_roles: rolesCsv, actor_type: 'staff' as const, actor_id: r.org_user_id } : {}),
      ...(r.org_kind === 'gremio' ? { promoter_user_id: r.org_user_id, actor_type: 'public' as const } : {}),
      ...(extra.review_item_id ? { review_item_id: extra.review_item_id } : {}),
      ...(extra.support_case_id ? { support_case_id: extra.support_case_id } : {}),
      ...(extra.emergency_grant_id ?? r.emergency_grant_id ? { emergency_grant_id: (extra.emergency_grant_id ?? r.emergency_grant_id) as string } : {}),
      ...(extra.consent_id ? { consent_id: extra.consent_id } : {}),
    }),
  };
}

const SESSION_SELECT = sql`SELECT s.id AS session_id, s.org_user_id, s.app, s.idle_expires_at, s.absolute_expires_at, s.revoked_at, s.fresh_assertion_at,
    s.emergency_grant_id, s.ua_family, u.org_id, o.kind AS org_kind, u.roles, u.branch_id, u.status, u.security_owner, u.full_name, u.officer_code,
    o.status AS org_status
  FROM org_sessions s JOIN org_users u ON u.id = s.org_user_id JOIN orgs o ON o.id = u.org_id`;

export const sysClaims = (c: Context<AppEnv> | null, job: string) => ({ request_id: c?.var.requestId ?? `req_${job}`, job });

/** Soft-loads the org session of this listener (session middleware). */
export async function loadOrgSession(d: OrgAuthDeps, c: Context<AppEnv>, app: 'partner' | 'console'): Promise<OrgUserCtx | null> {
  const name = sessionCookieOf(app);
  const token = scratch<string>(c, `orgsid:${app}`) ?? readCookie(c, name);
  if (!token || !TOKEN.test(token)) return null;
  const now = d.clock.now();
  const ua = uaFamily(c.req.header('user-agent'));
  const r = await d.control.db.withRole('ctl_system', sysClaims(c, 'auth.org_session'), async (tx) => {
    const row = await tx.maybeOne<OrgSessionRow>(sql`${SESSION_SELECT} WHERE s.token_hash = ${sha256(token)}`);
    if (!row || row.revoked_at || row.app !== app || row.status !== 'active' || row.org_status !== 'active') return { row: null, idle: false };
    if (row.absolute_expires_at <= now) return { row: null, idle: false };
    if (row.idle_expires_at <= now) return { row: null, idle: true };
    if (row.ua_family && row.ua_family !== ua) {
      await tx.execute(sql`UPDATE org_sessions SET revoked_at = ${now}, revoke_reason = 'ua_change' WHERE id = ${row.session_id}`);
      return { row: null, idle: false, uaChange: row };
    }
    await tx.execute(sql`UPDATE org_sessions SET last_seen_at = ${now},
      idle_expires_at = least(${new Date(now.getTime() + ORG_IDLE_MS[app])}::timestamptz, absolute_expires_at) WHERE id = ${row.session_id}`);
    return { row, idle: false };
  });
  if (!r.row) {
    clearCookie(c, name, 'Strict');
    if (r.idle) setScratch(c, 'clearSiteData', true);
    if ('uaChange' in r && r.uaChange) {
      void d.alerts?.raise({ rule: 'A05-b', severity: 'medium', dedupeKey: `ua:${r.uaChange.session_id}`, subject: { org_user_id: r.uaChange.org_user_id, session_id: r.uaChange.session_id } }).catch(() => {});
    }
    return null;
  }
  return orgUserContext(c, r.row);
}

/** Creates an org session (ctl_system tx) and sets the cookie. */
export async function createOrgSession(d: OrgAuthDeps, c: Context<AppEnv>, tx: Tx, s: { orgUserId: OrgUserId; app: 'partner' | 'console' }): Promise<Uuid> {
  const token = randomBytes(32).toString('base64url');
  const id = d.ids.uuid();
  const now = d.clock.now();
  const ip = d.clientIp(c);
  let ipHmac: Buffer | null = null;
  try { ipHmac = d.crypto.bidxFor('control', 'ip', ip); } catch { ipHmac = null; }
  await tx.execute(sql`INSERT INTO org_sessions (id, org_user_id, app, token_hash, created_at, last_seen_at, idle_expires_at, absolute_expires_at, ip_hmac,
      ua_family, geo_country, fresh_assertion_at)
    VALUES (${id}, ${s.orgUserId}, ${s.app}, ${sha256(token)}, ${now}, ${now}, ${new Date(now.getTime() + ORG_IDLE_MS[s.app])},
      ${new Date(now.getTime() + ORG_ABSOLUTE_MS)}, ${ipHmac}, ${uaFamily(c.req.header('user-agent'))}, ${d.geoip.lookup(ip)?.country ?? null}, ${now})`);
  writeCookie(c, sessionCookieOf(s.app), token, { sameSite: 'Strict' });
  setScratch(c, `orgsid:${s.app}`, token);
  return id;
}

/** Revokes every live session of an org user (ctl_system tx). */
export async function revokeOrgSessions(tx: Tx, orgUserId: string, reason: string, at: Date, exceptId?: Uuid): Promise<number> {
  const r = await tx.execute(exceptId
    ? sql`UPDATE org_sessions SET revoked_at = ${at}, revoke_reason = ${reason} WHERE org_user_id = ${orgUserId} AND revoked_at IS NULL AND id <> ${exceptId}`
    : sql`UPDATE org_sessions SET revoked_at = ${at}, revoke_reason = ${reason} WHERE org_user_id = ${orgUserId} AND revoked_at IS NULL`);
  return r.rowCount;
}

export type { PlatformNotifyService };
