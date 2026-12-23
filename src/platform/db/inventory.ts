// Data-inventory tags (§4.1) as data: every column gets
// COMMENT ON COLUMN … IS 'purpose=…;retention=…;class=…;enc=…;lender_scope=…'.
// Each table declares defaults; columns override them. genPolicies.ts reads the real column list from a database
// migrated up to the inventory migration (control/0008, bo-b/0020) and writes the COMMENT statements, so no column
// can be missed. Rules: a column named *_enc must declare enc b|s; enc≠none is only allowed on *_enc / *_wrapped
// columns. `npm run docs:inventory` (A4) renders docs/privacy/data-inventory.md from the comments.
import type { ScopeType } from '../../contracts/vocab.ts';
import type { MigrationPlaneDir } from './migrate.ts';

export type InventoryClass = 'pii' | 'financial' | 'biometric' | 'auth' | 'ops' | 'ref';
export interface ColumnTags { purpose: string; retention: string; class: InventoryClass; enc: 'b' | 's' | 'none'; lender_scope: ScopeType | 'none' }
export interface TableInventory {
  purpose: string;
  retention: string;
  class: InventoryClass;
  lender_scope?: ScopeType | 'none';
  columns?: Readonly<Record<string, Partial<ColumnTags>>>;
}

const pii = { class: 'pii' } as const;
const auth = { class: 'auth' } as const;
const hmacPii = { class: 'pii', purpose: 'keyed hash for lookups and velocity checks (not reversible)' } as const;

export const CONTROL_INVENTORY: Readonly<Record<string, TableInventory>> = {
  orgs: { purpose: 'platform, lender and gremio organizations', retention: 'life of the organization', class: 'ops' },
  lender_branches: { purpose: 'lender branches for officer scope', retention: 'life of the organization', class: 'ops' },
  org_users: {
    purpose: 'named org user accounts and their roles', retention: 'life of account then 5 y', class: 'ops',
    columns: { email: pii, email_lower: pii, full_name: pii, background_check_ref: pii, roles: auth, mfa_enrolled_at: auth,
      security_owner: auth },
  },
  webauthn_credentials: { purpose: 'org user passkeys (the only org login)', retention: 'until revoked then 30 d', class: 'auth' },
  webauthn_challenges: { purpose: 'single-use WebAuthn challenges', retention: '30 d after use or expiry', class: 'auth' },
  org_invites: { purpose: 'invitation links for org users', retention: '30 d after acceptance or expiry', class: 'auth', columns: { email: pii } },
  org_sessions: { purpose: 'org user sessions', retention: '30 d after end', class: 'auth', columns: { ip_hmac: hmacPii, geo_country: { class: 'ops' } } },
  org_notifications: { purpose: 'emails to org users (ids only)', retention: '90 d', class: 'ops', columns: { to_email: pii } },
  api_clients: { purpose: 'lender API clients', retention: 'life of the integration', class: 'ops' },
  api_client_certs: { purpose: 'mTLS client certificates of lender API clients', retention: 'life of the integration', class: 'auth' },
  api_client_keys: { purpose: 'lender request and report signing keys', retention: 'life of the integration', class: 'auth' },
  api_nonces: { purpose: 'replay protection for signed API requests', retention: '15 min', class: 'auth' },
  rate_limit_buckets: { purpose: 'token buckets for rate limits', retention: 'ephemeral', class: 'ops' },
  settings_change_requests: { purpose: 'two-person settings changes', retention: '10 y', class: 'ops' },
  runtime_settings: { purpose: 'runtime settings applied by approved changes', retention: 'life of platform', class: 'ops' },
  launch_gates: { purpose: 'launch gates and their status', retention: 'life of platform', class: 'ops' },
  launch_gate_evidence: { purpose: 'evidence attached to launch gates (no personal data)', retention: '10 y', class: 'ops' },
  access_reviews: { purpose: 'quarterly access reviews', retention: '10 y', class: 'ops' },
  access_review_items: { purpose: 'one decision per reviewed account', retention: '10 y', class: 'ops' },
  emergency_access_grants: {
    purpose: 'break-glass access requests and approvals', retention: '10 y', class: 'ops',
    columns: { borrower_ids: { class: 'pii', purpose: 'opaque borrower ids named by the grant' } },
  },
  legal_requests: {
    purpose: 'requests from authorities and their decisions', retention: '10 y', class: 'ops',
    columns: { borrower_ids: { class: 'pii', purpose: 'opaque borrower ids named by the order' } },
  },
  incidents: { purpose: 'security incidents and drills with 72 h clocks', retention: '10 y', class: 'ops' },
  incident_events: { purpose: 'incident timeline', retention: '10 y', class: 'ops' },
  security_findings: { purpose: 'pen test and scan findings', retention: '10 y', class: 'ops' },
  vendors: { purpose: 'vendor register and due diligence', retention: 'life of contract then 5 y', class: 'ops' },
  ops_metric_entries: { purpose: 'aggregate metrics and manual figures', retention: '10 y', class: 'ops' },
  alerts: { purpose: 'security and operations alerts (ids only)', retention: '5 y', class: 'ops' },
  alert_rule_state: { purpose: 'cursors of scheduled alert rules', retention: 'life of platform', class: 'ops' },
  ledger_heads: { purpose: 'head of each hash chain', retention: 'life of platform', class: 'ops' },
  ledger_checkpoints: { purpose: 'signed daily checkpoints of the audit chain', retention: '10 y', class: 'ops' },
  audit_events: {
    purpose: 'tamper-evident audit log of org actions', retention: '10 y', class: 'ops',
    columns: { ip_hmac: hmacPii, actor_label: { purpose: 'display label of the actor (never borrower data)' } },
  },
  job_runs: { purpose: 'idempotency of background jobs', retention: '90 d', class: 'ops' },
  schema_migrations: { purpose: 'applied migrations and their checksums', retention: 'life of platform', class: 'ops' },
  system_keys: { purpose: 'system data keys wrapped by the KEK', retention: 'life of platform', class: 'auth' },
};

