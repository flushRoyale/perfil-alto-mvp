// src/contracts/vocab.ts
export type ModuleKey = 'onboarding' | 'documents' | 'profile' | 'consent' | 'outputs' | 'lender' | 'console' | 'selfservice';
export const MODULE_KEYS: readonly ModuleKey[] = ['onboarding', 'documents', 'profile', 'consent', 'outputs', 'lender', 'console', 'selfservice'];   // registry + seed order

// ── tiers and scopes (§2.3, §7.6) ─────────────────────────────────────────────────────────────────
export type Tier = 'verified' | 'self_reported' | 'third_party';
export type ScopeTier = Tier | 'derived' | 'signed';
export type Evidence = 'document_attached';
export type ScopeType = 'identity' | 'income' | 'obligations' | 'essentials' | 'business' | 'ceiling' | 'certificate';
export type OutboundScope = 'identity:verified' | 'income:verified' | 'income:self_reported' | 'obligations:self_reported'
  | 'obligations:verified' | 'essentials:self_reported' | 'business:self_reported' | 'ceiling:derived' | 'certificate:signed';
export type InboundScope = 'repayments:report' | 'referral:create' | 'bancoa_pull:read';
export type ScopeToken = OutboundScope | InboundScope;
export type IconName = 'id-card' | 'qr' | 'paperclip' | 'people' | 'bank' | 'house' | 'store' | 'calculator' | 'file-check'
  | 'chart' | 'sprout' | 'shield' | 'lock' | 'phone' | 'trash' | 'download' | 'alert' | 'check' | 'clock' | 'speaker';
export interface ScopeDef { labelEs: string; tierLabelEs: string; icon: IconName;
  bancoaDefault: 'required' | 'required_if_available' | 'optional_on' | 'optional_off' | 'separate_screen' }
export const SCOPES: { readonly [S in ScopeToken]: ScopeDef } = {
  'identity:verified':         { labelEs: 'Tus datos de identidad (nombre y número de carnet)', tierLabelEs: 'Verificado', icon: 'id-card', bancoaDefault: 'required' },
  'income:verified':           { labelEs: 'Tus ingresos por QR de los últimos 6 meses', tierLabelEs: 'Verificado', icon: 'qr', bancoaDefault: 'required_if_available' },
  'income:self_reported':      { labelEs: 'Tus ingresos de los extractos que subiste', tierLabelEs: 'Declarado, con documento', icon: 'paperclip', bancoaDefault: 'optional_on' },
  'obligations:self_reported': { labelEs: 'Las deudas que declaraste', tierLabelEs: 'Declarado por ti', icon: 'people', bancoaDefault: 'required' },
  'obligations:verified':      { labelEs: 'Tus créditos en Banco A (datos del banco)', tierLabelEs: 'Verificado', icon: 'bank', bancoaDefault: 'optional_on' },
  'essentials:self_reported':  { labelEs: 'Tus gastos de la casa', tierLabelEs: 'Declarado por ti', icon: 'house', bancoaDefault: 'required' },
  'business:self_reported':    { labelEs: 'Tu tipo de negocio y tu mercado o gremio', tierLabelEs: 'Declarado por ti', icon: 'store', bancoaDefault: 'optional_on' },
  'ceiling:derived':           { labelEs: 'Tu cuota máxima segura (la calcula Perfil Alto)', tierLabelEs: 'Calculado', icon: 'calculator', bancoaDefault: 'required' },
  'certificate:signed':        { labelEs: 'Tu constancia de ingresos firmada', tierLabelEs: 'Firmado', icon: 'file-check', bancoaDefault: 'optional_off' },
  'repayments:report':         { labelEs: 'Autorizo a Banco A a contarnos cómo pago mi crédito, si me lo dan', tierLabelEs: '', icon: 'chart', bancoaDefault: 'optional_off' },
  'referral:create':           { labelEs: 'Si no me aprueban, Banco A puede enviarme al plan «Mejorar mi perfil»', tierLabelEs: '', icon: 'sprout', bancoaDefault: 'optional_off' },
  'bancoa_pull:read':        { labelEs: 'Tus cobros por QR y los datos de tu cuenta en Banco A', tierLabelEs: 'Verificado', icon: 'bank', bancoaDefault: 'separate_screen' },
};
export const TIER_LABELS_ES = { verified: 'Verificado', self_reported: 'Declarado por ti', self_reported_doc: 'Declarado, con documento',
  third_party: 'Referencia externa', derived: 'Calculado por Perfil Alto', signed: 'Firmado digitalmente' } as const;

