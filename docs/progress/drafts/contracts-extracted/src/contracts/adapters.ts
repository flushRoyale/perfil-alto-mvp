// src/contracts/adapters.ts
import type { LivenessMode, ScanVerdict } from './vocab.ts';
import type { PlaneId, IdentityCheckId, IsoDate } from './primitives.ts';

// ── KMS / HSM (§5.2) ──────────────────────────────────────────────────────────────────────────────
export type KeyPurpose = 'borrower' | 'otp' | 'notify' | 'audit' | 'idem' | 'archive' | 'exports' | 'retention' | 'support'
  | 'staging' | 'object' | 'upload';
export type HmacKeyName = 'ci' | 'phone' | 'device' | 'counterparty' | 'codes' | 'ip' | 'session';
export type SigningKeyName = 'ledger' | 'webhook';
export interface WrapContext { kind: 'borrower' | 'system' | 'object'; ownerId: string; version: number }
export interface Kms {
  readonly plane: PlaneId | 'control';
  generateDataKey(purpose: KeyPurpose, ctx: WrapContext): Promise<{ plaintext: Buffer; wrapped: Buffer; kekVersion: number }>;
  unwrap(wrapped: Buffer, ctx: WrapContext, kekVersion: number): Promise<Buffer>;
  rewrap(wrapped: Buffer, ctx: WrapContext, fromKekVersion: number): Promise<{ wrapped: Buffer; kekVersion: number }>;
  hmac(key: HmacKeyName, data: Uint8Array, opts?: { version?: number; day?: string }): Buffer;
  sign(key: SigningKeyName, data: Uint8Array): { signature: Buffer; keyId: string };
  verify(keyId: string, data: Uint8Array, signature: Uint8Array): boolean;
  publicJwks(): { keys: Array<{ kty: 'OKP'; crv: 'Ed25519'; x: string; kid: string; use: 'sig' }> };
  pinPepper(version?: number): { version: number; secret: Buffer };
  keyAges(): readonly { name: string; version: number; createdAt: Date }[];          // keys.rotation_check (A22)
}

// ── write-once object storage (§3.4) ──────────────────────────────────────────────────────────────
export type BucketName = 'documents' | 'display' | 'kyc-raw' | 'certificates' | 'audit-archive' | 'exports'
  | 'repayment-files' | 'uploads-staging' | 'evidence';
export interface ObjectMeta {
  sha256Hex: string /* plaintext */; contentType: string; retainUntil?: string; legalHold?: boolean; deleteAfter?: string;
  /** base64url of FieldCrypto.sealObject().dekWrapped when the owning row has no DEK column (§3.4) */
  dekWrapped?: string;
}
export interface ObjectStore {
  put(bucket: BucketName, key: string, ciphertext: Uint8Array, meta: ObjectMeta): Promise<void>;   // ObjectExistsError if present
  get(bucket: BucketName, key: string): Promise<{ ciphertext: Uint8Array; meta: ObjectMeta }>;
  exists(bucket: BucketName, key: string): Promise<boolean>;
  delete(bucket: BucketName, key: string): Promise<void>;          // ObjectLockedError while retainUntil > now or legalHold
  setLegalHold(bucket: BucketName, key: string, on: boolean): Promise<void>;
  list(bucket: BucketName, prefix: string): AsyncIterable<string>;
}

// ── identity verification (§12.2) ─────────────────────────────────────────────────────────────────
export type LivenessPrompt = 'turn_left' | 'turn_right' | 'look_up' | 'smile' | 'blink_twice';
export interface KycImage { kind: 'ci_front' | 'ci_back' | 'selfie' | 'liveness_frame'; contentType: 'image/jpeg' | 'image/png'; bytes: Uint8Array }
export interface KycSubmitRequest {
  checkId: IdentityCheckId; purpose: 'onboarding' | 'recovery'; livenessMode: LivenessMode; images: readonly KycImage[];
  /** Honored only by the mock and only when KYC_PROVIDER=mock and LAUNCH_MODE≠pilot (§1.2). */
  mock?: { scenario?: string; identity?: string };
}
export interface KycVendorResult {
  status: 'done'; vendorRef: string;
  document: { result: 'authentic' | 'suspicious' | 'unreadable'; score: number };
  liveness: { result: 'pass' | 'fail' | 'inconclusive'; score: number };
  face: { result: 'match' | 'no_match' | 'inconclusive'; score: number };
  risk: 'low' | 'high';
  extracted: { fullName: string; ci: { number: string; complement: string | null; expedition: string }; dob: IsoDate; expiry: IsoDate | null } | null;
  faceClusterId: string | null;                                // vendor face-search cluster; stored only as HMAC
}
export interface KycVendor {
  readonly name: string;
  submit(req: KycSubmitRequest): Promise<{ vendorRef: string }>;                     // timeout 20 s (§3.7)
  getResult(vendorRef: string): Promise<KycVendorResult | { status: 'pending' }>;
  requestActiveChallenge(vendorRef: string): Promise<{ challengeId: string; prompts: readonly LivenessPrompt[] }>;
  submitActive(vendorRef: string, challengeId: string, frames: readonly KycImage[]): Promise<void>;
  matchFace(probeVendorRef: string, enrolledVendorRef: string): Promise<{ result: 'match' | 'no_match' | 'inconclusive'; score: number }>;   // recovery 1:1
  deleteMedia(vendorRef: string): Promise<{ deletedAt: string }>;                   // called by onboarding.kyc_purge_raw
}
/** Seam only (SEGIP / Ciudadanía Digital); no implementation in the MVP (§1.4). */
export interface IdentityAuthority { readonly available: false }

