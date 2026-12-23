// SettingsService (§15.1 "Settings changes", §20.2): runtime settings and two-person change requests.
//  - get(key) is synchronous: runtime_settings are loaded at boot (`load()`) and refreshed after every applied change;
//    a missing key falls back to SETTING_DEFAULTS.
//  - request(by, kind, …): only the requester role of that kind (lender admins only for their own lender); written as
//    ctl_system (ctl_org has no write grant), audited, and the approvers get APPROVAL_REQUESTED.
//  - approve(by, id): the approver role of that kind (the security owner for a security_officer grant), never the
//    requester (also a CHECK), with a fresh passkey assertion (≤ 5 min). The built-in appliers (alert.threshold,
//    ops.mode, lender.exports_enabled, lender.officer_scope) run in the same transaction; then every onApplied handler
//    runs (each opens its own transactions) and the request becomes `applied`. A failing handler leaves it
//    `approved` (logged + A15) and approve() rethrows.
//  - reject(by, id, note): an approver of that kind; the note is required.
import { AppError } from '../../contracts/errors.ts';
import type { OrgUserCtx } from '../../contracts/http.ts';
import type { AuditEventInput, ControlPlaneHandle, Logger, SettingsService, Tx } from '../../contracts/platform.ts';
import type { Uuid } from '../../contracts/primitives.ts';
import type { AlertCode, OrgRole, SettingsChangeKind } from '../../contracts/vocab.ts';
import type { PlatformClock } from '../clock/index.ts';
import { sql } from '../db/sql.ts';
import { ALERT_CODES } from '../alerts/catalog.ts';

export const SETTINGS_KINDS: readonly SettingsChangeKind[] = ['lender.exports_enabled', 'lender.officer_scope', 'api_client.cert_register',
  'api_client.cidrs', 'api_client.webhook', 'api_client.key_register', 'org_user.role_grant', 'ceiling.params_activate', 'ops.mode',
  'shock_period.add', 'alert.threshold', 'benchmark.activate', 'consent.archive_export'];

/** Who requests and who approves each kind (§15.1 table). */
export const SETTINGS_ROLES: { readonly [K in SettingsChangeKind]: { requester: readonly OrgRole[]; approver: readonly OrgRole[] } } = {
  'lender.exports_enabled': { requester: ['lender_admin'], approver: ['security_officer'] },
  'lender.officer_scope': { requester: ['lender_admin'], approver: ['platform_admin'] },
  'api_client.cert_register': { requester: ['platform_admin'], approver: ['security_officer'] },
  'api_client.key_register': { requester: ['platform_admin'], approver: ['security_officer'] },
  'api_client.cidrs': { requester: ['platform_admin'], approver: ['security_officer'] },
  'api_client.webhook': { requester: ['platform_admin'], approver: ['security_officer'] },
  'org_user.role_grant': { requester: ['platform_admin', 'lender_admin'], approver: ['security_officer'] },
  'ceiling.params_activate': { requester: ['compliance_officer'], approver: ['security_officer'] },
  'ops.mode': { requester: ['platform_admin'], approver: ['security_officer'] },
  'alert.threshold': { requester: ['security_officer'], approver: ['compliance_officer'] },
  'shock_period.add': { requester: ['compliance_officer'], approver: ['platform_admin'] },
  'benchmark.activate': { requester: ['compliance_officer'], approver: ['platform_admin'] },
  'consent.archive_export': { requester: ['compliance_officer'], approver: ['security_officer'] },
};

/** Defaults returned by get() when runtime_settings has no row. */
export const SETTING_DEFAULTS: Readonly<Record<string, unknown>> = { 'ops.mode': 'normal' };

export const FRESH_ASSERTION_MS = 300_000;

export interface ChangeRequestRow {
  id: Uuid; kind: SettingsChangeKind; target_ref: string; payload: Record<string, unknown>; requested_by: Uuid; requested_at: Date;
  approved_by: Uuid | null; approved_at: Date | null; status: 'pending' | 'approved' | 'rejected' | 'applied' | 'expired';
}