// ── consent (§7) ──────────────────────────────────────────────────────────────────────────────────
export type PurposeCode = 'loan_evaluation' | 'repayment_reporting' | 'rebuild_referral' | 'bancoa_data_pull';
export type ConsentDirection = 'outbound' | 'inbound';
export type ConsentEventType = 'granted' | 'revoked' | 'expired' | 'completed';
export type ConsentStatus = 'active' | 'revoked' | 'expired' | 'completed';
export type ConsentEndReason = 'borrower_request' | 'abuse_report' | 'account_deletion' | 'device_compromise' | 'expiry'
  | 'final_decision' | 'loan_closed' | 'no_loan' | 'referral_created';
export type ConsentTextKind = 'consent_loan_evaluation' | 'consent_repayment_reporting' | 'consent_rebuild_referral' | 'auth_bancoa_pull';
export type LegalTextKind = ConsentTextKind | 'terms' | 'privacy' | 'data_rights';
export type StepUpAction = 'consent.grant' | 'pull.authorize' | 'phone.change' | 'certificate.download' | 'data.export'
  | 'account.delete' | 'pin.change' | 'passkey.register';
export type PinProofPurpose = 'consent.revoke' | 'step_up' | 'pin.change' | 'deletion.cancel';
export type CoercionSignal = 'CS1' | 'CS2' | 'CS3' | 'CS4' | 'CS5' | 'CS6';

// ── borrower, identity, documents, profile ────────────────────────────────────────────────────────
export type BorrowerStatus = 'onboarding' | 'active' | 'under_review' | 'restricted' | 'locked' | 'deletion_pending' | 'deleted';
export type OnboardingStep = 'pin' | 'ci_front' | 'ci_back' | 'selfie' | 'liveness' | 'kyc_wait' | 'kyc_result' | 'basic_info' | 'done';
export type KycStatus = 'not_started' | 'pending' | 'verified' | 'review' | 'retry' | 'rejected';
export type KycOutcome = 'verified' | 'review' | 'retry';
export type KycFinalDecision = 'verified' | 'rejected' | 'retry';
export type LivenessMode = 'passive' | 'active';
export type KycRiskReason = 'VENDOR_HIGH_RISK' | 'DEVICE_REUSED' | 'IP_VELOCITY' | 'PRIOR_LIVENESS_FAIL' | 'RECOVERY_LIVENESS' | 'RECENT_PHONE_CHANGE';
export type IdentityReviewReason = 'LOW_FACE_SCORE' | 'LOW_DOC_SCORE' | 'DOC_SUSPICIOUS' | 'LIVENESS_FAILED_TWICE' | 'VENDOR_TIMEOUT'
  | 'UNDERAGE' | 'CI_EXPIRED' | 'DUPLICATE_CI' | 'DUPLICATE_FACE' | 'DUPLICATE_PHONE' | 'DUPLICATE_DEVICE' | 'DISAGREEMENT';
