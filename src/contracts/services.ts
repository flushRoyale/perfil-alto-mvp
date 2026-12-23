// src/contracts/services.ts
import type { Tx } from './platform.ts';
import type { BorrowerCtx, OrgUserCtx } from './http.ts';
import type { ModuleContext } from './module.ts';
import type {
  ModuleKey, KycStatus, Tier, Evidence, DataSource, DataItemFlag, DocumentKind, ConsentDirection, ConsentStatus, PurposeCode,
  ScopeToken, OutboundScope, CertificateStatus, CeilingComputedFor, CeilingReasonCode, DecisionReasonCode, ApplicationStatus,
  BusinessType, ObligationKind, HousingMode,
} from './vocab.ts';
import type {
  Uuid, BorrowerId, ConsentId, DocumentId, IdentityCheckId, CertificateId, CertificatePublicId, ApplicationId, LenderId,
  UploadId, IsoDate, YearMonth,
} from './primitives.ts';

// ── onboarding ────────────────────────────────────────────────────────────────────────────────────
export interface IdentityStatusView { kycStatus: KycStatus; verifiedAt: Date | null; isAdult: boolean | null; openReview: boolean }
export interface VerifiedIdentity {
  fullName: string; ci: { number: string; complement: string | null; expedition: string }; dob: IsoDate | null;
  nit: string | null;                                          // always null for app_lender (column not granted, §4.6)
  verifiedAt: Date; identityCheckId: IdentityCheckId; tier: 'verified'; source: 'kyc_vendor';
}
export interface HolderSummary { fullName: string; initials: string /* 'J. M. Q.' */; ciMasked: string /* '****012 LP' */; ciLast3: string; verifiedAt: IsoDate }
export interface IdentityService {
  getStatus(tx: Tx, borrowerId: BorrowerId): Promise<IdentityStatusView>;
  /** Decrypts: app_borrower (own), app_lender (lend('identity')), app_staff (stf), app_system. */
  getVerifiedIdentity(tx: Tx, borrowerId: BorrowerId): Promise<VerifiedIdentity | null>;
  getHolderSummary(tx: Tx, borrowerId: BorrowerId): Promise<HolderSummary | null>;          // certificate snapshot (§13.2)
}

// ── documents ─────────────────────────────────────────────────────────────────────────────────────
export interface DocumentStatusView {
  documentId: DocumentId; kind: DocumentKind; uploadedAt: Date;
  status: 'processing' | 'usable' | 'unusable' | 'superseded' | 'shredded';
  scanStatus: 'pending' | 'clean' | 'infected' | 'suspicious' | 'error';
  forensicsStatus: 'pending' | 'pass' | 'warn' | 'fail' | 'warn_accepted' | 'rejected';
  parseStatus: 'pending' | 'parsed' | 'not_applicable' | 'unsupported' | 'failed' | 'timeout';
  periodStart: IsoDate | null; periodEnd: IsoDate | null;
  integrityCode: string;                                       // first 16 hex chars of sha256, grouped (§11.10)
  copyKey: 'processing' | 'usable' | 'in_review' | 'unsupported' | 'unusable_security' | 'rejected';
}
export interface ParsedStatement {
  parserId: string; parserVersion: string; period: { start: IsoDate; end: IsoDate };
  accountRefLast4: string | null; holderName: string | null;
  openingBalanceCentavos: number | null; closingBalanceCentavos: number | null;
  printedTotals: { qrCreditsCentavos: number | null; qrCreditCount: number | null; creditsCentavos: number | null; debitsCentavos: number | null };
  transactions: readonly { date: IsoDate; direction: 'in' | 'out'; channel: 'qr' | 'transfer' | 'cash' | 'card' | 'other'; amountCentavos: number; counterpartyHmacHex: string | null }[];
  months: readonly { month: YearMonth; qrInCentavos: number; qrInCount: number; otherInCentavos: number }[];
}
export interface DocumentService {
  /** Own transactions: read the assembled upload → seal → WORM put → insert `documents` (app_borrower) → kick documents.process. */
  consumeUpload(borrower: BorrowerCtx, input: { uploadId: UploadId; kind: DocumentKind; declaredIssuer?: string }):
    Promise<{ documentId: DocumentId; duplicateOfOwn: boolean }>;
  getStatus(tx: Tx, documentId: DocumentId): Promise<DocumentStatusView | null>;
  listForBorrower(tx: Tx, borrowerId: BorrowerId): Promise<readonly DocumentStatusView[]>;
  readParse(tx: Tx /* app_system */, documentId: DocumentId): Promise<ParsedStatement | null>;
  evidenceInfo(tx: Tx, documentId: DocumentId): Promise<{ sha256Hex: string; eligible: boolean }>;   // §11.1 eligibility
}