export interface SettingsDeps {
  control: ControlPlaneHandle;
  clock: PlatformClock;
  ids: { uuid(): Uuid };
  log?: Logger;
  /** Control-plane audit (late-bound). */
  audit: () => { append(tx: Tx, ev: AuditEventInput): Promise<unknown> };
  /** Org e-mail for APPROVAL_REQUESTED (late-bound; null = skip). */
  orgMail?: () => { enqueueOrgIn(tx: Tx, msg: { templateId: 'APPROVAL_REQUESTED'; toEmail: string; params: Readonly<Record<string, string>> }): Promise<unknown> } | null;
  consoleOrigin: () => string;
  partnerOrigin: () => string;
  alerts?: () => { raise(a: { rule: 'A15'; severity: 'medium'; dedupeKey: string; subject: Record<string, string> }): Promise<void> } | null;
}

export interface PlatformSettingsService extends SettingsService {
  /** (Re)loads runtime_settings into the in-memory cache (boot, after changes, tests). */
  load(): Promise<void>;
  /** Pending/approved requests (console pages, tools). */
  list(o?: { status?: ChangeRequestRow['status']; kind?: SettingsChangeKind }): Promise<readonly ChangeRequestRow[]>;
  /** Re-runs the onApplied handlers of approved-but-not-applied requests (retry after a failure). */
  applyPending(): Promise<number>;
}

const ctl = (job: string) => ({ request_id: `req_settings_${job}`, job: `settings.${job}` });
const actorOf = (by: OrgUserCtx) => ({ type: (by.orgKind === 'lender' ? 'lender_user' : 'staff') as 'lender_user' | 'staff', id: by.orgUserId, orgId: by.orgId });

/** Payload validation of the built-in kinds; other kinds are checked by their owners' handlers. */
function checkPayload(kind: SettingsChangeKind, targetRef: string, payload: unknown): void {
  const bad = (): never => { throw new AppError('validation.failed', 400, 'err.validation.failed'); };
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) bad();
  const p = payload as Record<string, unknown>;
  if (JSON.stringify(p).length > 4096 || targetRef.length < 1 || targetRef.length > 200) bad();
  switch (kind) {
    case 'alert.threshold': {
      const m = /^alert\.(A\d{2}(?:-b)?)\.([a-z][a-z0-9_]{0,40})$/.exec(targetRef);
      if (!m || !ALERT_CODES.includes(m[1] as AlertCode) || typeof p.value !== 'number' || !Number.isFinite(p.value) || p.value < 0) bad();
      break;
    }
    case 'ops.mode':
      if (targetRef !== 'ops.mode' || (p.mode !== 'normal' && p.mode !== 'contingency')) bad();
      break;
    case 'lender.exports_enabled':
      if (typeof p.enabled !== 'boolean') bad();
      break;
    case 'lender.officer_scope':
      if (p.scope !== 'branch' && p.scope !== 'lender') bad();
      break;
    default:
      break;
  }
}