export type IdentityRejectReason = 'REJ_DOC_FAKE' | 'REJ_FACE_MISMATCH' | 'REJ_SPOOF' | 'REJ_UNDERAGE' | 'REJ_DUPLICATE';
export type AcquisitionChannel = 'officer' | 'gremio_day' | 'whatsapp_link' | 'poster_qr' | 'direct';
export type BusinessType = 'abarrotes' | 'comida_preparada' | 'ropa_textiles' | 'verduras_frutas' | 'carne_pollo' | 'servicios' | 'artesania' | 'otro';
export type UploadPurpose = 'kyc_ci_front' | 'kyc_ci_back' | 'kyc_selfie' | 'kyc_liveness_frame' | 'document';
export type DocumentKind = 'bank_statement' | 'wallet_statement' | 'obligation_evidence' | 'other';
export type ScanVerdict = 'clean' | 'infected' | 'suspicious' | 'error';
export type ForensicCheckCode = 'F01' | 'F02' | 'F03' | 'F04' | 'F05' | 'F06' | 'F07' | 'F08' | 'F09' | 'F10' | 'F11' | 'F12' | 'F13' | 'F14';
export type ForensicResult = 'pass' | 'warn' | 'fail' | 'n/a';
export type DataItemType = 'income.qr_month' | 'income.other_month' | 'savings.balance' | 'business.costs_month';
export type DataSource = 'bancoa_pull' | 'statement_upload' | 'self_report' | 'benchmark' | 'computed';
export type DataItemFlag = 'conflict_verified' | 'round_trip_suspect' | 'benchmark_low' | 'borrower_flagged' | 'downgraded';
export type ObligationKind = 'pasanaku' | 'supplier_credit' | 'family_loan' | 'informal_lender' | 'bank_loan' | 'other';
export type Frequency = 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'irregular';
export const FREQUENCY_MULTIPLIER: { readonly [F in Exclude<Frequency, 'irregular'>]: readonly [number, number] } =
  { daily: [26, 1], weekly: [52, 12], biweekly: [26, 12], monthly: [1, 1] };          // numerator, denominator (§10.4)
export type HousingMode = 'rent' | 'anticretico' | 'own' | 'family';
export type ShockKind = 'blockade' | 'inflation' | 'other';
export type DataQualityFlag = 'none' | 'false_information_confirmed';

// ── outputs (§13, §14) ────────────────────────────────────────────────────────────────────────────
export type CertificateStatus = 'active' | 'expired' | 'revoked' | 'superseded' | 'shredded';
export type VerifyResult = 'authentic' | 'expired' | 'revoked' | 'superseded' | 'not_verified' | 'locked';
export type CeilingComputedFor = 'borrower_view' | 'lender_request' | 'certificate' | 'rebuild' | 'recompute';
export type RebuildTaskCode = 'keep_qr_collection' | 'monthly_checkin' | 'update_obligations' | 'reduce_informal_debt'
  | 'connect_bancoa' | 'upload_statements' | 'build_savings' | 'check_essentials';
