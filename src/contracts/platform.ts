// src/contracts/platform.ts
import type { Context } from 'hono';
import type { AppEnv, OrgUserCtx } from './http.ts';
import type { View, AuditAction, ReviewItemView, DataRightsContributor, GateCheckResult, ScopedSection, LenderReadCtx } from './module.ts';
import type { Kms, ObjectStore, BucketName, HmacKeyName } from './adapters.ts';
import type { DomainEventName, DomainEventPayload } from './events.ts';
import type {
  ModuleKey, ActorType, PurposeCode, OutboundScope, ReviewQueue, FraudFlagCode, FraudEffect, AlertCode, AlertSeverity,
  NotificationTemplateId, OrgNotificationTemplateId, SettingsChangeKind, GateId, LegalTextKind, OrgRole, PinProofPurpose,
  AcquisitionChannel, UploadPurpose, ShockKind,
} from './vocab.ts';
import type {
  Uuid, BorrowerId, OrgUserId, OrgId, LenderId, ConsentId, ApplicationId, ApplicantId, UploadId, ReviewItemId, PlaneId,
  IsoDate, YearMonth, CertificatePublicId,
} from './primitives.ts';

// ── database ──────────────────────────────────────────────────────────────────────────────────────
export type DbRole = 'app_auth' | 'app_borrower' | 'app_lender' | 'app_staff' | 'app_public' | 'app_system'
  | 'ctl_public' | 'ctl_org' | 'ctl_gateway' | 'ctl_system';
/** Set once per transaction with set_config(…, true) (§4.2). `now` is accepted only outside pilot. */
export interface Claims {
  request_id: string; now?: string;
  flow_id?: string; borrower_id?: string; session_id?: string; device_id?: string; step_up_id?: string; pin_proof_id?: string;
  actor_type?: 'borrower' | 'lender_user' | 'api_client' | 'staff' | 'public' | 'system'; actor_id?: string;
  lender_id?: string; consent_id?: string; access_event_id?: string;
  staff_id?: string; staff_roles?: string; review_item_id?: string; support_case_id?: string; emergency_grant_id?: string;
  promoter_user_id?: string; job?: string;
  org_user_id?: string; org_id?: string; org_kind?: string; roles?: string; api_client_id?: string;
}
export interface SqlStatement { readonly text: string; readonly values: readonly unknown[] }   // built only by the `sql` tag
export interface Tx {
  readonly role: DbRole; readonly plane: PlaneId | 'control';
  query<R = Record<string, unknown>>(q: SqlStatement): Promise<readonly R[]>;
  one<R = Record<string, unknown>>(q: SqlStatement): Promise<R>;                 // exactly one row, else throws
  maybeOne<R = Record<string, unknown>>(q: SqlStatement): Promise<R | null>;
  execute(q: SqlStatement): Promise<{ rowCount: number }>;
  setClaim(name: 'access_event_id' | 'consent_id' | 'review_item_id', value: string): Promise<void>;   // only these mid-tx
  afterCommit(fn: () => void): void;
}
/** Nesting on one plane ⇒ NestedTransactionError; > 2 s ⇒ watchdog (§2.4). */
export interface Db { withRole<T>(role: DbRole, claims: Claims, fn: (tx: Tx) => Promise<T>): Promise<T> }
export interface PlaneHandle { readonly id: PlaneId; readonly db: Db; readonly kms: Kms; readonly objects: ObjectStore }
export interface ControlPlaneHandle { readonly id: 'control'; readonly db: Db; readonly kms: Kms; readonly objects: ObjectStore }
export interface PlaneRegistry { get(id: PlaneId): PlaneHandle; enabled(): readonly PlaneId[]; webPlane(): PlaneHandle }

// ── basics ────────────────────────────────────────────────────────────────────────────────────────
export interface Clock { now(): Date; today(): IsoDate }                    // America/La_Paz calendar
export interface Logger {
  debug(event: string, ids?: Readonly<Record<string, unknown>>): void;
  info(event: string, ids?: Readonly<Record<string, unknown>>): void;
  warn(event: string, ids?: Readonly<Record<string, unknown>>): void;
  error(event: string, ids?: Readonly<Record<string, unknown>>, err?: unknown): void;   // redacting (§2.4)
}
export interface IdService {
  uuid(): Uuid;                                                // UUIDv7
  trackingNo(tx: Tx): Promise<string>;                         // 'RC-2026-000123'
  applicationRef(tx: Tx): Promise<string>;                     // 'PA-2026-000123'
  certificatePublicId(): CertificatePublicId;                  // 'CRT-' + 10 Crockford
  shareCode(): string;                                         // 'XXXX-XXXX'
  shortCode(): string;                                         // 8 Crockford, never ≥ 3 consecutive digits (§17.3)
  applicantId(lenderId: LenderId, borrowerId: BorrowerId): ApplicantId;
}

