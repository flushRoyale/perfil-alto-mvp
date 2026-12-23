// Retention schedule (§4.8): the single source. All values are §3.4 open decisions ("confirm with counsel");
// legal hold overrides them; jobs read them at run time.

export const RETENTION = {
  /** Raw KYC images (CI, selfie, frames): purge 90 days after the check (onboarding.kyc_purge_raw). */
  kycRawImagesDays: 90,
  /** KYC result + vendor ref after account deletion, inside retained_identities.kyc_summary. */
  kycSummaryAfterDeletionYears: 10,
  /** Uploaded documents: life of account; WORM lock 10 y; crypto-shredded on deletion. */
  documentsWormLockYears: 10,
  /** Certificates: WORM lock 10 y from issue; shredded on deletion. */
  certificatesWormLockYears: 10,
  /** Income transactions: rolling window (nightly purge). */
  incomeTransactionsMonths: 24,
  /** Consent ledger, receipts, audit events, checkpoints; WORM archive buckets (audit-archive, exports, repayment-files, evidence). */
  ledgerAndAuditYears: 10,
  /** OTP challenges and auth flows (cleanup.ephemeral). */
  otpAndAuthFlowsHours: 24,
  /** Step-up challenges and request nonces (cleanup.ephemeral). */
  challengesAndNoncesMinutes: 15,
  /** Encrypted chunks of in-progress uploads (uploads-staging). */
  stagingUploadsHours: 24,
  /** Sessions and challenges after they end. */
  sessionsAfterEndDays: 30,
  /** Device events and IP HMACs (the IP key also rotates daily). */
  deviceEventsAndIpHmacDays: 90,
  /** Notifications (non-sensitive text; receipts stay with the ledger). */
  notificationsDays: 90,
  /** Complaints after closure (description shredded on account deletion). */
  complaintsAfterClosureYears: 5,
  /** Banco A raw pull response (disputes), then response_enc = NULL. */
  bancoaRawPullDays: 30,
  /** Encrypted DB snapshots, rolling. */
  backupsDays: 35,
} as const;

export type RetentionKey = keyof typeof RETENTION;

const DAY = 86_400_000;

/** `from` + n days. */
export function addDaysUtc(from: Date, days: number): Date {
  return new Date(from.getTime() + days * DAY);
}

/** `from` + n calendar years (UTC), e.g. WORM retain-until (§3.4). 29 Feb maps to 28 Feb in common years. */
export function addYearsUtc(from: Date, years: number): Date {
  const d = new Date(from.getTime());
  const month = d.getUTCMonth();
  d.setUTCFullYear(d.getUTCFullYear() + years);
  if (d.getUTCMonth() !== month) d.setUTCDate(0);
  return d;
}

/** WORM retain-until for a bucket written at `at` (§3.4). Null for lifecycle buckets. */
export function retainUntilFor(bucket: string, at: Date): Date | null {
  switch (bucket) {
    case 'documents': return addYearsUtc(at, RETENTION.documentsWormLockYears);
    case 'certificates': return addYearsUtc(at, RETENTION.certificatesWormLockYears);
    case 'audit-archive': case 'exports': case 'repayment-files': case 'evidence': return addYearsUtc(at, RETENTION.ledgerAndAuditYears);
    default: return null;
  }
}

/** Lifecycle delete-after for a bucket written at `at` (§3.4). Null for WORM or mutable buckets. */
export function deleteAfterFor(bucket: string, at: Date): Date | null {
  switch (bucket) {
    case 'kyc-raw': return addDaysUtc(at, RETENTION.kycRawImagesDays);
    case 'uploads-staging': return new Date(at.getTime() + RETENTION.stagingUploadsHours * 3_600_000);
    default: return null;
  }
}