export function createSettingsService(d: SettingsDeps): PlatformSettingsService {
  let cache = new Map<string, unknown>();
  const handlers = new Map<SettingsChangeKind, ((req: { id: Uuid; targetRef: string; payload: unknown }) => Promise<void>)[]>();

  const has = (by: OrgUserCtx, roles: readonly OrgRole[]): boolean => roles.some((r) => by.roles.includes(r));
  const fresh = (by: OrgUserCtx): void => {
    if (d.clock.now().getTime() - by.freshAssertionAt.getTime() > FRESH_ASSERTION_MS) {
      throw new AppError('auth.fresh_assertion_required', 401, 'err.auth.fresh_assertion_required');
    }
  };
  const mayApprove = (by: OrgUserCtx, r: ChangeRequestRow): boolean => {
    if (by.orgKind !== 'platform' || !has(by, SETTINGS_ROLES[r.kind].approver)) return false;
    if (r.kind === 'org_user.role_grant' && Array.isArray(r.payload.roles) && (r.payload.roles as string[]).includes('security_officer')) return by.securityOwner;
    return true;
  };

  async function load(): Promise<void> {
    const rows = await d.control.db.withRole('ctl_system', ctl('load'), (tx) => tx.query<{ key: string; value: unknown }>(sql`SELECT key, value FROM runtime_settings`));
    cache = new Map(rows.map((r) => [r.key, r.value]));
  }

  async function putSetting(tx: Tx, key: string, value: unknown, requestId: Uuid): Promise<void> {
    await tx.execute(sql`INSERT INTO runtime_settings (key, value, version, updated_at, change_request_id)
      VALUES (${key}, ${JSON.stringify(value)}::jsonb, 1, ${d.clock.now()}, ${requestId})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, version = runtime_settings.version + 1, updated_at = EXCLUDED.updated_at,
        change_request_id = EXCLUDED.change_request_id`);
  }

  /** Built-in effects, in the approval transaction. */
  async function applyBuiltIn(tx: Tx, r: ChangeRequestRow): Promise<void> {
    switch (r.kind) {
      case 'alert.threshold': await putSetting(tx, r.target_ref, r.payload.value, r.id); break;
      case 'ops.mode': await putSetting(tx, 'ops.mode', r.payload.mode, r.id); break;
      case 'lender.exports_enabled':
        await tx.execute(sql`UPDATE orgs SET settings = settings || jsonb_build_object('exports_enabled', ${Boolean(r.payload.enabled)}::boolean),
          updated_at = ${d.clock.now()} WHERE id = ${r.target_ref} AND kind = 'lender'`);
        break;
      case 'lender.officer_scope':
        await tx.execute(sql`UPDATE orgs SET settings = settings || jsonb_build_object('officer_scope', ${String(r.payload.scope)}::text),
          updated_at = ${d.clock.now()} WHERE id = ${r.target_ref} AND kind = 'lender'`);
        break;
      default: break;
    }
  }

  async function runHandlers(r: ChangeRequestRow): Promise<void> {
    for (const fn of handlers.get(r.kind) ?? []) await fn({ id: r.id, targetRef: r.target_ref, payload: r.payload });
    await d.control.db.withRole('ctl_system', ctl('applied'), async (tx) => {
      const n = await tx.execute(sql`UPDATE settings_change_requests SET status = 'applied', applied_at = ${d.clock.now()} WHERE id = ${r.id} AND status = 'approved'`);
      if (n.rowCount) {
        await d.audit().append(tx, { action: 'settings.change.applied', outcome: 'success', actor: { type: 'system' },
          resource: { type: 'settings_change_request', id: r.id }, details: { kind: r.kind } });
      }
    });
    await load();
  }

  const getRow = (tx: Tx, id: Uuid) => tx.maybeOne<ChangeRequestRow>(sql`SELECT id, kind, target_ref, payload, requested_by, requested_at, approved_by, approved_at, status
    FROM settings_change_requests WHERE id = ${id} FOR UPDATE`);

  const service: PlatformSettingsService = {
    get<T = unknown>(key: string): T {
      return (cache.has(key) ? cache.get(key) : SETTING_DEFAULTS[key]) as T;
    },

    async request(by, kind, targetRef, payload) {
      if (!SETTINGS_KINDS.includes(kind)) throw new AppError('validation.failed', 400, 'err.validation.failed');
      if (!has(by, SETTINGS_ROLES[kind].requester)) throw new AppError('permission.denied', 403, 'err.permission.denied');
      if (by.roles.includes('lender_admin') && !by.roles.includes('platform_admin')) {
        const own = kind === 'org_user.role_grant' ? (payload as Record<string, unknown> | null)?.org_id === by.orgId : targetRef === by.orgId;
        if (!own) throw new AppError('permission.denied', 403, 'err.permission.denied');
      }
      checkPayload(kind, targetRef, payload);
      const id = d.ids.uuid();
      await d.control.db.withRole('ctl_system', ctl('request'), async (tx) => {
        await tx.execute(sql`INSERT INTO settings_change_requests (id, kind, target_ref, payload, requested_by, requested_at, status)
          VALUES (${id}, ${kind}, ${targetRef}, ${payload as Record<string, unknown>}::jsonb, ${by.orgUserId}, ${d.clock.now()}, 'pending')`);
        await d.audit().append(tx, { action: 'settings.change.requested', outcome: 'success', actor: actorOf(by),
          resource: { type: 'settings_change_request', id }, details: { kind } });
        const mail = d.orgMail?.();
        if (mail) {
          const approvers = await tx.query<{ email: string }>(sql`SELECT u.email FROM org_users u JOIN orgs o ON o.id = u.org_id
            WHERE o.kind = 'platform' AND u.status = 'active' AND u.id <> ${by.orgUserId} AND u.roles && ${[...SETTINGS_ROLES[kind].approver]}::text[] ORDER BY u.email`);
          const link = `${d.consoleOrigin()}/c/cambios/${id}`;
          for (const a of approvers) await mail.enqueueOrgIn(tx, { templateId: 'APPROVAL_REQUESTED', toEmail: a.email, params: { link } });
        }
      });
      return id;
    },

    async approve(by, requestId) {
      fresh(by);
      const r = await d.control.db.withRole('ctl_system', ctl('approve'), async (tx) => {
        const row = await getRow(tx, requestId);
        if (!row || row.status !== 'pending') throw new AppError('not_found', 404, 'err.not_found');
        if (row.requested_by === by.orgUserId) throw new AppError('permission.denied', 403, 'err.permission.denied');
        if (!mayApprove(by, row)) throw new AppError('permission.denied', 403, 'err.permission.denied');
        const at = d.clock.now();
        await tx.execute(sql`UPDATE settings_change_requests SET status = 'approved', approved_by = ${by.orgUserId}, approved_at = ${at} WHERE id = ${requestId}`);
        await d.audit().append(tx, { action: 'settings.change.approved', outcome: 'success', actor: actorOf(by),
          resource: { type: 'settings_change_request', id: requestId }, details: { kind: row.kind } });
        await applyBuiltIn(tx, row);
        return { ...row, status: 'approved' as const, approved_by: by.orgUserId, approved_at: at };
      });
      try {
        await runHandlers(r);
      } catch (e) {
        d.log?.error('settings.apply_failed', { kind: r.kind, change_request_id: r.id }, e);
        await d.alerts?.()?.raise({ rule: 'A15', severity: 'medium', dedupeKey: `settings:${r.id}`, subject: { change_request_id: r.id, kind: 'settings_apply_failed' } }).catch(() => {});
        throw e;
      }
    },

    async reject(by, requestId, note) {
      const text = note.trim();
      if (text.length < 3 || text.length > 500) throw new AppError('validation.failed', 400, 'err.validation.failed');
      await d.control.db.withRole('ctl_system', ctl('reject'), async (tx) => {
        const row = await getRow(tx, requestId);
        if (!row || row.status !== 'pending') throw new AppError('not_found', 404, 'err.not_found');
        if (!mayApprove(by, row) && row.requested_by !== by.orgUserId) throw new AppError('permission.denied', 403, 'err.permission.denied');
        await tx.execute(sql`UPDATE settings_change_requests SET status = 'rejected', rejected_by = ${by.orgUserId}, rejected_at = ${d.clock.now()},
          reject_note = ${text} WHERE id = ${requestId}`);
        await d.audit().append(tx, { action: 'settings.change.rejected', outcome: 'success', actor: actorOf(by),
          resource: { type: 'settings_change_request', id: requestId }, details: { kind: row.kind } });
      });
    },

    onApplied(kind, fn) {
      const list = handlers.get(kind) ?? [];
      list.push(fn);
      handlers.set(kind, list);
    },

    load,

    async list(o = {}) {
      return d.control.db.withRole('ctl_system', ctl('list'), (tx) => tx.query<ChangeRequestRow>(sql`
        SELECT id, kind, target_ref, payload, requested_by, requested_at, approved_by, approved_at, status FROM settings_change_requests
        WHERE (${o.status ?? null}::text IS NULL OR status = ${o.status ?? null}) AND (${o.kind ?? null}::text IS NULL OR kind = ${o.kind ?? null})
        ORDER BY requested_at, id`));
    },

    async applyPending() {
      const rows = await service.list({ status: 'approved' });
      let n = 0;
      for (const r of rows) { await runHandlers(r); n++; }
      return n;
    },
  };
  return service;
}
