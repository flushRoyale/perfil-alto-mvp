// The grant and RLS policy matrix of §4.6 as data: table × role → privileges, column lists and row predicates.
// `npm run db:gen-policies` (genPolicies.ts) turns it into control/0004_grants.sql, bo-b/0028_grants.sql and
// bo-b/0029_policies.sql; test/foundation/policy-matrix.test.ts compares the migrated databases with it in both
// directions. Module escape-hatch tables (<key>_*) are not listed here (§2.3 item 4).
//
// Predicates are SQL with macros, expanded per table (§4.6 notation):
//   @own        borrower_id = app_borrower_id()                 (the table's borrower column, or its parent's)
//   @stf        staff_can_access(b) AND access_logged(b)
//   @lend(t, r) lender_consent_covers(b, t, r) AND access_logged(b)   (t, r are SQL: a literal or a column)
//   @lend*      lender_consent_active(b) AND access_logged(b)
//   @lender     lender_id = app_lender_id()                    (the table's lender column, or its parent's)
// A table without the column reaches it through `borrowerVia` / `lenderVia`: EXISTS (SELECT 1 FROM <parent> p
// WHERE p.id = <table>.<fk> AND <predicate on p>). "U/D imply S": a role with U or D and no S cell gets a SELECT
// grant and policy with the same predicate (PostgreSQL applies SELECT policies to UPDATE/DELETE … WHERE).
import type { DbRole } from '../../contracts/platform.ts';
import type { MigrationPlaneDir } from './migrate.ts';