// ── crypto (§5) ───────────────────────────────────────────────────────────────────────────────────
export type SystemKeyPurpose = 'otp' | 'notify' | 'audit' | 'idem' | 'archive' | 'exports' | 'retention' | 'support' | 'staging';
export type KeyOwner = { borrowerId: BorrowerId } | { system: SystemKeyPurpose };
export interface FieldRef { table: string; column: string; rowId: string; owner: KeyOwner }
export interface FieldCrypto {
  seal(tx: Tx, ref: FieldRef, value: unknown): Promise<Buffer>;
  open<T = unknown>(tx: Tx, ref: FieldRef, ciphertext: Buffer): Promise<T>;    // KeyUnavailableError when the role cannot read the DEK (E5)
  sealObject(tx: Tx, o: { bucket: BucketName; key: string; owner: KeyOwner; plaintext: Uint8Array }):
    Promise<{ ciphertext: Uint8Array; sha256Hex: string; dekWrapped: Buffer }>;
  openObject(tx: Tx, o: { bucket: BucketName; key: string; owner: KeyOwner; ciphertext: Uint8Array; sha256Hex: string; dekWrapped: Buffer }):
    Promise<Uint8Array>;                                       // IntegrityError on hash mismatch
  bidx(kind: HmacKeyName, value: string, version?: number): Buffer;
  codeHmac(purpose: string, code: string): Buffer;            // §5.7: the only way to hash OTP, request, share, support and complaint codes
  jcs(value: unknown): Buffer;                                 // NonCanonicalNumberError on floats
  sha256(data: Uint8Array): Buffer;
}

// ── audit (§18) ───────────────────────────────────────────────────────────────────────────────────
export interface AuditEventInput {
  action: AuditAction; outcome: 'success' | 'denied' | 'failure';
  actor: { type: ActorType; id?: string; orgId?: string; label?: string };
  subjectBorrowerId?: BorrowerId; consentId?: ConsentId; purposeCode?: PurposeCode; dataScopes?: readonly string[];
  resource?: { type: string; id: string }; reasonCode?: string; reasonText?: string;   // reasonText sealed ENC(s:audit)
  visibleToBorrower?: boolean; visibilityHoldUntil?: Date;
  details?: Readonly<Record<string, string | number | boolean | null>>;
  ipHmac?: Buffer; uaFamily?: string;
}
export interface AuditService {
  append(tx: Tx, ev: AuditEventInput): Promise<{ eventId: Uuid; seq: number }>;
  appendDetached(plane: PlaneId | 'control', ev: AuditEventInput): Promise<{ eventId: Uuid; seq: number }>;
  /** append + tx.setClaim('access_event_id'): required before any lender or staff personal-data read. */
  recordDataAccess(tx: Tx, ev: AuditEventInput & { dataScopes: readonly string[] }): Promise<Uuid>;
}
export interface AccessLogEntry {
  seq: number; occurredAt: Date; actorType: ActorType; actorLabel: string; action: AuditAction;
  dataScopes: readonly string[]; purposeCode: PurposeCode | null; consentId: ConsentId | null; resourceType: string | null;
}
export interface AccessLogService {
  list(tx: Tx /* app_borrower */, opts: { afterSeq?: number; limit: number }): Promise<readonly AccessLogEntry[]>;
  render(entries: readonly AccessLogEntry[]): View;
  toLines(entries: readonly AccessLogEntry[]): readonly { seq: number; dayEs: string; lineEs: string }[];   // plain-text JSON feed (§10.7)
}