const encB = (purpose?: string): Partial<ColumnTags> => ({ enc: 'b', ...(purpose ? { purpose } : {}) });
const encS = (cls: InventoryClass = 'pii', purpose?: string): Partial<ColumnTags> => ({ enc: 's', class: cls, ...(purpose ? { purpose } : {}) });
const piiB = (purpose?: string): Partial<ColumnTags> => ({ class: 'pii', enc: 'b', ...(purpose ? { purpose } : {}) });
const finB = (purpose?: string): Partial<ColumnTags> => ({ class: 'financial', enc: 'b', ...(purpose ? { purpose } : {}) });
const LIFE = 'life of account';
const LEDGER = '10 y (ASFI bureau reference)';

export const BOB_INVENTORY: Readonly<Record<string, TableInventory>> = {
  // infrastructure
  ledger_heads: { purpose: 'head of each hash chain', retention: 'life of platform', class: 'ops' },
  ledger_checkpoints: { purpose: 'signed daily checkpoints of the audit and consent chains', retention: LEDGER, class: 'ops' },
  audit_events: {
    purpose: 'tamper-evident audit log and the borrower access log', retention: LEDGER, class: 'ops',
    columns: { reason_text_enc: encS('ops', 'reason typed by staff for an unmask or emergency view'), ip_hmac: hmacPii,
      actor_label: { purpose: 'display label of the actor (never borrower data)' },
      subject_borrower_id: { purpose: 'borrower the event is about (opaque id)' } },
  },
  job_runs: { purpose: 'idempotency of background jobs', retention: '90 d', class: 'ops' },
  domain_events: { purpose: 'transactional outbox of domain events (ids and codes only)', retention: '30 d after dispatch', class: 'ops' },
  event_consumers: { purpose: 'cursor of each event handler', retention: 'life of platform', class: 'ops' },
  rate_limit_buckets: { purpose: 'token buckets for rate limits', retention: 'ephemeral', class: 'ops' },
  idempotency_keys: {
    purpose: 'idempotent lender API writes', retention: '24 h', class: 'ops',
    columns: { response_body_enc: encS('ops', 'stored response replayed for a repeated key') },
  },
  system_keys: { purpose: 'system data keys wrapped by the KEK', retention: 'life of platform', class: 'auth' },
  borrower_keys: { purpose: 'borrower data keys wrapped by the KEK (NULL means crypto-shredded)', retention: LIFE, class: 'auth' },
  yearly_refs: { purpose: 'yearly counters of tracking numbers and application refs', retention: 'life of platform', class: 'ops' },
  schema_migrations: { purpose: 'applied migrations and their checksums', retention: 'life of platform', class: 'ops' },

  // reference data
  grantees: { purpose: 'reference copy of the lenders that can receive data', retention: 'life of platform', class: 'ref' },
  grantee_branches: { purpose: 'reference copy of lender branches', retention: 'life of platform', class: 'ref' },
  gremios: { purpose: 'market associations for assisted signup', retention: 'life of platform', class: 'ref' },
  signup_days: { purpose: 'gremio signup days (velocity thresholds)', retention: 'life of platform', class: 'ref' },
  shock_periods: { purpose: 'registered income shocks (blockades, inflation)', retention: 'life of platform', class: 'ref' },
  benchmarks: { purpose: 'household cost benchmarks (third-party reference)', retention: 'life of platform', class: 'ref' },
  ceiling_param_sets: { purpose: 'versioned parameters of the affordability ceiling', retention: 'life of platform', class: 'ref' },
  legal_text_versions: { purpose: 'versioned legal and consent texts shown to borrowers', retention: 'life of platform', class: 'ref' },

  // borrower account & authentication
  borrowers: {
    purpose: 'borrower account state', retention: `${LIFE} then tombstone`, class: 'ops',
    columns: { phone_enc: piiB('account phone number'), phone_bidx: hmacPii, acquisition_ref: { purpose: 'officer code or promoter ticket (no personal data)' } },
  },
  borrower_identity: {
    purpose: 'verified identity from the KYC check', retention: `${LIFE}, name and CI kept 10 y in retained_identities`, class: 'pii',
    lender_scope: 'identity',
    columns: { full_name_enc: encB(), ci_enc: encB(), dob_enc: encB(), ci_bidx: { ...hmacPii, lender_scope: 'identity' },
      nit_enc: { enc: 'b', purpose: 'optional self-reported tax id (never shared in v0)', lender_scope: 'none' } },
  },
  borrower_business: {
    purpose: 'self-reported business profile', retention: LIFE, class: 'financial', lender_scope: 'business',
    columns: { business_desc_enc: encB(), market_label_enc: encB() },
  },
  borrower_credentials: { purpose: 'PIN hash and lockout state', retention: LIFE, class: 'auth' },
  borrower_devices: { purpose: 'device binding and the cooling-off clock', retention: `${LIFE} or until revoked then 30 d`, class: 'auth' },
  device_events: { purpose: 'device velocity signals', retention: '90 d', class: 'auth', columns: { ip_hmac: hmacPii } },
  borrower_passkeys: { purpose: 'optional borrower passkeys bound to a device', retention: 'until revoked then 30 d', class: 'auth' },
  borrower_webauthn_challenges: { purpose: 'single-use passkey challenges', retention: '30 d after use or expiry', class: 'auth' },
  borrower_sessions: { purpose: 'borrower sessions', retention: '30 d after end', class: 'auth' },
  auth_flows: {
    purpose: 'pre-auth signup, login and recovery flows', retention: '24 h', class: 'auth',
    columns: { phone_enc: encS('pii', 'phone typed during the flow'), phone_bidx: hmacPii, ip_hmac: hmacPii },
  },
  otp_challenges: {
    purpose: 'one-time codes (stored as keyed hashes)', retention: '24 h', class: 'auth',
    columns: { phone_enc: encS('pii', 'phone the code was sent to'), phone_bidx: hmacPii, ip_hmac: hmacPii },
  },
  step_up_challenges: { purpose: 'PIN + OTP confirmation bound to one action', retention: '30 d after use or expiry', class: 'auth' },
  pin_proofs: { purpose: 'single-use proof of a correct PIN', retention: '30 d', class: 'auth' },
  recovery_cases: { purpose: 'account recovery cases', retention: LIFE, class: 'auth' },
  phone_changes: {
    purpose: 'phone number changes', retention: LIFE, class: 'auth',
    columns: { new_phone_enc: piiB('new phone number'), new_phone_bidx: hmacPii },
  },
  staff_device_markers: { purpose: 'markers of staff devices (consent refused on them)', retention: '30 d', class: 'auth' },
  short_links: { purpose: 'short links to logged-in pages', retention: '30 d', class: 'ops' },
  notifications: {
    purpose: 'WhatsApp and SMS notifications (notification text only)', retention: '90 d', class: 'ops',
    columns: { to_phone_enc: encS('pii', 'recipient phone'), to_phone_bidx: hmacPii },
  },
  promoter_tickets: { purpose: 'gremio promoter tickets (status only)', retention: '1 y', class: 'ops' },

  // identity verification
  identity_checks: {
    purpose: 'identity verification attempts and results', retention: `${LIFE}, vendor summary kept 10 y`, class: 'pii',
    columns: { extracted_enc: encB('data read from the CI by the vendor'), extracted_ci_bidx: hmacPii,
      face_cluster_bidx: { class: 'biometric', purpose: 'keyed hash of the vendor face cluster (duplicate detection)' },
      face_result: { class: 'biometric' }, face_score: { class: 'biometric' }, liveness_result: { class: 'biometric' },
      liveness_score: { class: 'biometric' }, liveness_mode: { class: 'ops' }, status: { class: 'ops' } },
  },
  identity_images: {
    purpose: 'raw KYC images (CI and selfie) for the verification window', retention: '90 d after the check (legal hold extends)',
    class: 'biometric', columns: { image_dek_wrapped: { enc: 'b', class: 'auth', purpose: 'per-image key, destroyed at purge' } },
  },
  duplicate_cases: { purpose: 'possible duplicate accounts under review', retention: LIFE, class: 'ops' },

  // documents
  upload_sessions: {
    purpose: 'resumable uploads in progress', retention: '24 h', class: 'ops',
    columns: { upload_dek_wrapped: { enc: 's', class: 'auth', purpose: 'per-upload key of the staging chunks' } },
  },
  documents: {
    purpose: 'uploaded statements and attachments (hashed, write-once)', retention: `${LIFE} (WORM lock 10 y, crypto-shredded)`, class: 'financial',
    columns: { dek_wrapped: { enc: 'b', class: 'auth', purpose: 'per-object key of the original' }, sha256: { class: 'ops' } },
  },
  document_forensics: { purpose: 'forensic checks per document', retention: LIFE, class: 'ops', columns: { detail_enc: encB('author names and similar details') } },
  statement_parses: {
    purpose: 'parsed statement results', retention: LIFE, class: 'financial',
    columns: { totals_enc: encB(), result_enc: encB('parsed months, transactions and holder name') },
  },
  income_transactions: {
    purpose: 'income transactions for summaries and round-trip checks (never shown raw)', retention: '24 months rolling', class: 'financial',
    columns: { amount_enc: encB(), counterparty_hmac: { purpose: 'keyed hash of the counterparty' }, own_account_hmac: { purpose: 'keyed hash of own accounts' } },
  },

  // profile
  data_items: {
    purpose: 'monthly income, savings and business cost values with tier and evidence', retention: LIFE, class: 'financial',
    lender_scope: 'income', columns: { value_enc: encB(), round_trip_excluded_enc: encB('amount excluded while a round trip is reviewed') },
  },
  obligations: {
    purpose: 'declared and verified debts incl. pasanaku', retention: LIFE, class: 'financial', lender_scope: 'obligations',
    columns: { details_enc: encB(), monthly_equiv_enc: encB() },
  },
  essentials: { purpose: 'household essentials and housing', retention: LIFE, class: 'financial', lender_scope: 'essentials', columns: { amounts_enc: encB() } },
  income_summaries: { purpose: 'reproducible income summaries', retention: LIFE, class: 'financial', lender_scope: 'income', columns: { stats_enc: encB() } },
  bancoa_pulls: {
    purpose: 'authorized Banco A history pulls', retention: `${LIFE}, raw response 30 d`, class: 'financial',
    columns: { response_enc: encB('raw pull response kept for disputes') },
  },
  data_corrections: { purpose: 'borrower corrections and error flags', retention: LIFE, class: 'financial', columns: { proposed_enc: encB(), note_enc: encB() } },
  fraud_flags: { purpose: 'fraud signals (ids, counts and keyed hashes only)', retention: '5 y', class: 'ops' },

  // consent
  consent_drafts: { purpose: 'consent screen drafts bound to the step-up hash', retention: '30 d', class: 'ops' },
  consent_requests: {
    purpose: 'assisted and remote consent requests', retention: '1 y', class: 'ops',
    columns: { claimer_hint: { class: 'pii', purpose: 'masked hint shown to the officer' } },
  },
  consent_ledger: { purpose: 'append-only hash-chained consent records', retention: LEDGER, class: 'ops' },
  consent_state: { purpose: 'projection of the consent ledger', retention: LEDGER, class: 'ops' },
  consent_receipts: { purpose: 'signed consent receipts', retention: LEDGER, class: 'ops' },
  share_codes: { purpose: 'share codes for lenders and certificate checks', retention: 'certificate life or 30 d', class: 'auth', columns: { code_enc: encB('lets the borrower see the code again') } },
  lender_applicant_ids: { purpose: 'per-lender pseudonymous applicant ids', retention: LIFE, class: 'ops' },
  lender_access_tokens: { purpose: 'consent-bound lender API tokens (hashed)', retention: '30 d after expiry', class: 'auth' },
  comprehension_checks: { purpose: 'anonymous consent comprehension answers', retention: '5 y', class: 'ops' },
  webhook_outbox: { purpose: 'signed webhooks to lenders (ids and codes only)', retention: '90 d', class: 'ops' },

  // outputs
  certificates: {
    purpose: 'signed income certificates', retention: `${LIFE} (WORM lock 10 y, crypto-shredded)`, class: 'financial', lender_scope: 'certificate',
    columns: { snapshot_enc: encB(), public_summary: { class: 'pii', purpose: 'holder initials and last CI digits shown by the public check' } },
  },
  certificate_verifications: { purpose: 'public certificate checks', retention: '5 y', class: 'ops', columns: { ip_hmac: hmacPii } },
  ceiling_results: { purpose: 'affordability ceiling results', retention: LIFE, class: 'financial', lender_scope: 'ceiling', columns: { inputs_enc: encB(), outputs_enc: encB() } },

  // lender interaction
  loan_applications: { purpose: 'loan applications under a consent', retention: '10 y', class: 'ops' },
  lender_decisions: {
    purpose: 'lender decisions (append-only)', retention: '10 y', class: 'financial',
    columns: { note_enc: encB(), amount_enc: encB(), installment_enc: encB() },
  },
  loans: { purpose: 'loans opened by approved decisions', retention: '10 y', class: 'financial', columns: { amount_enc: encB() } },
  repayment_submissions: { purpose: 'signed repayment submissions', retention: '10 y', class: 'ops' },
  repayment_reports: { purpose: 'monthly repayment status reported by the lender', retention: '10 y', class: 'financial' },
  referrals: { purpose: 'referrals to the rebuild track', retention: '5 y', class: 'ops' },
  pilot_baselines: { purpose: 'lender pilot baselines (aggregates)', retention: '10 y', class: 'ops' },
  portal_exports: { purpose: 'watermarked portal exports', retention: '10 y', class: 'ops' },

  // review, support, emergency mirror
  review_items: { purpose: 'review queue items', retention: '5 y', class: 'ops', columns: { first_note_enc: encB(), second_note_enc: encB() } },
  review_actions: { purpose: 'review actions (append-only)', retention: '5 y', class: 'ops', columns: { note_enc: encB() } },
  emergency_access_mirror: { purpose: 'active break-glass grants (mirror of the control plane)', retention: 'until the grant ends', class: 'ops' },
  support_codes: { purpose: 'single-use support codes (keyed hashes)', retention: '30 d', class: 'auth' },
  support_cases: { purpose: 'support cases opened with a borrower code', retention: '5 y', class: 'ops' },

  // self-service
  rebuild_plans: { purpose: 'rebuild track plans', retention: LIFE, class: 'ops' },
  rebuild_tasks: { purpose: 'rebuild track tasks', retention: LIFE, class: 'ops' },
  rebuild_checkins: { purpose: 'monthly rebuild check-ins (booleans only)', retention: LIFE, class: 'ops' },
  complaints: {
    purpose: 'complaints and their legal deadlines', retention: '5 y after closure', class: 'ops',
    columns: { description_enc: encS('pii', 'complaint text (shredded on account deletion)'), contact_phone_enc: encS('pii', 'optional contact phone'),
      resolution_enc: encS('pii', 'response text') },
  },
  complaint_events: { purpose: 'complaint timeline (append-only)', retention: '5 y after closure', class: 'ops', columns: { text_enc: encS('pii', 'note or response text') } },
  whatsapp_inbound: {
    purpose: 'inbound WhatsApp messages pending login', retention: '72 h', class: 'pii',
    columns: { from_phone_enc: encS('pii', 'sender phone'), text_enc: encS('pii', 'message text (never echoed back)'), from_phone_bidx: hmacPii },
  },
  data_exports: { purpose: 'borrower data downloads', retention: '30 d', class: 'ops' },
  deletion_requests: { purpose: 'account deletion requests and executor steps', retention: '10 y', class: 'ops' },
  retained_identities: {
    purpose: 'identities kept for the ASFI written-authorization archive', retention: '10 y after deletion', class: 'pii',
    columns: { name_enc: encS('pii'), ci_enc: encS('pii') },
  },
};