export interface CeilingReasonDef { kind: 'context' | 'terminal' | 'limiting' | 'positive' | 'info'; textEs: string; rebuild: readonly RebuildTaskCode[] }
export const CEILING_REASONS = {
  ESCENARIO_DE_CRISIS:     { kind: 'context',  textEs: 'Calculamos como si viniera una crisis dos veces peor que los bloqueos de 2026.', rebuild: [] },
  MESES_BLOQUEO_EXCLUIDOS: { kind: 'context',  textEs: 'No usamos {meses} para tu ingreso normal. No te perjudican.', rebuild: [] },
  DATOS_INSUFICIENTES:     { kind: 'terminal', textEs: 'Necesitamos al menos 3 meses de ingresos verificados o con documento.', rebuild: ['connect_bancoa', 'upload_statements', 'keep_qr_collection'] },
  SIN_MARGEN:              { kind: 'terminal', textEs: 'Hoy tus gastos y deudas son iguales o mayores que lo que te queda de tus ventas.', rebuild: ['check_essentials', 'update_obligations'] },
  DEUDAS_INFORMALES_ALTAS: { kind: 'limiting', textEs: 'Tus deudas informales (prestamista, familia, proveedor, pasanaku) son altas para tu ingreso.', rebuild: ['reduce_informal_debt', 'update_obligations'] },
  DEUDAS_ALTAS:            { kind: 'limiting', textEs: 'Tus pagos de deudas ocupan mucho de tu ingreso.', rebuild: ['update_obligations'] },
  INGRESOS_SIN_VERIFICAR:  { kind: 'limiting', textEs: 'Parte de tus ingresos no está confirmada en la fuente, por eso cuenta un poco menos.', rebuild: ['connect_bancoa'] },
  INGRESOS_VARIABLES:      { kind: 'limiting', textEs: 'Tus ingresos cambian bastante de mes a mes.', rebuild: ['keep_qr_collection', 'build_savings'] },
  CRISIS_PROPIA_FUERTE:    { kind: 'limiting', textEs: 'En los bloqueos tus ventas bajaron más que el promedio. Por eso calculamos una crisis más fuerte, para cuidarte.', rebuild: ['build_savings'] },
  COSTOS_NEGOCIO_TIPICOS:  { kind: 'limiting', textEs: 'Usamos el costo típico de tu tipo de negocio, porque es mayor que el que declaraste.', rebuild: ['check_essentials'] },
  GASTOS_BAJO_REFERENCIA:  { kind: 'limiting', textEs: 'Algunos gastos de tu casa parecen bajos; usamos la referencia.', rebuild: ['check_essentials'] },
  GASTOS_ALTOS:            { kind: 'limiting', textEs: 'Los gastos de tu casa ocupan casi todo lo que te queda de tus ventas.', rebuild: ['check_essentials'] },
  AHORROS_AYUDAN:          { kind: 'positive', textEs: 'Tus ahorros para emergencias ayudan.', rebuild: [] },
  NIVEL_REBAJADO:          { kind: 'info',     textEs: 'Por datos que no coincidían, tus documentos cuentan como «Declarado por ti» hasta el {fecha}.', rebuild: ['monthly_checkin', 'connect_bancoa'] },
  DATOS_EN_REVISION:       { kind: 'info',     textEs: 'Algunos datos están en revisión. El cálculo puede cambiar.', rebuild: ['monthly_checkin'] },
  POCOS_MESES:             { kind: 'info',     textEs: 'Tenemos pocos meses de ingresos. Con 6 meses el cálculo es más justo.', rebuild: ['keep_qr_collection', 'upload_statements'] },
  COSTOS_NO_DECLARADOS:    { kind: 'info',     textEs: 'No nos dijiste los costos de tu negocio; usamos un costo típico.', rebuild: ['check_essentials'] },
} as const satisfies Record<string, CeilingReasonDef>;
export type CeilingReasonCode = keyof typeof CEILING_REASONS;

// ── lender (§9.5, §8.14) ──────────────────────────────────────────────────────────────────────────
export type Decision = 'approved' | 'rejected' | 'needs_info';
export interface DecisionReasonDef { decision: Decision; labelEs: string; rebuild: readonly RebuildTaskCode[] }
export const DECISION_REASONS = {
  APR_STANDARD:          { decision: 'approved',   labelEs: 'Aprobado según lo pedido', rebuild: [] },
  APR_REDUCED_AMOUNT:    { decision: 'approved',   labelEs: 'Aprobado por un monto menor', rebuild: [] },
  APR_WITH_GUARANTOR:    { decision: 'approved',   labelEs: 'Aprobado con garante', rebuild: [] },
  REJ_CAPACITY:          { decision: 'rejected',   labelEs: 'Capacidad de pago insuficiente', rebuild: ['keep_qr_collection', 'update_obligations', 'build_savings'] },
  REJ_OVER_INDEBTED:     { decision: 'rejected',   labelEs: 'Muchas deudas actuales', rebuild: ['reduce_informal_debt', 'update_obligations'] },
  REJ_INCOME_UNVERIFIED: { decision: 'rejected',   labelEs: 'Ingresos sin verificar', rebuild: ['connect_bancoa', 'upload_statements'] },
  REJ_IDENTITY:          { decision: 'rejected',   labelEs: 'Problema de identidad', rebuild: [] },
  REJ_EXTERNAL_HISTORY:  { decision: 'rejected',   labelEs: 'Historial en otras fuentes de la entidad', rebuild: ['keep_qr_collection', 'monthly_checkin'] },
  REJ_POLICY:            { decision: 'rejected',   labelEs: 'Fuera de la política de la entidad', rebuild: ['monthly_checkin'] },
  REJ_OTHER:             { decision: 'rejected',   labelEs: 'Otro motivo', rebuild: ['monthly_checkin'] },
  NI_MORE_INCOME_MONTHS: { decision: 'needs_info', labelEs: 'Necesitamos más meses de ingresos', rebuild: [] },
  NI_DOCUMENTS:          { decision: 'needs_info', labelEs: 'Necesitamos documentos', rebuild: [] },
  NI_GUARANTOR:          { decision: 'needs_info', labelEs: 'Necesitamos un garante', rebuild: [] },
  NI_VISIT:              { decision: 'needs_info', labelEs: 'Necesitamos visitar el negocio', rebuild: [] },
  NI_OTHER:              { decision: 'needs_info', labelEs: 'Otro', rebuild: [] },
} as const satisfies Record<string, DecisionReasonDef>;
export type DecisionReasonCode = keyof typeof DECISION_REASONS;
export type RepaymentStatus = 'on_time' | 'late' | 'missed' | 'reprogrammed_ds5630' | 'paid_off';
export type ApplicationOrigin = 'borrower_initiated' | 'assisted' | 'remote';
export type ApplicationStatus = 'open' | 'approved' | 'rejected' | 'needs_info' | 'withdrawn';