// ── profile ───────────────────────────────────────────────────────────────────────────────────────
export interface IncomeMonthView {
  month: YearMonth; centavos: number; tier: Tier; evidence: Evidence | null; source: DataSource; verifiedAt: Date | null;
  shockPeriodCode: string | null; flags: readonly DataItemFlag[]; sourceDocumentId: DocumentId | null;
}
export interface IncomeSummaryView {
  summaryId: Uuid; algoVersion: 'income-summary-v1';
  medianCentavos: number; meanCentavos: number;
  best: { month: YearMonth; centavos: number }; worst: { month: YearMonth; centavos: number };
  cv: string; variationEs: 'poco' | 'bastante' | 'mucho';
  monthsUsed: number; excludedShockMonths: readonly YearMonth[];
  tierMix: 'verified' | 'mixed' | 'self_reported_doc';
  months: readonly IncomeMonthView[]; inputsHashHex: string; computedAt: Date;
}
/** §14.7 inputs object without model_version/params_version (outputs adds them). */
export interface CeilingInputs {
  asOf: IsoDate;
  income: { summaryId: Uuid; months: readonly { month: YearMonth; shock: boolean;
    items: readonly { id: Uuid; centavos: number; tier: Tier; evidence: Evidence | null; downgraded: boolean }[] }[] };
  business: { type: BusinessType; costs: { id: Uuid; centavos: number; tier: Tier } | null };
  essentials: { id: Uuid; householdSize: number; housingMode: HousingMode; benchmarkVersion: string;
    amounts: { rent: number; food: number; school: number; transport: number; utilities: number; health: number } } | null;
  obligations: readonly { id: Uuid; kind: ObligationKind; formality: 'formal' | 'informal'; monthlyEquivCentavos: number; tier: Tier }[];
  savings: readonly { id: Uuid; centavos: number; tier: Tier }[];
  flags: { dataQualityFlag: 'none' | 'false_information_confirmed'; itemsInReview: number };
}
export interface ProfileService {
  getIncomeSummary(tx: Tx, borrowerId: BorrowerId): Promise<IncomeSummaryView | null>;   // own / lend('income') / stf / sys
  getCeilingInputs(tx: Tx /* app_system */, borrowerId: BorrowerId): Promise<CeilingInputs>;
  getCompleteness(tx: Tx /* app_borrower */, borrowerId: BorrowerId):
    Promise<{ percent: number; verified: number; selfReported: number; missing: readonly ('income' | 'obligations' | 'essentials' | 'business')[] }>;
  applyTierDowngrade(tx: Tx /* app_system */, borrowerId: BorrowerId, input: { flagId: Uuid; until: Date }): Promise<void>;   // §16.6
  liftTierDowngrade(tx: Tx /* app_system */, borrowerId: BorrowerId, input: { reason: 'expired' | 'appeal_upheld' }): Promise<void>;
}