export type Priv = 'S' | 'I' | 'U' | 'D';
export const PRIV_SQL: { readonly [P in Priv]: 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE' } = { S: 'SELECT', I: 'INSERT', U: 'UPDATE', D: 'DELETE' };

export interface Grant {
  priv: Priv;
  /** Column-level grant; omitted = the whole table. */
  columns?: readonly string[];
  /** Row predicate: USING for S/U/D, WITH CHECK for I. Omitted = true (no row restriction). */
  pred?: string;
  /** Extra WITH CHECK for U (defaults to pred). */
  check?: string;
}

export interface Via { table: string; fk: string; column?: string }

export interface TableSpec {
  table: string;
  kind?: 'table' | 'view';
  /** §4.5 append-only: never U/D/TRUNCATE for any app role (also checked by the test). */
  appendOnly?: boolean;
  /** Borrower column for @own/@stf/@lend (default borrower_id); `borrowerVia` reaches a parent's. */
  borrowerCol?: string;
  borrowerVia?: Via;
  /** Lender column for @lender (default lender_id); `lenderVia` reaches a parent's. */
  lenderCol?: string;
  lenderVia?: Via;
  /** Sequences used by INSERT (bigserial); USAGE is granted to every role with I. */
  sequences?: readonly string[];
  grants: Partial<Record<DbRole, readonly Grant[]>>;
  /** Roles that reach the table only through SECURITY DEFINER functions ('fn' cells; documentation). */
  viaFunctions?: readonly DbRole[];
}

export interface FunctionGrant { signature: string; roles: readonly DbRole[]; note?: string }

export interface PlaneMatrix { plane: MigrationPlaneDir; roles: readonly DbRole[]; tables: readonly TableSpec[]; functions: readonly FunctionGrant[] }

// ── builders ────────────────────────────────────────────────────────────────────────────────────────
export const S = (pred?: string, columns?: readonly string[]): Grant => ({ priv: 'S', ...(pred ? { pred } : {}), ...(columns ? { columns } : {}) });
export const I = (pred?: string, columns?: readonly string[]): Grant => ({ priv: 'I', ...(pred ? { pred } : {}), ...(columns ? { columns } : {}) });
export const U = (pred?: string, columns?: readonly string[], check?: string): Grant =>
  ({ priv: 'U', ...(pred ? { pred } : {}), ...(columns ? { columns } : {}), ...(check ? { check } : {}) });
export const D = (pred?: string): Grant => ({ priv: 'D', ...(pred ? { pred } : {}) });
const all = (...gs: Grant[]): readonly Grant[] => gs;

// ── control plane (§4.6 second table) ──────────────────────────────────────────────────────────────
const ME = "app_uuid('org_user_id')";
const MYORG = "app_uuid('org_id')";
const role = (r: string): string => `app_has_role('${r}')`;
const SO = role('security_officer');
const CO = role('compliance_officer');
const PA = role('platform_admin');
const LA = role('lender_admin');
const CONTROL_ROLES: readonly DbRole[] = ['ctl_public', 'ctl_org', 'ctl_gateway', 'ctl_system'];
const CTL_SYS_RW = all(S(), I(), U());

const ORGS_COLS_NO_SETTINGS = ['id', 'kind', 'code', 'display_name', 'legal_name', 'plane', 'status', 'created_at', 'updated_at'];
/** Approver role per settings kind (§15.1 table); the requester always sees their own request. */
const SETTINGS_APPROVER = `(CASE kind WHEN 'lender.officer_scope' THEN ${PA} WHEN 'shock_period.add' THEN ${PA}
  WHEN 'benchmark.activate' THEN ${PA} WHEN 'alert.threshold' THEN ${CO} ELSE ${SO} END)`;
const API_CLIENT_READ = `(${PA} OR ${SO} OR (${LA} AND org_id = ${MYORG}))`;
/** Lender portal banner codes (§16.7). */
const PORTAL_BANNER_CODES = "ARRAY['A01','A02','A14','A18','A20','A28']";

export const CONTROL_MATRIX: PlaneMatrix = {
  plane: 'control',
  roles: CONTROL_ROLES,
  tables: [
    { table: 'orgs', grants: {
      ctl_org: all(S(`id = ${MYORG} OR app_is_platform()`), I(PA, ORGS_COLS_NO_SETTINGS), U(PA, ORGS_COLS_NO_SETTINGS)),
      ctl_system: CTL_SYS_RW } },
    { table: 'lender_branches', grants: {
      ctl_org: all(S(`org_id = ${MYORG} OR app_is_platform()`), I(PA), U(PA)),
      ctl_system: CTL_SYS_RW } },
    { table: 'org_users', grants: {
      ctl_org: all(S(`id = ${ME} OR (${LA} AND org_id = ${MYORG}) OR ${PA} OR ${SO} OR ${CO}`)),
      ctl_system: CTL_SYS_RW } },
    { table: 'org_invites', viaFunctions: ['ctl_public'], grants: {
      ctl_org: all(S(`created_by = ${ME} OR accepted_user_id = ${ME} OR (${LA} AND org_id = ${MYORG})`)),
      ctl_system: CTL_SYS_RW } },
    { table: 'org_sessions', grants: {
      ctl_org: all(S(`org_user_id = ${ME} OR (${LA} AND EXISTS (SELECT 1 FROM org_users u WHERE u.id = org_sessions.org_user_id AND u.org_id = ${MYORG}))`)),
      ctl_system: all(S(), I(), U(), D()) } },
    { table: 'webauthn_credentials', grants: {
      ctl_org: all(S(`org_user_id = ${ME}`)),
      ctl_system: CTL_SYS_RW } },
    { table: 'webauthn_challenges', viaFunctions: ['ctl_public'], grants: {
      ctl_org: all(S(`org_user_id = ${ME}`)),
      ctl_system: all(S(), I(), U(), D()) } },
    { table: 'org_notifications', grants: {
      ctl_org: all(S(`EXISTS (SELECT 1 FROM org_users u WHERE u.id = ${ME} AND u.email_lower = lower(org_notifications.to_email))`)),
      ctl_system: CTL_SYS_RW } },
    { table: 'api_clients', grants: {
      ctl_org: all(S(API_CLIENT_READ)),
      ctl_gateway: all(S()),
      ctl_system: CTL_SYS_RW } },
    { table: 'api_client_certs', grants: {
      ctl_org: all(S(`EXISTS (SELECT 1 FROM api_clients p WHERE p.id = api_client_certs.api_client_id AND (${PA} OR ${SO} OR (${LA} AND p.org_id = ${MYORG})))`)),
      ctl_gateway: all(S()),
      ctl_system: CTL_SYS_RW } },
    { table: 'api_client_keys', grants: {
      ctl_org: all(S(`EXISTS (SELECT 1 FROM api_clients p WHERE p.id = api_client_keys.api_client_id AND (${PA} OR ${SO} OR (${LA} AND p.org_id = ${MYORG})))`)),
      ctl_gateway: all(S()),
      ctl_system: CTL_SYS_RW } },
    { table: 'api_nonces', grants: { ctl_gateway: all(I(), D()) } },
    { table: 'rate_limit_buckets', grants: { ctl_gateway: all(S(), I(), U(), D()) } },   // D: cleanup.ephemeral purges buckets idle > 1 day
    { table: 'settings_change_requests', grants: {
      ctl_org: all(S(`requested_by = ${ME} OR ${SETTINGS_APPROVER}`)),
      ctl_system: CTL_SYS_RW } },
    { table: 'runtime_settings', grants: { ctl_org: all(S('app_is_platform()')), ctl_system: CTL_SYS_RW } },
    { table: 'launch_gates', grants: { ctl_org: all(S('app_is_platform()')), ctl_system: CTL_SYS_RW } },
    { table: 'launch_gate_evidence', appendOnly: true, grants: { ctl_org: all(S('app_is_platform()')), ctl_system: all(S(), I()) } },
    { table: 'access_reviews', grants: {
      ctl_org: all(S(`${SO} OR ${CO}`), U(`${SO} OR ${CO}`, ['status', 'completed_by', 'cosigned_by', 'completed_at'])),
      ctl_system: CTL_SYS_RW } },
    { table: 'access_review_items', grants: {
      ctl_org: all(...(() => {
        const p = `(${SO} AND (subject_kind = 'api_client' OR EXISTS (SELECT 1 FROM org_users u JOIN orgs o ON o.id = u.org_id
          WHERE u.id = access_review_items.subject_id AND o.kind IN ('platform', 'gremio'))))
          OR (${LA} AND subject_kind = 'org_user' AND EXISTS (SELECT 1 FROM org_users u WHERE u.id = access_review_items.subject_id AND u.org_id = ${MYORG}))`;
        return [S(p), U(p, ['decision', 'decided_by', 'decided_at', 'note'])];
      })()),
      ctl_system: CTL_SYS_RW } },
    { table: 'emergency_access_grants', grants: {
      // Two §4.6 update cells (security officer: decision + post-review; requester: activate/revoke own) share one
      // column grant; the console enforces the split per action (PostgreSQL column grants cannot vary per row).
      ctl_org: all(
        S(`requester_id = ${ME} OR ${SO}`),
        I(`(${role('engineer')} OR ${SO}) AND requester_id = ${ME} AND status = 'requested'`),
        U(SO, ['status', 'approver_id', 'decided_at', 'post_review_by', 'post_review_at', 'post_review_note']),
        U(`requester_id = ${ME}`, ['status', 'activated_at', 'expires_at', 'revoked_at'])),
      ctl_system: all(S(), U()) } },
    { table: 'legal_requests', grants: { ctl_org: all(S(`${CO} OR ${SO}`), I(CO), U(CO)) } },
    { table: 'vendors', grants: { ctl_org: all(S(`${CO} OR ${SO}`), I(CO), U(CO)) } },
    { table: 'incidents', grants: { ctl_org: all(S(`${SO} OR ${CO}`), I(SO), U(SO)), ctl_system: all(S()) } },
    { table: 'security_findings', grants: { ctl_org: all(S(`${SO} OR ${CO}`), I(SO), U(SO)), ctl_system: all(S()) } },
    { table: 'incident_events', appendOnly: true, grants: { ctl_org: all(S(`${SO} OR ${CO}`), I(SO)), ctl_system: all(S()) } },
    { table: 'ops_metric_entries', grants: {
      ctl_org: all(S(`${CO} OR ${SO} OR ${PA}`), I(`${CO} OR ${SO}`)),
      ctl_system: all(S(), I()) } },
    { table: 'alerts', grants: {
      ctl_org: all(
        S(`${SO} OR ${CO} OR ((${LA} OR ${role('risk_manager')}) AND subject->>'lender_id' = ${MYORG}::text AND rule_code = ANY (${PORTAL_BANNER_CODES}))`),
        U(SO, ['status', 'acknowledged_by', 'acknowledged_at', 'closed_by', 'closed_at', 'note'])),
      ctl_system: CTL_SYS_RW } },
    { table: 'alert_rule_state', grants: { ctl_system: CTL_SYS_RW } },
    { table: 'audit_events', appendOnly: true, viaFunctions: ['ctl_public', 'ctl_org', 'ctl_gateway', 'ctl_system'], grants: {
      ctl_org: all(S(SO)), ctl_system: all(S()) } },
    { table: 'ledger_heads', grants: { ctl_system: all(S()) } },
    { table: 'ledger_checkpoints', appendOnly: true, viaFunctions: ['ctl_system'], grants: { ctl_system: all(S()) } },
    { table: 'job_runs', grants: { ctl_system: CTL_SYS_RW } },
    { table: 'schema_migrations', grants: { ctl_system: all(S()) } },
    { table: 'system_keys', grants: { ctl_system: CTL_SYS_RW } },
    { table: 'mfa_coverage', kind: 'view', grants: { ctl_org: all(S()), ctl_system: all(S()) } },
    { table: 'access_review_status', kind: 'view', grants: { ctl_org: all(S()), ctl_system: all(S()) } },
  ],
  functions: [
    { signature: 'app_claim(text)', roles: CONTROL_ROLES },
    { signature: 'app_uuid(text)', roles: CONTROL_ROLES },
    { signature: 'app_now()', roles: CONTROL_ROLES },
    { signature: 'app_has_role(text)', roles: CONTROL_ROLES },
    { signature: 'app_is_platform()', roles: CONTROL_ROLES },
    { signature: 'audit_append(jsonb, bytea)', roles: CONTROL_ROLES },
    { signature: 'checkpoint_append(text, bytea, bytea)', roles: ['ctl_system'] },
    { signature: 'org_invite_lookup(bytea)', roles: ['ctl_public'] },
    { signature: 'webauthn_challenge_lookup(uuid)', roles: ['ctl_public'] },
    { signature: 'b64url_decode(text)', roles: [] },
    { signature: 'chain_link_check()', roles: [] },
    { signature: 'forbid_mutation()', roles: [] },
    { signature: 'guard_columns()', roles: [] },
    { signature: 'sod_check()', roles: [] },
  ],
};

// ── expansion (shared by the generator and the test) ───────────────────────────────────────────────
export interface ExpandedCell { role: DbRole; priv: Priv; columns: readonly string[] | null; using: string | null; check: string | null }
export interface ExpandedTable { table: string; kind: 'table' | 'view'; appendOnly: boolean; sequences: readonly string[]; cells: readonly ExpandedCell[] }

const PRIV_ORDER: readonly Priv[] = ['S', 'I', 'U', 'D'];

function borrowerExpr(t: TableSpec, inner: (b: string) => string): string {
  if (t.borrowerVia) {
    const v = t.borrowerVia;
    return `EXISTS (SELECT 1 FROM ${v.table} p WHERE p.id = ${t.table}.${v.fk} AND ${inner(`p.${v.column ?? 'borrower_id'}`)})`;
  }
  return inner(t.borrowerCol ?? 'borrower_id');
}

function lenderExpr(t: TableSpec): string {
  if (t.lenderVia) {
    const v = t.lenderVia;
    return `EXISTS (SELECT 1 FROM ${v.table} p WHERE p.id = ${t.table}.${v.fk} AND p.${v.column ?? 'lender_id'} = app_lender_id())`;
  }
  return `${t.lenderCol ?? 'lender_id'} = app_lender_id()`;
}

/** Expands the predicate macros for one table. */
export function expandPredicate(t: TableSpec, pred: string): string {
  let out = pred.replace(/@lend\(\s*([^,()]+(?:\([^()]*\))?[^,()]*)\s*,\s*([^()]+?)\s*\)/g,
    (_m, type: string, tier: string) => borrowerExpr(t, (b) => `(lender_consent_covers(${b}, ${type.trim()}, ${tier.trim()}) AND access_logged(${b}))`));
  out = out.replace(/@lend\*/g, () => borrowerExpr(t, (b) => `(lender_consent_active(${b}) AND access_logged(${b}))`));
  out = out.replace(/@stf\b/g, () => borrowerExpr(t, (b) => `(staff_can_access(${b}) AND access_logged(${b}))`));
  out = out.replace(/@own\b/g, () => borrowerExpr(t, (b) => `${b} = app_borrower_id()`));
  out = out.replace(/@lender\b/g, () => lenderExpr(t));
  if (/@[a-z]/.test(out)) throw new Error(`policyMatrix: unknown macro in ${t.table}: ${pred}`);
  return out.replace(/\s+/g, ' ').trim();
}

const orJoin = (xs: readonly (string | null)[]): string | null => {
  if (xs.some((x) => x === null)) return null;                      // any unrestricted cell wins
  const u = [...new Set(xs as string[])];
  return u.length === 1 ? (u[0] as string) : u.map((x) => `(${x})`).join(' OR ');
};

/** Normalizes a table: one cell per (role, privilege), columns unioned, predicates OR-ed, U/D ⇒ S. */
export function expandTable(t: TableSpec): ExpandedTable {
  const cells: ExpandedCell[] = [];
  for (const [r, grants] of Object.entries(t.grants) as [DbRole, readonly Grant[]][]) {
    const byPriv = new Map<Priv, Grant[]>();
    for (const g of grants) byPriv.set(g.priv, [...(byPriv.get(g.priv) ?? []), g]);
    if (!byPriv.has('S') && (byPriv.has('U') || byPriv.has('D'))) {
      const src = [...(byPriv.get('U') ?? []), ...(byPriv.get('D') ?? [])];
      byPriv.set('S', src.map((g) => ({ priv: 'S' as const, ...(g.pred ? { pred: g.pred } : {}) })));
    }
    for (const p of PRIV_ORDER) {
      const gs = byPriv.get(p);
      if (!gs) continue;
      const columns = gs.some((g) => !g.columns) ? null : [...new Set(gs.flatMap((g) => g.columns ?? []))].sort();
      const using = orJoin(gs.map((g) => (g.pred ? expandPredicate(t, g.pred) : null)));
      const check = p === 'U' && gs.some((g) => g.check) ? orJoin(gs.map((g) => expandPredicate(t, g.check ?? g.pred ?? 'true'))) : null;
      cells.push({ role: r, priv: p, columns, using, check });
    }
  }
  return { table: t.table, kind: t.kind ?? 'table', appendOnly: t.appendOnly ?? false, sequences: t.sequences ?? [], cells };
}

export function expandMatrix(m: PlaneMatrix): ExpandedTable[] {
  const seen = new Set<string>();
  return m.tables.map((t) => {
    if (seen.has(t.table)) throw new Error(`policyMatrix: ${t.table} listed twice`);
    seen.add(t.table);
    for (const r of Object.keys(t.grants)) if (!m.roles.includes(r as DbRole)) throw new Error(`policyMatrix: role ${r} not on plane ${m.plane}`);
    const e = expandTable(t);
    if (e.appendOnly && e.cells.some((c) => c.priv === 'U' || c.priv === 'D')) throw new Error(`policyMatrix: ${t.table} is append-only`);
    if (e.kind === 'view' && e.cells.some((c) => c.priv !== 'S' || c.using)) throw new Error(`policyMatrix: view ${t.table} takes plain S grants only`);
    return e;
  });
}

/** The matrix of a migration plane dir. */
export function matrixFor(plane: MigrationPlaneDir): PlaneMatrix {
  return plane === 'control' ? CONTROL_MATRIX : BOB_MATRIX;
}

// ── BO-B data plane (§4.6 first table) ─────────────────────────────────────────────────────────────
const DATA_ROLES: readonly DbRole[] = ['app_auth', 'app_borrower', 'app_lender', 'app_staff', 'app_public', 'app_system'];
const STAFF_ROLES = "string_to_array(coalesce(app_claim('staff_roles'), ''), ',')";
const staffHas = (...roles: string[]): string => `${STAFF_ROLES} && ARRAY[${roles.map((r) => `'${r}'`).join(', ')}]::text[]`;
const SYSTEM_VIEW = staffHas('engineer', 'security_officer', 'platform_admin');
const COMPLAINT_STAFF = staffHas('support_agent', 'compliance_officer');
const REF_READ = { app_auth: all(S()), app_borrower: all(S()), app_lender: all(S()), app_staff: all(S()), app_public: all(S()) } as const;
const SYS_SU = all(S(), U());
const SYS_SIU = all(S(), I(), U());
const SYS_SIUD = all(S(), I(), U(), D());
const SYS_SUD = all(S(), U(), D());

/** Columns the borrower views read (0019_views); the borrower holds column grants for exactly these. */
const AUDIT_BORROWER_COLS = ['seq', 'event_id', 'occurred_at', 'actor_type', 'actor_label', 'action', 'data_scopes', 'purpose_code',
  'consent_id', 'resource_type', 'visible_to_borrower', 'visibility_hold_until', 'subject_borrower_id'];
const IDENTITY_CHECK_BORROWER_COLS = ['id', 'borrower_id', 'attempt_no', 'purpose', 'liveness_mode', 'status', 'auto_outcome',
  'final_decision', 'decision_reason_code', 'created_at', 'decided_at'];
const APPLICATION_BORROWER_COLS = ['id', 'lender_id', 'borrower_id', 'application_ref', 'consent_id', 'origin', 'status', 'opened_at', 'decided_at'];
const DECISION_BORROWER_COLS = ['id', 'application_id', 'decision', 'reason_code', 'created_at'];
const LOAN_BORROWER_COLS = ['id', 'lender_id', 'borrower_id', 'application_id', 'status', 'disbursed_on', 'term_months'];
const REFERRAL_BORROWER_COLS = ['id', 'application_id', 'borrower_id', 'status', 'created_at'];
const REPAYMENT_BORROWER_COLS = ['id', 'loan_id', 'period', 'status', 'days_late', 'shock_period_code', 'created_at'];
/** consent_requests columns the lender may use: all except target_borrower_id and claimed_by_borrower_id (§4.6). */
const REQUEST_LENDER_COLS = ['id', 'lender_id', 'branch_id', 'requested_by_user_id', 'mode', 'application_ref', 'purpose_code',
  'requested_items', 'request_code_hmac', 'qr_nonce_hmac', 'status', 'claimed_device_id', 'claimed_at', 'claimer_hint', 'draft_id',
  'consent_id', 'code_attempts', 'created_at', 'expires_at', 'resolved_at'];
const LEDGER_LENDER_COLS = ['seq', 'consent_id', 'event_type', 'purpose_code', 'scope_tokens', 'expires_at', 'occurred_at', 'recorded_at'];
const IDENTITY_LENDER_COLS = ['borrower_id', 'full_name_enc', 'ci_enc', 'ci_bidx', 'dob_enc', 'is_adult', 'tier', 'source',
  'identity_check_id', 'verified_at'];                                                                    // never nit_enc (§12.7)
const IDENTITY_CHECK_STAFF_UPDATE = ['final_decision', 'decision_reason_code', 'decided_by', 'review_item_id', 'status', 'decided_at'];
const REVIEW_STAFF = `assigned_to = app_staff_id() OR (status IN ('open', 'awaiting_second') AND queue = ANY (review_queues_for(app_claim('staff_roles'))))`;
const INCOME_SUMMARY_LEND = `(CASE tier_mix WHEN 'verified' THEN @lend('income', 'verified') WHEN 'self_reported_doc' THEN @lend('income', 'self_reported')
  ELSE @lend('income', 'verified') AND @lend('income', 'self_reported') END)`;

export const BOB_MATRIX: PlaneMatrix = {
  plane: 'bo-b',
  roles: DATA_ROLES,
  tables: [
    // infrastructure (§4.4.0)
    { table: 'ledger_heads', grants: { app_system: all(S()) } },
    { table: 'ledger_checkpoints', appendOnly: true, viaFunctions: ['app_system'], grants: { app_system: all(S()) } },
    { table: 'audit_events', appendOnly: true, borrowerCol: 'subject_borrower_id', viaFunctions: DATA_ROLES, grants: {
      app_borrower: all(S('@own AND visible_to_borrower', AUDIT_BORROWER_COLS)),
      app_staff: all(S(staffHas('security_officer'))),
      app_system: all(S()) } },
    { table: 'job_runs', grants: { app_staff: all(S(SYSTEM_VIEW)), app_system: SYS_SIU } },
    { table: 'domain_events', sequences: ['domain_events_seq_seq'], viaFunctions: DATA_ROLES, grants: { app_system: SYS_SIU } },
    { table: 'event_consumers', grants: { app_staff: all(S(SYSTEM_VIEW)), app_system: SYS_SIU } },
    { table: 'rate_limit_buckets', viaFunctions: DATA_ROLES, grants: { app_system: SYS_SIUD } },
    { table: 'idempotency_keys', viaFunctions: ['app_lender'], grants: { app_system: SYS_SIUD } },
    { table: 'system_keys', grants: { ...REF_READ, app_system: SYS_SIU } },
    { table: 'borrower_keys', grants: {
      app_auth: all(S(), I()),                                       // signup creates the key (pre-auth: no predicate)
      app_borrower: all(S('@own')), app_lender: all(S('@lend*')), app_staff: all(S('@stf')),
      app_system: SYS_SU } },                                        // shred (crypto-shredding) and KEK rewrap
    { table: 'yearly_refs', viaFunctions: ['app_borrower', 'app_lender', 'app_staff', 'app_public', 'app_system'], grants: {} },
    { table: 'schema_migrations', grants: { app_staff: all(S(SYSTEM_VIEW)), app_system: SYS_SIU } },

    // reference data (§4.4.1)
    { table: 'grantees', grants: { ...REF_READ, app_system: SYS_SIU } },
    { table: 'grantee_branches', grants: { ...REF_READ, app_system: SYS_SIU } },
    { table: 'gremios', grants: { ...REF_READ, app_system: SYS_SIU } },
    { table: 'signup_days', grants: { ...REF_READ, app_system: SYS_SIU } },
    { table: 'shock_periods', appendOnly: true, grants: { ...REF_READ, app_system: all(S(), I()) } },
    { table: 'benchmarks', appendOnly: true, grants: { ...REF_READ, app_system: all(S(), I()) } },
    { table: 'ceiling_param_sets', appendOnly: true, grants: { ...REF_READ, app_system: all(S(), I()) } },
    { table: 'legal_text_versions', appendOnly: true, grants: { ...REF_READ, app_system: all(S(), I()) } },

    // borrower account & authentication (§4.4.2)
    { table: 'borrowers', borrowerCol: 'id', grants: {
      app_auth: all(S(), I(), U(undefined, ['status', 'onboarding_step'])),   // pre-auth by phone_bidx: no predicate
      app_borrower: all(S('@own'), U('@own', ['onboarding_step', 'updated_at'])),
      app_staff: all(S('@stf')),
      app_system: SYS_SU } },
    { table: 'borrower_identity', grants: {
      app_borrower: all(S('@own'), U('@own', ['nit_enc'])),
      app_lender: all(S("@lend('identity', tier)", IDENTITY_LENDER_COLS)),
      app_staff: all(S('@stf')),
      app_system: SYS_SIUD } },
    { table: 'borrower_business', grants: {
      app_borrower: all(S('@own'), I('@own'), U('@own')),
      app_lender: all(S("@lend('business', tier)")),
      app_staff: all(S('@stf')),
      app_system: SYS_SUD } },
    { table: 'borrower_credentials', grants: { app_auth: all(S(), I(), U()), app_system: SYS_SU } },
    { table: 'borrower_devices', grants: {
      app_auth: all(S(), I(), U(undefined, ['status', 'label', 'ua_family', 'staff_marked', 'last_seen_at', 'revoked_at', 'revoke_reason'])),
      app_borrower: all(S('@own'), U('@own', ['revoked_at', 'revoke_reason'])),
      app_staff: all(S('@stf')),
      app_system: SYS_SUD } },
    { table: 'device_events', sequences: ['device_events_id_seq'], grants: {
      app_auth: all(S(), I(), U()), app_borrower: all(S('@own')), app_system: SYS_SUD } },
    { table: 'borrower_passkeys', grants: {
      app_auth: all(S(), I(), U()), app_borrower: all(S('@own'), U('@own', ['revoked_at'])), app_system: SYS_SUD } },
    { table: 'borrower_sessions', grants: {
      app_auth: all(S(), I(), U()), app_borrower: all(S('@own'), U('@own', ['revoked_at', 'revoke_reason'])), app_system: SYS_SUD } },
    { table: 'auth_flows', grants: {
      app_auth: all(S(), I(), U()), app_borrower: all(S('@own'), I('@own'), U('@own')), app_system: all(S(), D()) } },
    { table: 'otp_challenges', grants: {
      app_auth: all(S(), I(), U()), app_borrower: all(S('@own'), I('@own'), U('@own')), app_system: all(S(), D()) } },
    { table: 'borrower_webauthn_challenges', grants: {
      app_auth: all(S(), I(), U()), app_borrower: all(S('@own'), I('@own'), U('@own')), app_system: all(S(), D()) } },
    { table: 'step_up_challenges', grants: {
      app_auth: all(S(), U(undefined, ['status', 'pin_verified_at'])),
      // only app_auth (PinService) writes pin_verified_at, so the completed-proof CHECK shows the PIN step really ran
      app_borrower: all(S('@own'), I('@own'), U('@own', ['status', 'otp_challenge_id', 'completed_at', 'used_at'])),
      app_system: all(S(), D()) } },
    { table: 'pin_proofs', grants: {
      app_auth: all(S(), I()), app_borrower: all(S('@own'), U('@own', ['used_at'])), app_system: all(S(), D()) } },
    { table: 'recovery_cases', viaFunctions: ['app_lender', 'app_staff'], grants: {
      app_auth: all(S(), I(), U()), app_borrower: all(S('@own'), I('@own')), app_system: SYS_SUD } },
    { table: 'phone_changes', grants: {
      app_auth: all(S(), I(), U()), app_borrower: all(S('@own'), I('@own')), app_system: SYS_SUD } },
    { table: 'staff_device_markers', grants: { app_auth: all(S()), app_system: SYS_SIU } },
    { table: 'short_links', grants: { app_borrower: all(S('@own')), app_system: SYS_SIUD } },
    { table: 'notifications', viaFunctions: DATA_ROLES, grants: { app_borrower: all(S('@own')), app_system: SYS_SIUD } },
    { table: 'promoter_tickets', viaFunctions: ['app_borrower', 'app_public'], grants: { app_system: SYS_SIU } },

    // identity verification (§4.4.3)
    { table: 'identity_checks', grants: {
      app_borrower: all(S('@own', IDENTITY_CHECK_BORROWER_COLS)),
      app_staff: all(S('@stf'), U('@stf', IDENTITY_CHECK_STAFF_UPDATE)),
      app_system: SYS_SIUD } },
    { table: 'identity_images', grants: {
      app_borrower: all(I('@own')),                                  // via upload consume; lenders never
      app_staff: all(S('@stf')),
      app_system: SYS_SUD } },
    { table: 'duplicate_cases', grants: {
      app_staff: all(...(() => {
        const p = 'EXISTS (SELECT 1 FROM unnest(duplicate_cases.borrower_ids) b WHERE staff_can_access(b) AND access_logged(b))';
        return [S(p), U(p)];
      })()),
      app_system: SYS_SIU } },

    // documents (§4.4.4)
    { table: 'upload_sessions', grants: { app_borrower: all(S('@own'), I('@own'), U('@own')), app_system: SYS_SUD } },
    { table: 'documents', grants: {
      app_borrower: all(S('@own'),
        I("@own AND scan_status = 'pending' AND forensics_status = 'pending' AND parse_status = 'pending' AND status = 'processing'")),
      app_staff: all(S('@stf')),                                     // lenders never see documents in v0
      app_system: SYS_SU } },
    { table: 'document_forensics', appendOnly: true, borrowerVia: { table: 'documents', fk: 'document_id' }, grants: {
      app_borrower: all(S('@own')), app_staff: all(S('@stf')), app_system: all(S(), I()) } },
    { table: 'statement_parses', borrowerVia: { table: 'documents', fk: 'document_id' }, grants: {
      app_borrower: all(S('@own')), app_staff: all(S('@stf')), app_system: all(S(), I()) } },
    { table: 'income_transactions', grants: { app_staff: all(S('@stf')), app_system: all(S(), I(), D()) } },

    // profile (§4.4.5)
    { table: 'data_items', grants: {
      app_borrower: all(S('@own'),
        I("@own AND created_by = 'borrower' AND source = 'self_report' AND tier = 'self_reported' AND evidence IS NULL"),
        U("@own AND created_by = 'borrower'", ['status'])),
      app_lender: all(S("@lend(split_part(item_type, '.', 1), tier)")),
      app_staff: all(S('@stf')),
      app_system: SYS_SIUD } },
    { table: 'obligations', grants: {
      app_borrower: all(S('@own'), I("@own AND source = 'self_report' AND tier = 'self_reported'"),
        U('@own', undefined, "@own AND source = 'self_report' AND tier = 'self_reported'")),
      app_lender: all(S("@lend('obligations', tier)")),
      app_staff: all(S('@stf')),
      app_system: SYS_SIUD } },
    { table: 'essentials', grants: {
      app_borrower: all(S('@own'), I('@own'), U('@own')),
      app_lender: all(S("@lend('essentials', tier)")),
      app_staff: all(S('@stf')),
      app_system: SYS_SUD } },
    { table: 'income_summaries', grants: {
      app_borrower: all(S('@own')),
      app_lender: all(S(INCOME_SUMMARY_LEND)),                       // visible iff every month's tier is covered
      app_staff: all(S('@stf')),
      app_system: SYS_SIUD } },
    { table: 'bancoa_pulls', grants: { app_borrower: all(S('@own')), app_staff: all(S('@stf')), app_system: SYS_SIUD } },
    { table: 'data_corrections', grants: {
      app_borrower: all(S('@own'), I('@own')), app_staff: all(S('@stf'), U('@stf')), app_system: SYS_SUD } },
    { table: 'fraud_flags', grants: { app_staff: all(S('@stf'), U('@stf')), app_system: SYS_SIU } },

    // consent (§4.4.6)
    { table: 'consent_drafts', grants: { app_borrower: all(S('@own'), I('@own'), U('@own')), app_system: SYS_SUD } },
    { table: 'consent_requests', viaFunctions: ['app_borrower'], grants: {
      app_lender: all(S('@lender', REQUEST_LENDER_COLS), I('@lender', REQUEST_LENDER_COLS), U('@lender', REQUEST_LENDER_COLS)),
      app_system: SYS_SU } },
    { table: 'consent_ledger', appendOnly: true, viaFunctions: ['app_borrower', 'app_lender', 'app_system'], grants: {
      app_borrower: all(S('@own')),
      app_lender: all(S('@lender', LEDGER_LENDER_COLS)),
      app_staff: all(S('@stf')),
      app_system: all(S()) } },
    { table: 'consent_state', grants: {                                // projection: no write grants at all
      app_borrower: all(S('@own')), app_lender: all(S('@lender')), app_staff: all(S('@stf')), app_system: all(S()) } },
    { table: 'consent_receipts', appendOnly: true, viaFunctions: ['app_borrower', 'app_lender'], grants: {
      app_borrower: all(S('@own')), app_system: all(S(), I()) } },
    { table: 'share_codes', viaFunctions: ['app_lender', 'app_public'], grants: {
      app_borrower: all(S('@own'), I('@own'), U('@own')), app_system: SYS_SIUD } },
    { table: 'lender_applicant_ids', grants: { app_lender: all(S('@lender')), app_system: all(S(), I()) } },
    { table: 'lender_access_tokens', viaFunctions: ['app_lender'], grants: { app_system: SYS_SU } },
    { table: 'comprehension_checks', grants: { app_borrower: all(I()), app_system: all(S()) } },   // anonymous rows; no SELECT
    { table: 'webhook_outbox', viaFunctions: ['app_borrower', 'app_lender'], grants: { app_system: SYS_SIU } },

    // outputs (§4.4.7)
    { table: 'certificates', viaFunctions: ['app_public'], grants: {
      app_borrower: all(S('@own'), U('@own', ['status', 'revoked_at'], "@own AND status = 'revoked'")),   // "Anular constancia"
      app_lender: all(S("@lend('certificate', 'signed')")),
      app_staff: all(S('@stf')),
      app_system: SYS_SIU } },
    { table: 'certificate_verifications', appendOnly: true, borrowerVia: { table: 'certificates', fk: 'certificate_id' },
      viaFunctions: ['app_public'], grants: { app_borrower: all(S('@own')), app_system: all(S()) } },
    { table: 'ceiling_results', grants: {
      app_borrower: all(S('@own')), app_lender: all(S("@lend('ceiling', 'derived')")), app_staff: all(S('@stf')), app_system: SYS_SIUD } },

    // lender interaction (§4.4.8)
    { table: 'loan_applications', grants: {
      app_borrower: all(S('@own', APPLICATION_BORROWER_COLS)),         // via view my_applications
      app_lender: all(S('@lender'), U('@lender', ['status', 'first_viewed_at', 'decided_at', 'assigned_user_id'])),
      app_staff: all(S('@stf')),
      app_system: SYS_SIU } },                                         // inserted by the consent.granted handler (lender)
    { table: 'lender_decisions', appendOnly: true, borrowerVia: { table: 'loan_applications', fk: 'application_id' },
      lenderVia: { table: 'loan_applications', fk: 'application_id' }, grants: {
      app_borrower: all(S('@own', DECISION_BORROWER_COLS)),
      app_lender: all(S('@lender'),
        I('@lender AND EXISTS (SELECT 1 FROM loan_applications p WHERE p.id = lender_decisions.application_id AND lender_consent_active(p.borrower_id))')),
      app_staff: all(S('@stf')),
      app_system: all(S()) } },
    { table: 'loans', grants: {
      app_borrower: all(S('@own', LOAN_BORROWER_COLS)), app_lender: all(S('@lender'), I('@lender')), app_staff: all(S('@stf')), app_system: SYS_SU } },
    { table: 'repayment_submissions', appendOnly: true, grants: { app_lender: all(S('@lender'), I('@lender')), app_system: all(S()) } },
    { table: 'repayment_reports', appendOnly: true, borrowerVia: { table: 'loans', fk: 'loan_id' }, grants: {
      app_borrower: all(S('@own', REPAYMENT_BORROWER_COLS)),         // via view my_repayments
      app_lender: all(S('@lender'), I('@lender AND reporting_authorized(loan_id)')),
      app_system: all(S()) } },
    { table: 'referrals', grants: {
      app_borrower: all(S('@own', REFERRAL_BORROWER_COLS)), app_lender: all(S('@lender'), I('@lender')), app_staff: all(S('@stf')), app_system: SYS_SU } },
    { table: 'pilot_baselines', grants: { app_lender: all(S('@lender'), I('@lender')), app_system: all(S()) } },
    { table: 'portal_exports', grants: { app_lender: all(S('@lender'), I('@lender')), app_system: all(S()) } },

    // review, support, emergency mirror (§4.4.9)
    { table: 'review_items', grants: {
      // open items are visible for counts and "take" (the console selects only id/queue/priority/created_at for them)
      app_staff: all(S(REVIEW_STAFF), U(REVIEW_STAFF, undefined, 'assigned_to = app_staff_id() OR assigned_to IS NULL')),
      app_system: SYS_SIU } },
    { table: 'review_actions', appendOnly: true, grants: {
      app_staff: all(S('staff_id = app_staff_id()'),
        I('staff_id = app_staff_id() AND EXISTS (SELECT 1 FROM review_items p WHERE p.id = review_actions.review_item_id AND p.assigned_to = app_staff_id())')),
      app_system: all(S(), I()) } },
    { table: 'emergency_access_mirror', grants: { app_staff: all(S('staff_id = app_staff_id()')), app_system: all(S(), I(), D()) } },
    { table: 'support_codes', viaFunctions: ['app_staff'], grants: { app_borrower: all(I('@own')), app_system: all(S(), D()) } },
    { table: 'support_cases', grants: {
      app_staff: all(S('staff_id = app_staff_id()'), U('staff_id = app_staff_id()')), app_system: all(S(), D()) } },

    // self-service (§4.4.10)
    { table: 'rebuild_plans', grants: { app_borrower: all(S('@own'), U('@own')), app_system: SYS_SIUD } },
    { table: 'rebuild_tasks', borrowerVia: { table: 'rebuild_plans', fk: 'plan_id' }, grants: {
      app_borrower: all(S('@own'), U('@own')), app_system: SYS_SIUD } },
    { table: 'rebuild_checkins', borrowerVia: { table: 'rebuild_plans', fk: 'plan_id' }, grants: {
      app_borrower: all(S('@own'), U('@own')), app_system: SYS_SIUD } },
    { table: 'complaints', viaFunctions: ['app_borrower', 'app_public'], grants: {
      app_borrower: all(S('@own'), I('@own')),                         // confirmation via complaint_confirm()
      app_staff: all(S(`assigned_to = app_staff_id() OR ${COMPLAINT_STAFF}`), U(`assigned_to = app_staff_id() OR ${COMPLAINT_STAFF}`)),
      app_system: SYS_SU } },
    { table: 'complaint_events', appendOnly: true, borrowerVia: { table: 'complaints', fk: 'complaint_id' }, viaFunctions: ['app_public'], grants: {
      app_borrower: all(S('@own AND visible_to_borrower'), I('@own')),
      app_staff: all(...(() => {
        const p = `EXISTS (SELECT 1 FROM complaints p WHERE p.id = complaint_events.complaint_id AND (p.assigned_to = app_staff_id() OR ${COMPLAINT_STAFF}))`;
        return [S(p), I(p)];
      })()),
      app_system: all(S(), I()) } },
    { table: 'whatsapp_inbound', viaFunctions: ['app_borrower'], grants: {
      app_borrower: all(S('EXISTS (SELECT 1 FROM borrowers b WHERE b.id = app_borrower_id() AND b.phone_bidx = whatsapp_inbound.from_phone_bidx)')),
      app_staff: all(S(COMPLAINT_STAFF)),
      app_system: SYS_SIU } },                                         // insert under selfservice.whatsapp_inbound
    { table: 'data_exports', grants: { app_borrower: all(S('@own'), I('@own'), U('@own')), app_system: SYS_SUD } },
    { table: 'deletion_requests', grants: { app_borrower: all(S('@own'), I('@own'), U('@own')), app_system: SYS_SU } },
    { table: 'retained_identities', grants: {
      app_staff: all(S(`${staffHas('compliance_officer')} AND access_logged(borrower_id)`)),
      app_system: all(S(), I()) } },                                   // S: the ASFI archive export reads it (§7.14)

    // borrower views (0019_views; security_invoker)
    { table: 'borrower_access_log', kind: 'view', grants: { app_borrower: all(S()) } },
    { table: 'my_identity_status', kind: 'view', grants: { app_borrower: all(S()) } },
    { table: 'my_applications', kind: 'view', grants: { app_borrower: all(S()) } },
    { table: 'my_repayments', kind: 'view', grants: { app_borrower: all(S()) } },
  ],
  functions: [
    { signature: 'app_claim(text)', roles: DATA_ROLES },
    { signature: 'app_uuid(text)', roles: DATA_ROLES },
    { signature: 'app_now()', roles: DATA_ROLES },
    { signature: 'app_borrower_id()', roles: DATA_ROLES },
    { signature: 'app_lender_id()', roles: DATA_ROLES },
    { signature: 'app_staff_id()', roles: DATA_ROLES },
    { signature: 'review_queues_for(text)', roles: DATA_ROLES },
    { signature: 'access_logged(uuid)', roles: ['app_lender', 'app_staff'] },
    { signature: 'lender_consent_covers(uuid, text, text)', roles: ['app_lender'] },
    { signature: 'lender_consent_active(uuid)', roles: ['app_lender'] },
    { signature: 'staff_can_access(uuid)', roles: ['app_staff'] },
    { signature: 'reporting_authorized(uuid)', roles: ['app_lender'] },
    { signature: 'audit_append(jsonb, bytea, bytea)', roles: DATA_ROLES },
    { signature: 'checkpoint_append(text, bytea, bytea)', roles: ['app_system'] },
    { signature: 'consent_append_grant(jsonb, bytea)', roles: ['app_borrower'], note: 'NN-8: only the borrower can grant' },
    { signature: 'consent_append_revoke(jsonb, bytea)', roles: ['app_borrower'] },
    { signature: 'consent_append_completed(jsonb, bytea)', roles: ['app_lender'] },
    { signature: 'consent_append_system(jsonb, bytea)', roles: ['app_system'] },
    { signature: 'event_emit(text, jsonb, uuid)', roles: DATA_ROLES },
    { signature: 'notify_enqueue(jsonb)', roles: DATA_ROLES },
    { signature: 'webhook_enqueue(jsonb)', roles: ['app_borrower', 'app_lender', 'app_system'] },
    { signature: 'receipt_append(jsonb)', roles: ['app_borrower', 'app_lender', 'app_system'] },
    { signature: 'rate_take(text, integer, double precision, integer)', roles: DATA_ROLES },
    { signature: 'idem_lookup(text, text, text, bytea)', roles: ['app_lender'] },
    { signature: 'idem_store(text, text, text, bytea, integer, bytea)', roles: ['app_lender'] },
    { signature: 'next_yearly_ref(text, integer)', roles: ['app_borrower', 'app_lender', 'app_staff', 'app_public', 'app_system'] },
    { signature: 'share_code_resolve(bytea)', roles: ['app_lender'] },
    { signature: 'public_verify_certificate(text, bytea, bytea, text, bytea, text)', roles: ['app_public'] },
    { signature: 'token_issue(jsonb)', roles: ['app_lender'] },
    { signature: 'token_lookup(bytea)', roles: ['app_lender'] },
    { signature: 'consent_request_claim(uuid, bytea, text, text)', roles: ['app_borrower'] },
    { signature: 'consent_request_decline(uuid)', roles: ['app_borrower'] },
    { signature: 'consent_request_target(uuid, jsonb)', roles: ['app_lender'] },
    { signature: 'support_code_redeem(bytea)', roles: ['app_staff'] },
    { signature: 'recovery_attest(bytea, bytea, uuid)', roles: ['app_lender', 'app_staff'] },
    { signature: 'complaint_public_create(jsonb)', roles: ['app_public'] },
    { signature: 'complaint_public_track(text, bytea)', roles: ['app_public'] },
    { signature: 'complaint_confirm(jsonb)', roles: ['app_borrower'] },
    { signature: 'ticket_link(text, text)', roles: ['app_borrower'] },
    { signature: 'promoter_ticket_list(uuid)', roles: ['app_public'] },
    // internal: executed only by their owner (definer functions and triggers)
    { signature: 'b64url_decode(text)', roles: [] },
    { signature: 'iso_ms(timestamp with time zone)', roles: [] },
    { signature: 'jcs_text(jsonb)', roles: [] },
    { signature: 'consent_insert_internal(jsonb, bytea, text)', roles: [] },
    { signature: 'consent_end_children(uuid, text, timestamp with time zone)', roles: [] },
    { signature: 'chain_link_check()', roles: [] },
    { signature: 'consent_project()', roles: [] },
    { signature: 'forbid_mutation()', roles: [] },
    { signature: 'guard_columns()', roles: [] },
    { signature: 'data_items_doc_gate()', roles: [] },
    { signature: 'review_two_person()', roles: [] },
    { signature: 'share_code_attempt()', roles: [] },
  ],
};