// ── org roles, permissions, separation of duties (§6.6, §15.1) ────────────────────────────────────
export type OrgKind = 'platform' | 'lender' | 'gremio';
export type LenderRole = 'loan_officer' | 'risk_manager' | 'lender_admin';
export type PlatformRole = 'verification_reviewer' | 'support_agent' | 'field_agent' | 'engineer' | 'security_officer' | 'compliance_officer' | 'platform_admin';
export type OrgRole = LenderRole | 'gremio_promoter' | PlatformRole;
export const ROLES_BY_KIND: { readonly [K in OrgKind]: readonly OrgRole[] } = {
  platform: ['verification_reviewer', 'support_agent', 'field_agent', 'engineer', 'security_officer', 'compliance_officer', 'platform_admin'],
  lender: ['loan_officer', 'risk_manager', 'lender_admin'],
  gremio: ['gremio_promoter'],
};
export type Permission =
  | 'review.take' | 'review.decide' | 'support.case.open' | 'support.unmask' | 'complaints.manage' | 'recovery.attest'
  | 'emergency.request' | 'emergency.approve' | 'emergency.post_review'
  | 'audit.read' | 'alerts.read' | 'alerts.manage' | 'incidents.manage' | 'findings.manage'
  | 'access_review.run' | 'access_review.cosign' | 'users.manage' | 'users.offboard' | 'lenders.manage' | 'signup_days.manage'
  | 'ops_mode.request' | 'settings.request' | 'settings.approve' | 'legal_requests.manage' | 'vendors.manage'
  | 'gates.evidence.add' | 'gates.approve' | 'consent_archive.export' | 'consent_archive.approve' | 'metrics.view' | 'system.view'
  | 'portal.applicants.view' | 'portal.requests.create' | 'portal.decisions.record' | 'portal.referrals.create'
  | 'portal.dashboard.view' | 'portal.repayments.upload' | 'portal.export' | 'portal.users.manage' | 'portal.settings.request'
  | 'portal.access_review' | 'promoter.tickets';