export function inventoryFor(plane: MigrationPlaneDir): Readonly<Record<string, TableInventory>> {
  return plane === 'control' ? CONTROL_INVENTORY : BOB_INVENTORY;
}

/** Final tags of one column, or the problems found. */
export function columnTags(table: string, column: string, inv: TableInventory): { tags: ColumnTags | null; problems: string[] } {
  const o = inv.columns?.[column] ?? {};
  const tags: ColumnTags = {
    purpose: o.purpose ?? inv.purpose, retention: o.retention ?? inv.retention, class: o.class ?? inv.class,
    enc: o.enc ?? 'none', lender_scope: o.lender_scope ?? inv.lender_scope ?? 'none',
  };
  const problems: string[] = [];
  if (column.endsWith('_enc') && tags.enc === 'none') problems.push(`${table}.${column}: *_enc columns must declare enc b|s`);
  if (tags.enc !== 'none' && !/_(enc|wrapped)$/.test(column)) problems.push(`${table}.${column}: enc=${tags.enc} on a column that is not *_enc`);
  for (const [k, v] of Object.entries(tags)) if (/[;=']/.test(String(v)) || String(v).trim() === '') problems.push(`${table}.${column}: bad ${k} value`);
  return problems.length ? { tags: null, problems } : { tags, problems };
}

export function formatTags(t: ColumnTags): string {
  return `purpose=${t.purpose};retention=${t.retention};class=${t.class};enc=${t.enc};lender_scope=${t.lender_scope}`;
}
