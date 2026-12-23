// The audit action registry (§18.1): every action is declared once - by the foundation here, or by a module in its
// manifest (`auditActions`, §20.1). A declaration gives the category, the required fields, the allowed `details`
// keys and the borrower-facing text. AuditService refuses undeclared actions; boot validation lists duplicates.
// Borrower texts use the placeholders {actor} {scopes} {when} {date} {time} {purpose} (AccessLogService).
import type { AuditActionDef } from '../../contracts/module.ts';
import type { ModuleKey } from '../../contracts/vocab.ts';

const def = (action: AuditActionDef['action'], category: AuditActionDef['category'], o: Partial<Omit<AuditActionDef, 'action' | 'category'>> = {}): AuditActionDef => ({
  action, category, visibleToBorrower: o.visibleToBorrower ?? false, requires: o.requires ?? [], detailKeys: o.detailKeys ?? [],
  ...(o.borrowerTextEs ? { borrowerTextEs: o.borrowerTextEs } : {}),
});

/** Actions emitted by foundation code (auth primitives, gateway, notify, jobs, tools, org/settings/gates services). */
export const FOUNDATION_AUDIT_ACTIONS: readonly AuditActionDef[] = [
  // borrower authentication (§6.1); visible: new device, phone/PIN change, recovery, lock
  def('auth.borrower.signup', 'auth', { requires: ['subject'], detailKeys: ['acquisition_channel'] }),
  def('auth.borrower.login', 'auth', { requires: ['subject'], detailKeys: ['auth_method', 'device_id'] }),
  def('auth.borrower.login_failed', 'auth', { detailKeys: ['reason', 'attempts_left'] }),
  def('auth.borrower.locked', 'auth', { requires: ['subject'], visibleToBorrower: true, detailKeys: ['lock_level'],
    borrowerTextEs: 'Tu cuenta se bloqueó por varios intentos con un PIN equivocado · {when}' }),
  def('auth.borrower.unlocked', 'auth', { requires: ['subject'], detailKeys: ['reason'] }),
  def('auth.borrower.device_bound', 'auth', { requires: ['subject'], visibleToBorrower: true, detailKeys: ['device_id', 'first_device'],
    borrowerTextEs: 'Se agregó un teléfono nuevo a tu cuenta · {when}. ¿No fuiste tú? Avísanos.' }),
  def('auth.borrower.device_revoked', 'auth', { requires: ['subject'], detailKeys: ['device_id', 'reason'] }),
  def('auth.borrower.stepup.completed', 'auth', { requires: ['subject'], detailKeys: ['step_up_id', 'step_up_action'] }),
  def('auth.borrower.stepup.failed', 'auth', { requires: ['subject'], detailKeys: ['step_up_id', 'step_up_action', 'reason'] }),
  def('auth.borrower.pin_changed', 'auth', { requires: ['subject'], visibleToBorrower: true,
    borrowerTextEs: 'Cambiaste tu PIN · {when}' }),
  def('auth.borrower.phone_changed', 'auth', { requires: ['subject'], visibleToBorrower: true,
    borrowerTextEs: 'Cambiaste el número de tu cuenta · {when}' }),
  def('auth.borrower.recovery.completed', 'auth', { requires: ['subject'], visibleToBorrower: true, detailKeys: ['recovery_case_id', 'method'],
    borrowerTextEs: 'Recuperaste tu cuenta · {when}' }),
  def('auth.borrower.logout', 'auth', { requires: ['subject'], detailKeys: ['forget_device'] }),
  def('auth.borrower.passkey_registered', 'auth', { requires: ['subject'], visibleToBorrower: true, detailKeys: ['device_id'],
    borrowerTextEs: 'Registraste tu huella para entrar desde este teléfono · {when}' }),
  // org users (§6.2)
  def('auth.org.login', 'auth', { detailKeys: ['app'] }),
  def('auth.org.login_failed', 'auth', { detailKeys: ['app', 'reason'] }),
  def('auth.org.passkey_registered', 'auth', { detailKeys: ['credential_ref'] }),
  def('auth.org.passkey_revoked', 'auth', { detailKeys: ['credential_ref', 'reason'] }),
  def('auth.org.session_revoked', 'auth', { detailKeys: ['session_id', 'reason'] }),
  def('auth.org.fresh_assertion', 'auth', { detailKeys: ['app'] }),
  // admin done by foundation services (OrgAuthService, SettingsService, GatesService)
  def('org_user.invited', 'admin', { requires: ['resource'], detailKeys: ['org_id', 'roles'] }),
  def('org_user.activated', 'admin', { requires: ['resource'] }),
  def('org_user.roles_changed', 'admin', { requires: ['resource'], detailKeys: ['roles', 'change_request_id'] }),
  def('org_user.offboarded', 'admin', { requires: ['resource'], detailKeys: ['reason_code', 'requested_at_delay_s'] }),
  def('settings.change.requested', 'admin', { requires: ['resource'], detailKeys: ['kind'] }),
  def('settings.change.approved', 'admin', { requires: ['resource'], detailKeys: ['kind'] }),
  def('settings.change.rejected', 'admin', { requires: ['resource'], detailKeys: ['kind'] }),
  def('settings.change.applied', 'admin', { requires: ['resource'], detailKeys: ['kind'] }),
  def('gate.evidence.added', 'admin', { requires: ['resource'], detailKeys: ['gate_id', 'kind'] }),
  // review engine and fraud flags (§15.5, §16)
  def('review.taken', 'admin', { requires: ['subject', 'resource'], detailKeys: ['queue'] }),
  def('review.decided', 'admin', { requires: ['subject', 'resource'], detailKeys: ['queue', 'decision', 'step', 'resolved'] }),
  def('staff.review.view', 'data_access', { requires: ['subject', 'data_scopes', 'resource'], visibleToBorrower: true,
    borrowerTextEs: '{actor} vio {scopes} · {when} · motivo: revisión de verificación' }),
  def('fraud.flag_raised', 'security', { requires: ['subject', 'resource'], detailKeys: ['code', 'severity', 'confirmed'] }),
  def('fraud.flag_resolved', 'security', { requires: ['subject', 'resource'], detailKeys: ['status', 'effect', 'reviewers'] }),
  // uploads (§10.8) and lender reads through the portal helper (§7.10 E3)
  def('upload.completed', 'document', { requires: ['subject', 'resource'], detailKeys: ['purpose', 'size', 'sniffed_type'] }),
  def('gate.approved', 'admin', { requires: ['resource'], detailKeys: ['gate_id'] }),
  // configuration (§18.1 config)
  def('config.boot', 'config', { detailKeys: ['launch_mode', 'release_manifest_sha256', 'version'] }),
  def('keys.rotated', 'config', { detailKeys: ['key_name', 'version'] }),
  // security (gateway, borrower guards, alerts, ledger verification)
  def('security.denied.lender', 'security', { detailKeys: ['code', 'route', 'api_client_id', 'actor_ref'],
    borrowerTextEs: '{actor} intentó ver tus datos, pero tu permiso ya no estaba activo · {when}' }),
  def('security.denied.borrower', 'security', { detailKeys: ['code', 'route'] }),
  def('security.alert.raised', 'security', { detailKeys: ['rule_code', 'severity', 'alert_id'] }),
  def('security.chain.verified', 'security', { detailKeys: ['ledger', 'records', 'checkpoints', 'last_seq'] }),
  def('security.chain.failed', 'security', { detailKeys: ['ledger', 'seq', 'check'] }),
  def('notification.blocked_by_guard', 'notification', { requires: ['resource'], detailKeys: ['template_id', 'reason'] }),
  // system (breakers, jobs, backups)
  def('system.breaker.opened', 'system', { detailKeys: ['adapter'] }),
  def('system.breaker.closed', 'system', { detailKeys: ['adapter'] }),
  def('job.failed', 'system', { detailKeys: ['job', 'run_key', 'attempt', 'error_code'] }),
  def('backup.completed', 'system', { detailKeys: ['plane', 'slot', 'bytes'] }),
  def('restore_test.completed', 'system', { detailKeys: ['plane', 'month', 'ok', 'tables', 'duration_ms'] }),
];