export const ROLE_PERMISSIONS: { readonly [R in OrgRole]: readonly Permission[] } = {
  loan_officer: ['portal.applicants.view', 'portal.requests.create', 'portal.decisions.record', 'portal.referrals.create', 'recovery.attest'],
  risk_manager: ['portal.applicants.view', 'portal.dashboard.view', 'portal.repayments.upload', 'portal.export'],
  lender_admin: ['portal.users.manage', 'portal.settings.request', 'portal.access_review', 'settings.request'],
  gremio_promoter: ['promoter.tickets'],
  verification_reviewer: ['review.take', 'review.decide'],
  support_agent: ['support.case.open', 'support.unmask', 'complaints.manage'],
  field_agent: ['recovery.attest', 'signup_days.manage'],
  engineer: ['emergency.request', 'system.view'],
  security_officer: ['emergency.request', 'emergency.approve', 'emergency.post_review', 'audit.read', 'alerts.read', 'alerts.manage',
    'incidents.manage', 'findings.manage', 'access_review.run', 'users.offboard', 'settings.request', 'settings.approve',
    'gates.evidence.add', 'gates.approve', 'consent_archive.approve', 'metrics.view', 'system.view'],
  compliance_officer: ['complaints.manage', 'alerts.read', 'access_review.cosign', 'settings.request', 'settings.approve',
    'legal_requests.manage', 'vendors.manage', 'gates.evidence.add', 'gates.approve', 'consent_archive.export', 'metrics.view'],
  platform_admin: ['users.manage', 'users.offboard', 'lenders.manage', 'signup_days.manage', 'ops_mode.request', 'settings.request',
    'settings.approve', 'metrics.view', 'system.view'],
};
/** Enforced by sod_check() (control DB) and by a unit test over this table (§15.1). */
export const SOD_CONFLICTS: readonly (readonly [OrgRole, OrgRole])[] = [
  ['engineer', 'verification_reviewer'], ['engineer', 'support_agent'], ['engineer', 'field_agent'], ['engineer', 'compliance_officer'],
  ['engineer', 'platform_admin'], ['engineer', 'security_officer'],
  ['security_officer', 'verification_reviewer'], ['security_officer', 'support_agent'], ['security_officer', 'field_agent'], ['security_officer', 'platform_admin'],
  ['platform_admin', 'verification_reviewer'], ['platform_admin', 'support_agent'],
  ['lender_admin', 'loan_officer'], ['lender_admin', 'risk_manager'],
];
export type SettingsChangeKind = 'lender.exports_enabled' | 'lender.officer_scope' | 'api_client.cert_register' | 'api_client.cidrs'
  | 'api_client.webhook' | 'api_client.key_register' | 'org_user.role_grant' | 'ceiling.params_activate' | 'ops.mode'
  | 'shock_period.add' | 'alert.threshold' | 'benchmark.activate' | 'consent.archive_export';

// ── reviews, fraud, alerts, gates (§15, §16, §21.5) ───────────────────────────────────────────────
export type ReviewQueue = 'identity' | 'document' | 'fraud' | 'duplicate' | 'correction' | 'recovery';
export type FraudFlagCode = 'round_trip_qr' | 'self_report_conflict' | 'device_velocity' | 'consent_device_velocity' | 'signup_velocity'
  | 'duplicate_identity' | 'duplicate_document' | 'coercion_report' | 'doc_forgery_suspect' | 'rushed_consent' | 'officer_pattern';
export type FraudEffect = 'none' | 'consent_block' | 'tier_downgrade' | 'income_exclusion';
export type AlertCode = 'A01' | 'A02' | 'A03' | 'A04' | 'A05' | 'A05-b' | 'A06' | 'A07' | 'A08' | 'A09' | 'A10' | 'A11' | 'A12' | 'A13'
  | 'A14' | 'A15' | 'A16' | 'A17' | 'A18' | 'A19' | 'A20' | 'A21' | 'A22' | 'A23' | 'A24' | 'A25' | 'A26' | 'A27' | 'A28' | 'A29' | 'A30';
export type AlertSeverity = 'info' | 'low' | 'medium' | 'high' | 'critical';
export type GateId = 'G01' | 'G02' | 'G03' | 'G04' | 'G05' | 'G06' | 'G07' | 'G08' | 'G09' | 'G10' | 'G11'
  | 'NN01' | 'NN02' | 'NN03' | 'NN04' | 'NN05' | 'NN06' | 'NN07' | 'NN08' | 'NN09' | 'NN10' | 'NN11' | 'NN12';