// ── notifications, events, jobs, uploads (§17, §3.5, §10.8) ───────────────────────────────────────
export interface NotifyService {
  enqueue(tx: Tx, msg: {
    templateId: NotificationTemplateId; params: Readonly<Record<string, string>>;
    to: { borrowerId: BorrowerId } | { phoneE164: string };   // phoneE164 only before an account exists
    dedupeKey: string;
  }): Promise<{ notificationId: Uuid; status: 'queued' | 'blocked_by_guard' }>;
  shortLink(tx: Tx, borrowerId: BorrowerId | null, targetPath: string): Promise<string>;   // `${webOrigin}/r/<code>`
  enqueueOrg(msg: { templateId: OrgNotificationTemplateId; toOrgUserId: OrgUserId; params: Readonly<Record<string, string>> }): Promise<void>;
  /** Pass-through to MessagingProvider.verifyInbound for the selfservice WhatsApp hook (§17.7). */
  verifyInbound(c: Context<AppEnv>): Promise<{ fromE164: string; text: string; providerRef: string; receivedAt: string } | null>;
}
export interface EventBus { emit<N extends DomainEventName>(tx: Tx, name: N, payload: DomainEventPayload<N>): Promise<Uuid> }
export interface JobsService { kick(jobName: string): void }
export interface UploadService {
  /** Outside any transaction: decrypts and assembles the chunks, re-checks SHA-256 and the sniffed type. */
  readAssembled(uploadId: UploadId, owner: BorrowerId):
    Promise<{ bytes: Uint8Array; sha256Hex: string; sniffedType: 'application/pdf' | 'image/jpeg' | 'image/png'; size: number; purpose: UploadPurpose }>;
  markConsumed(tx: Tx, uploadId: UploadId): Promise<void>;
}

// ── reviews, fraud, alerts (§15.5, §16) ──────────────────────────────────────────────────────────
export interface ReviewService {
  /** Without tx: opens its own app_system tx. review_one_open ⇒ returns the already-open item. */
  open(input: { queue: ReviewQueue; subjectType: string; subjectId: Uuid; borrowerId: BorrowerId; priority: 1 | 2 | 3 | 4 | 5;
    reasonCodes: readonly string[]; slaBusinessDays?: number }, tx?: Tx): Promise<ReviewItemId>;
  get(tx: Tx, id: ReviewItemId): Promise<ReviewItemView | null>;
}
export interface FraudFlagService {
  raise(input: { borrowerId: BorrowerId; code: FraudFlagCode; severity: 'low' | 'medium' | 'high';
    evidence: Readonly<Record<string, string | number | boolean>>;   // ids, counts, HMAC refs only
    confirmed?: boolean;                                       // already decided by two reviewers
    effect?: FraudEffect; openReview?: boolean },              // default openReview = severity ≥ medium
    tx?: Tx /* app_system */): Promise<{ flagId: Uuid; reviewItemId: ReviewItemId | null }>;   // confirmed ⇒ emits fraud.flag_resolved
  /** Called by the console's `fraud` review handler; emits fraud.flag_resolved. */
  resolve(tx: Tx /* app_system */, flagId: Uuid, input: { status: 'confirmed' | 'dismissed'; effect: FraudEffect; reviewers: readonly OrgUserId[] }): Promise<void>;
}
export interface AlertService {
  raise(a: { rule: AlertCode; severity: AlertSeverity; dedupeKey: string; subject: Readonly<Record<string, string>>; plane?: PlaneId }): Promise<void>;
}