// ── Banco A core: QR and account history pull (§7.15) ───────────────────────────────────────────
export interface BancoAAuthorizationProof {
  consent_id: string; text_version: string; text_sha256: string; granted_at: string;
  receipt: { payload_b64url: string; signature_b64url: string; key_id: string };      // our signed consent receipt
}
export type BancoAPullResult =
  | { status: 'not_a_client' }
  | { status: 'ok'; responseSha256Hex: string;
      accounts: readonly { accountRef: string; kind: 'savings' | 'current' | 'wallet'; balanceCentavos: number }[];
      transactions: readonly { accountRef: string; date: IsoDate; amountCentavos: number; direction: 'in' | 'out';
        channel: 'qr' | 'transfer' | 'cash' | 'card' | 'other'; counterpartyRef: string; ownAccount: boolean }[];
      loans: readonly { loanRef: string; monthlyPaymentCentavos: number; remainingInstallments: number; status: 'current' | 'late' | 'reprogrammed' }[] };
export interface BancoACore {
  pull(req: { authorization: BancoAAuthorizationProof; ciNumber: string; months: 12 }): Promise<BancoAPullResult>;   // timeout 10 s
}

// ── messaging (§17.1) ────────────────────────────────────────────────────────────────────────────
export interface OutboundMessage { channel: 'whatsapp' | 'sms'; toE164: string; text: string; templateId: string; templateVersion: number; idempotencyKey: string }
export interface InboundWhatsApp { fromE164: string; text: string; providerRef: string; receivedAt: string }
export interface MessagingProvider {
  readonly name: string;
  readonly channels: readonly ('whatsapp' | 'sms')[];
  send(msg: OutboundMessage): Promise<{ status: 'sent'; providerRef: string } | { status: 'rejected'; reason: 'no_whatsapp' | 'invalid_number' | 'transient' }>;   // timeout 5 s
  verifyInbound(req: { headers: Readonly<Record<string, string>>; rawBody: Uint8Array }): InboundWhatsApp | null;
  parseReceipt(req: { headers: Readonly<Record<string, string>>; rawBody: Uint8Array }): { providerRef: string; status: 'delivered' | 'failed' } | null;
}

// ── PDF signing (§13.4) ──────────────────────────────────────────────────────────────────────────
export interface SignatureProvider {
  readonly kind: 'dev_p12' | 'agetic' | 'private_certifier';
  sign(pdfWithPlaceholder: Uint8Array): Promise<{ signedPdf: Uint8Array; signerCertFingerprint: string; certified: boolean }>;   // timeout 10 s
}

// ── malware scanning (§11.3) ─────────────────────────────────────────────────────────────────────
export interface MalwareScanner {
  readonly name: string;
  scan(bytes: Uint8Array, declared: { contentType: 'application/pdf' | 'image/jpeg' | 'image/png' }): Promise<{ verdict: ScanVerdict; signatures: readonly string[] }>;
}

// ── security telemetry ────────────────────────────────────────────────────────────────────────────
export interface SiemRecord { at: string; plane: PlaneId | 'control'; kind: 'alert' | 'audit'; code: string; severity?: string; subject: Readonly<Record<string, string>> }
export interface SiemSink { write(r: SiemRecord): Promise<void> }
export interface GeoIp { lookup(ip: string): { country: string; city: string; coords: readonly [number, number] } | null }   // org users only
export interface BotGuard {
  renderToken(formId: string): string;                         // HMAC, valid 3 s – 2 h
  check(input: { formId: string; renderToken: string; honeypot: string | undefined; pow?: string }):
    { ok: true } | { ok: false; reason: 'honeypot' | 'too_fast' | 'expired' | 'pow_required' | 'pow_invalid' };
  powChallenge(): { challenge: string; difficultyBits: number } | null;   // null while escalation is off
}

// ── future seams ──────────────────────────────────────────────────────────────────────────────────
export interface PasanakuDataSource { status(): Promise<'not_connected'> }          // Sommos (§26)
export interface OrgIdentityProvider {                                              // Banco A OIDC federation (§6.2)
  authenticate(callback: { code: string; state: string }): Promise<{ subject: string; email: string; amr: readonly string[] }>;
}