// ── consent ───────────────────────────────────────────────────────────────────────────────────────
export interface EffectiveConsent {
  consentId: ConsentId; borrowerId: BorrowerId; lenderId: LenderId; direction: ConsentDirection; purpose: PurposeCode;
  applicationRef: string | null; scopes: readonly ScopeToken[]; grantedAt: Date; expiresAt: Date; parentConsentId: ConsentId | null;
}
export interface ConsentSummary {
  consentId: ConsentId; lenderDisplayName: string; purpose: PurposeCode; status: ConsentStatus;
  grantedAt: Date; expiresAt: Date; endedAt: Date | null; scopes: readonly ScopeToken[];
  children: readonly { consentId: ConsentId; purpose: PurposeCode; status: ConsentStatus }[];
}
export interface ConsentRequestCreate {
  mode: 'assisted' | 'remote'; applicationRef: string; branchId: Uuid | null;
  items: readonly { scope: OutboundScope; selected: boolean }[];   // required items are forced on (§7.6)
  target?: { phoneE164: string } | { shareCode: string } | { borrowerId: BorrowerId };   // targeted ⇒ only that borrower can claim
}
export interface ConsentService {
  getEffective(tx: Tx, consentId: ConsentId): Promise<EffectiveConsent | null>;    // active ∧ expires_at > now, read every time (no cache)
  listForBorrower(tx: Tx /* app_borrower */, borrowerId: BorrowerId): Promise<readonly ConsentSummary[]>;
  hasEffectiveChild(tx: Tx, parentConsentId: ConsentId, purpose: 'repayment_reporting' | 'rebuild_referral'): Promise<ConsentId | null>;
  createRequest(tx: Tx /* app_lender */, by: OrgUserCtx, input: ConsentRequestCreate):
    Promise<{ requestId: Uuid; code: string /* 6 digits, shown once */; qrUrl: string; expiresAt: Date }>;
  getRequestStatus(tx: Tx /* app_lender */, requestId: Uuid):
    Promise<{ status: 'pending' | 'claimed' | 'granted' | 'declined' | 'expired' | 'cancelled'; claimerHint: string | null; consentId: ConsentId | null }>;
  cancelRequest(tx: Tx /* app_lender */, requestId: Uuid): Promise<void>;
  revokeAllForDeletion(tx: Tx /* app_system */, borrowerId: BorrowerId): Promise<number>;        // reason account_deletion
  pauseAll(tx: Tx /* app_system */, borrowerId: BorrowerId): Promise<number>;                    // "Pausar todo", reason device_compromise
  applyConsentBlock(tx: Tx /* app_system */, borrowerId: BorrowerId, input: { flagId: Uuid; until: Date }): Promise<void>;   // sets consent_hold_until
}
export interface ShareCodeService {
  /** Two rows, one plaintext code: certificate_verify + lender_lookup (§13.5). */
  issueForCertificate(tx: Tx /* app_system */, borrowerId: BorrowerId, certificateId: CertificateId, expiresAt: Date): Promise<{ code: string }>;
  showForCertificate(tx: Tx /* app_borrower */, certificateId: CertificateId): Promise<{ code: string; expiresAt: Date } | null>;   // decrypts code_enc
  rotateForCertificate(tx: Tx /* app_borrower */, certificateId: CertificateId): Promise<{ code: string }>;
  revokeForCertificate(tx: Tx, certificateId: CertificateId): Promise<void>;
  /** share_code_resolve(): server-only answer; unknown ≡ not found (no enumeration). */
  resolveForLender(tx: Tx /* app_lender */, code: string): Promise<{ borrowerId: BorrowerId; applicationId: ApplicationId | null } | null>;
}