// ── settings, gates, legal texts, reference data ─────────────────────────────────────────────────
export interface SettingsService {
  get<T = unknown>(key: string): T;
  request(by: OrgUserCtx, kind: SettingsChangeKind, targetRef: string, payload: unknown): Promise<Uuid>;
  approve(by: OrgUserCtx, requestId: Uuid): Promise<void>;     // approver ≠ requester (CHECK) + fresh assertion
  reject(by: OrgUserCtx, requestId: Uuid, note: string): Promise<void>;
  onApplied(kind: SettingsChangeKind, fn: (req: { id: Uuid; targetRef: string; payload: unknown }) => Promise<void>): void;
}
export interface GateStatusRow {
  id: GateId; titleEs: string; kind: 'organizational' | 'technical' | 'hybrid'; blocking: boolean;
  status: 'open' | 'in_progress' | 'evidence_submitted' | 'approved'; autoCheck: GateCheckResult | null; evidenceCount: number;
}
export interface GatesService {
  evaluate(): Promise<{ go: boolean; rows: readonly GateStatusRow[] }>;
  addEvidence(by: OrgUserCtx, gateId: GateId, e: { kind: 'document' | 'report' | 'test_run' | 'signed_letter' | 'screenshot' | 'link';
    title: string; bytes?: Uint8Array; link?: string; note?: string }): Promise<Uuid>;   // PII scan rejects (§3.4)
  approve(by: OrgUserCtx, gateId: GateId): Promise<void>;
}
export interface LegalTextVersion {
  id: Uuid; kind: LegalTextKind; version: string; title: string; summary: unknown; bodyMd: string; bodySha256Hex: string;
  audioEsRef: string | null; audioAyRef: string | null; effectiveFrom: Date; changeSummary: string; approvedRef: string | null;
}
export interface LegalTextService {
  current(kind: LegalTextKind): LegalTextVersion;
  get(kind: LegalTextKind, version: string): LegalTextVersion | null;
  history(kind: LegalTextKind): readonly LegalTextVersion[];
}
export interface GranteeRef {
  lenderId: LenderId; code: string; displayName: string;
  defaultRequest: { required: readonly OutboundScope[]; optional: readonly OutboundScope[] }; webhookEnabled: boolean;
}
export interface ShockPeriod { code: string; nameEs: string; kind: ShockKind; startDate: IsoDate; endDate: IsoDate; params: Readonly<Record<string, number>>; approvedRef: string | null }
export interface BenchmarkRow { version: string; category: 'food' | 'transport' | 'utilities' | 'school_per_student' | 'rent' | 'health';
  hhMin: number; hhMax: number; p10Centavos: number; p50Centavos: number; p90Centavos: number }
export interface ReferenceDataService {
  grantee(lenderId: LenderId): GranteeRef;
  granteeByCode(code: string): GranteeRef;
  branch(branchId: Uuid): { id: Uuid; lenderId: LenderId; code: string; name: string };
  gremio(gremioId: Uuid): { id: Uuid; code: string; name: string; marketName: string };
  benchmarks(version?: string): readonly BenchmarkRow[];
  shockPeriods(): readonly ShockPeriod[];
  shockFor(month: YearMonth): ShockPeriod | null;
  isBusinessDay(d: IsoDate): boolean;
  addBusinessDays(from: Date, n: number): Date;
}

// ── borrower and org authentication primitives (§6; pages owned by onboarding / selfservice) ──────
export type OtpPurpose = 'signup' | 'login_new_device' | 'step_up' | 'phone_change' | 'recovery';
export interface PinService {
  /** Charge-first verification outside transactions (§5.5); success writes a single-use pin_proofs row. */
  verify(c: Context<AppEnv>, input: { pin: string; purpose: PinProofPurpose; borrowerId?: BorrowerId /* pre-session login */ }):
    Promise<{ ok: true; pinProofId: Uuid } | { ok: false; reason: 'wrong_pin' | 'locked' | 'requires_recovery'; attemptsLeft?: number; lockedUntil?: Date }>;
}
export interface DeviceView { id: Uuid; label: string | null; status: 'cooling_off' | 'trusted' | 'revoked'; boundAt: Date; consentCapableAt: Date; current: boolean; hasPasskey: boolean }
export interface BorrowerAuthService {
  pin: PinService;
  otp: {
    send(c: Context<AppEnv>, input: { purpose: OtpPurpose; phoneE164?: string; borrowerId?: BorrowerId; flowId?: Uuid; stepUpId?: Uuid }):
      Promise<{ challengeId: Uuid; channel: 'whatsapp' | 'sms' } | { refused: 'rate_limited' | 'breaker_open' }>;
    verify(c: Context<AppEnv>, challengeId: Uuid, code: string): Promise<{ ok: true } | { ok: false; reason: 'wrong' | 'expired' | 'too_many' }>;
  };
  flows: {
    start(c: Context<AppEnv>, kind: 'signup' | 'login_new_device' | 'recovery' | 'phone_change',
      input: { phoneE164: string; acquisition?: { channel: AcquisitionChannel; ref: string | null } }): Promise<{ flowId: Uuid }>;
    completeSignup(c: Context<AppEnv>, flowId: Uuid, pin: string): Promise<{ borrowerId: BorrowerId }>;   // borrower, DEK, PIN, first device, session
    completeNewDeviceLogin(c: Context<AppEnv>, flowId: Uuid, pin: string): Promise<{ borrowerId: BorrowerId }>;   // cooling_off 24 h + NEW_DEVICE_ALERT
  };
  loginKnownDevice(c: Context<AppEnv>, input: { borrowerId: BorrowerId; pin: string } | { passkeyResponse: unknown }):
    Promise<{ ok: true } | { ok: false; reason: 'wrong_pin' | 'locked' | 'requires_recovery' | 'passkey_invalid' }>;
  recovery: { complete(c: Context<AppEnv>, recoveryCaseId: Uuid, newPin: string): Promise<void> };   // revokes old devices/sessions/passkeys; hold 24 h
  phone: { begin(c: Context<AppEnv>, newPhoneE164: string): Promise<{ phoneChangeId: Uuid }>; confirm(c: Context<AppEnv>, phoneChangeId: Uuid, otpCode: string): Promise<void> };
  changePin(c: Context<AppEnv>, newPin: string): Promise<void>;                       // after step-up pin.change
  devices: { list(tx: Tx): Promise<readonly DeviceView[]>; revoke(tx: Tx, deviceId: Uuid, reason: string): Promise<void>; forgetThisPhone(c: Context<AppEnv>): Promise<void> };
  passkeys: {
    registrationOptions(c: Context<AppEnv>): Promise<unknown>; register(c: Context<AppEnv>, response: unknown): Promise<void>;   // after step-up passkey.register
    /** Options for "Entrar con huella" on this device (passkeys of the device rows bound to this browser's cookie). */
    loginOptions(c: Context<AppEnv>): Promise<unknown>;
  };
  sessions: { revokeAll(tx: Tx, borrowerId: BorrowerId, reason: string, exceptSessionId?: Uuid): Promise<number> };
}
export interface OrgAuthService {
  invite(by: OrgUserCtx, input: { orgId: OrgId; email: string; roles: readonly OrgRole[]; branchId?: Uuid }): Promise<{ inviteId: Uuid } | { changeRequestId: Uuid }>;
  requestOffboarding(userId: OrgUserId, by: OrgUserCtx): Promise<void>;              // sets offboard_requested_at
  offboard(userId: OrgUserId, reason: string, by: OrgUserCtx): Promise<void>;        // control tx, then BO-B tx (§15.7)
  revokeSessions(userId: OrgUserId, by: OrgUserCtx): Promise<number>;
}