export class AuditRegistryError extends Error {
  constructor(message: string) { super(message); this.name = 'AuditRegistryError'; }
}

export interface ActionRegistry {
  get(action: string): AuditActionDef | undefined;
  all(): readonly AuditActionDef[];
  /** Owner of an action: 'foundation' or the declaring module. */
  ownerOf(action: string): ModuleKey | 'foundation' | undefined;
}

/** Problems of a set of declarations (boot validation): bad names, duplicates, unknown required fields. */
export function auditActionProblems(sets: readonly { owner: ModuleKey | 'foundation'; actions: readonly AuditActionDef[] }[]): string[] {
  const p: string[] = [];
  const seen = new Map<string, string>();
  for (const s of sets) {
    for (const a of s.actions) {
      if (!/^[a-z0-9_]+(\.[a-z0-9_]+)+$/.test(a.action)) p.push(`${s.owner}: bad action name ${a.action}`);
      const prev = seen.get(a.action);
      if (prev) p.push(`${a.action} declared by ${prev} and ${s.owner}`);
      seen.set(a.action, s.owner);
      for (const k of a.detailKeys) if (!/^[a-z][a-z0-9_]{0,40}$/.test(k)) p.push(`${a.action}: bad detail key ${k}`);
      if (a.visibleToBorrower && !a.borrowerTextEs && a.category !== 'data_access') p.push(`${a.action}: visible to borrowers without borrowerTextEs`);
    }
  }
  return p;
}

/** Foundation actions + the modules' declarations. Throws AuditRegistryError listing every problem. */
export function createActionRegistry(modules: readonly { key: ModuleKey; auditActions?: readonly AuditActionDef[] }[] = []): ActionRegistry {
  const sets = [{ owner: 'foundation' as const, actions: FOUNDATION_AUDIT_ACTIONS },
    ...modules.map((m) => ({ owner: m.key, actions: m.auditActions ?? [] }))];
  const problems = auditActionProblems(sets);
  if (problems.length) throw new AuditRegistryError(`audit action declarations:\n  ${problems.join('\n  ')}`);
  const byName = new Map<string, { def: AuditActionDef; owner: ModuleKey | 'foundation' }>();
  for (const s of sets) for (const a of s.actions) byName.set(a.action, { def: a, owner: s.owner });
  const list = [...byName.values()].map((x) => x.def);
  return {
    get: (action) => byName.get(action)?.def,
    all: () => list,
    ownerOf: (action) => byName.get(action)?.owner,
  };
}