// ── outputs ───────────────────────────────────────────────────────────────────────────────────────
export interface CertificateMeta {
  certificateId: CertificateId; publicId: CertificatePublicId; version: number; status: CertificateStatus;
  issuedAt: Date; expiresAt: Date; snapshotHashHex: string; pdfSha256Hex: string;
  signer: 'dev_p12' | 'agetic' | 'private_certifier'; certified: boolean; verifyUrl: string;
}
export interface CertificateService {
  readActive(tx: Tx, borrowerId: BorrowerId): Promise<CertificateMeta | null>;     // own / lend('certificate') / stf
  readPdf(tx: Tx, certificateId: CertificateId): Promise<Uint8Array>;              // same roles; IntegrityError on mismatch
}
export interface CeilingAmount { termMonths: number; annualRate: string /* '0.18' */; maxAmountCentavos: number }
export interface CeilingReason { code: CeilingReasonCode; textEs: string; impactCentavos?: number }
export interface CeilingView {
  ceilingResultId: Uuid; maxInstallmentCentavos: number; amounts: readonly CeilingAmount[]; reasons: readonly CeilingReason[];
  inputTiers: { income: string; essentials: string; obligations: string; savings: string };
  modelVersion: string; paramsVersion: string; inputsHashHex: string; computedAt: Date;
  noticeEs: 'Esto no es un puntaje. La decisión es de la entidad.';
}
export interface CeilingService {
  ensureCurrent(borrowerId: BorrowerId, computedFor: CeilingComputedFor): Promise<{ ceilingResultId: Uuid; recomputed: boolean }>;   // own app_system tx
  read(tx: Tx, borrowerId: BorrowerId, opts?: { termMonths?: number; annualRatePpm?: number }): Promise<CeilingView | null>;   // own / lend('ceiling') / stf
  amounts(maxInstallmentCentavos: number, termMonths: readonly number[], annualRatePpm: number): readonly CeilingAmount[];   // pure, §14.4 step 11
}

// ── lender ────────────────────────────────────────────────────────────────────────────────────────
export interface ReferralContext {
  referralId: Uuid; lenderId: LenderId; lenderDisplayName: string; applicationId: ApplicationId;
  reasonCodes: readonly DecisionReasonCode[]; requestedInstallmentCentavos: number | null; decidedAt: Date;
}
export interface MyApplicationView { applicationRef: string; lenderDisplayName: string; status: ApplicationStatus; openedAt: Date; decidedAt: Date | null }
export interface LenderService {
  getReferralContext(tx: Tx /* app_system */, referralId: Uuid): Promise<ReferralContext | null>;
  listMyApplications(tx: Tx /* app_borrower, view my_applications */, borrowerId: BorrowerId): Promise<readonly MyApplicationView[]>;
}

// ── console ───────────────────────────────────────────────────────────────────────────────────────
export interface SupportService {
  issueCode(tx: Tx /* app_borrower */, borrowerId: BorrowerId): Promise<{ code: string /* 6 digits, shown once */; expiresAt: Date }>;
}

// ── selfservice ───────────────────────────────────────────────────────────────────────────────────
export interface ComplaintService {
  /** CS5 "Reportar abuso" (§7.17): same transaction as the revoke. */
  createFromAbuseReport(tx: Tx /* app_borrower */, input: { borrowerId: BorrowerId; consentId: ConsentId; requestId: Uuid | null }):
    Promise<{ complaintId: Uuid; trackingNo: string; responseDueAt: Date }>;
}

// ── registry ──────────────────────────────────────────────────────────────────────────────────────
export interface Services {
  identity: IdentityService; documents: DocumentService; profile: ProfileService;
  consent: ConsentService; shareCodes: ShareCodeService;
  certificates: CertificateService; ceiling: CeilingService;
  lender: LenderService; support: SupportService; complaints: ComplaintService;
}
export const SERVICE_OWNERS: { readonly [K in keyof Services]: ModuleKey } = {
  identity: 'onboarding', documents: 'documents', profile: 'profile', consent: 'consent', shareCodes: 'consent',
  certificates: 'outputs', ceiling: 'outputs', lender: 'lender', support: 'console', complaints: 'selfservice',
};
export type ServiceFactories = { [K in keyof Services]: (ctx: ModuleContext) => Services[K] };