/** The only app_system transactions a request handler may open: platform.system(label, fn) (§20.0, §24.2). */
export const SYSTEM_TX_ALLOWLIST: { readonly [K in ModuleKey]: readonly string[] } = {
  onboarding: ['onboarding.identity_check_create', 'onboarding.vendor_result_record', 'onboarding.identity_auto_verify',
    'onboarding.duplicate_case_open', 'onboarding.promoter_ticket_issue', 'onboarding.promoter_ticket_status', 'onboarding.pause_all'],
  documents: [],
  profile: ['profile.correction_open'],
  consent: [],
  outputs: ['outputs.certificate_store', 'outputs.ceiling_ensure_current'],
  lender: ['lender.memo_access_log'],                          // DESIGN §27.4: the memo's consent record + access log page
  console: ['console.emergency_mirror', 'console.signup_days', 'console.reference_sync'],
  selfservice: ['selfservice.whatsapp_inbound', 'selfservice.deletion_revoke_all', 'selfservice.rebuild_self_enroll'],
};

// ── notifications (§17) ───────────────────────────────────────────────────────────────────────────
export type SafeParamKind = 'short_link' | 'lender_name' | 'date' | 'time' | 'tracking_no' | 'otp';
export type NotificationTemplateId = 'OTP_CODE' | 'NEW_DEVICE_ALERT' | 'ACCOUNT_LOCKED' | 'PHONE_CHANGED_OLD' | 'RECOVERY_DONE'
  | 'KYC_RESULT' | 'DOC_READY' | 'PULL_DONE' | 'CONSENT_REQUEST' | 'CONSENT_GRANTED' | 'CONSENT_REVOKED' | 'CONSENT_EXPIRED'
  | 'CONSENT_COMPLETED' | 'DATA_ACCESSED' | 'CERTIFICATE_VERIFIED' | 'REFERRAL_OFFER' | 'REBUILD_CHECKIN' | 'COMPLAINT_RECEIVED'
  | 'COMPLAINT_UPDATE' | 'COMPLAINT_CONFIRM' | 'DELETION_SCHEDULED' | 'DELETION_DONE' | 'LEGAL_REQUEST_NOTICE' | 'INCIDENT_NOTICE';
export type OrgNotificationTemplateId = 'ORG_INVITE' | 'APPROVAL_REQUESTED' | 'ALERT_EMAIL';

// ── audit (§18) and complaints (§15.8) ────────────────────────────────────────────────────────────
export type AuditCategory = 'auth' | 'consent' | 'data_access' | 'data_inflow' | 'admin' | 'config' | 'security' | 'document'
  | 'kyc' | 'lender' | 'support' | 'complaint' | 'notification' | 'system';
export type ActorType = 'borrower' | 'lender_user' | 'api_client' | 'staff' | 'promoter' | 'public' | 'system';
export type ComplaintChannel = 'web_public' | 'web_app' | 'whatsapp' | 'in_person' | 'phone';
export type ComplaintCategory = 'consent_abuse' | 'data_error' | 'access_problem' | 'fraud_scam' | 'lender_conduct' | 'privacy' | 'service' | 'other';
export type ComplaintStatus = 'pending_confirmation' | 'received' | 'in_progress' | 'responded' | 'closed' | 'escalated';

// ── static-check patterns (§1.4, §4.1) ────────────────────────────────────────────────────────────
/** Both are tested against single WORDS: the static checks remove accents (NFD), split camelCase, then split on [^A-Za-z]+.
 *  So `template_id` (lat), `years_operating` (rating), `downgraded` (grade) and `traceability` (race) are not hits. */
export const FORBIDDEN_ATTRIBUTE_WORD = /^(etni|ethnic|idioma|language|lengua|relig|politic|protest|raza|gender|sexo|ubicaci|geoloc)|^(race|races|gps|lat|lng|latitude|longitude)$/i;
export const FORBIDDEN_OUTWARD_WORD = /^(scores?|scoring|ratings?|grades?|probabilit(y|ies)|ranks?|ranking|percentiles?)$/i;