// ── lender access (§7.10 E3/E6) ──────────────────────────────────────────────────────────────────
export interface ApplicationAccessCtx {
  tx: Tx;                                                      // app_lender, consent_id claim set
  applicationId: ApplicationId; consentId: ConsentId; borrowerId: BorrowerId; applicantId: ApplicantId; lenderId: LenderId;
  scopes: readonly OutboundScope[]; purpose: PurposeCode; applicationRef: string; consentExpiresAt: Date;
  recordAccess(action: AuditAction, scopes: readonly OutboundScope[]): Promise<Uuid>;
  readSections(scopes: readonly OutboundScope[], query?: LenderReadCtx['query']): Promise<readonly ScopedSection[]>;
}
export interface LenderAccessService {
  /** E3: loan_officer (branch scope) or risk_manager of the consent's lender, consent effective — otherwise 404. */
  withApplicationConsent<T>(c: Context<AppEnv>, applicationId: ApplicationId, fn: (a: ApplicationAccessCtx) => Promise<T>): Promise<T>;
}

// ── the aggregate handed to every module ──────────────────────────────────────────────────────────
export interface PlatformServices {
  config: { launchMode: 'dev' | 'staging' | 'pilot'; webOrigin: string; partnerOrigin: string; consoleOrigin: string; apiBaseUrl: string };
  planes: PlaneRegistry; control: ControlPlaneHandle;
  clock: Clock; ids: IdService; log: Logger; crypto: FieldCrypto;
  audit: AuditService; accessLog: AccessLogService;
  notify: NotifyService; events: EventBus; jobs: JobsService; uploads: UploadService;
  reviews: ReviewService; fraud: FraudFlagService; alerts: AlertService;
  settings: SettingsService; gates: GatesService; legal: LegalTextService; reference: ReferenceDataService;
  borrowerAuth: BorrowerAuthService; orgAuth: OrgAuthService; lenderAccess: LenderAccessService;
  dataRights: { contributors(): readonly { module: ModuleKey; contributor: DataRightsContributor }[] };
  /** The only way a request handler opens app_system; `label` ∈ SYSTEM_TX_ALLOWLIST[module] (§20.0, §24.2), also the `job` claim. */
  system<T>(label: string, fn: (tx: Tx) => Promise<T>, plane?: PlaneId): Promise<T>;
}
