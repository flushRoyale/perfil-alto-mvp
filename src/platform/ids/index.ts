// IdService (§20.2) and the human-facing identifiers of §4.1 / §5.7.
import type { IdService, Tx } from '../../contracts/platform.ts';
import type { Kms } from '../../contracts/adapters.ts';
import type { ApplicantId, BorrowerId, CertificatePublicId, LenderId, RequestId, Uuid } from '../../contracts/primitives.ts';
import type { PlatformClock } from '../clock/index.ts';
import { laPazParts, systemClock } from '../clock/index.ts';
import { sql } from '../db/sql.ts';
import { encodeCrockford, formatCode4x4, randomCrockford } from './crockford.ts';
import { createUuidV7Generator, uuidToBytes } from './uuidv7.ts';

export * from './crockford.ts';
export * from './uuidv7.ts';

/** 8 Crockford characters with no run of 3 or more digits (short links, §17.3 guard). */
export function shortCode(): string {
  for (;;) {
    const c = randomCrockford(8);
    if (!/\d{3}/.test(c)) return c;
  }
}

/** Share code: 40 bits as 8 Crockford characters, shown XXXX-XXXX (§5.7). */
export function shareCode(): string {
  return formatCode4x4(randomCrockford(8));
}

/** 'CRT-' + 10 Crockford characters (§4.1). */
export function certificatePublicId(): CertificatePublicId {
  return `CRT-${randomCrockford(10)}` as CertificatePublicId;
}

/** Request ids: 'req_' + 26 Crockford characters of a UUIDv7 (time-ordered, like a ULID). */
export function requestIdFromUuid(u: Uuid): RequestId {
  return `req_${encodeCrockford(uuidToBytes(u))}` as RequestId;
}

/** Yearly sequence kinds served by SQL `next_yearly_ref(kind, year)` (schema object owned by stage A2). */
export type YearlyRefKind = 'RC' | 'PA';

async function nextYearlyRef(tx: Tx, kind: YearlyRefKind, year: number): Promise<string> {
  const row = await tx.one<{ n: number | string }>(sql`SELECT next_yearly_ref(${kind}, ${year})::int AS n`);
  const n = Number(row.n);
  if (!Number.isSafeInteger(n) || n < 1 || n > 999_999) throw new RangeError(`${kind} sequence out of range`);
  return `${kind}-${year}-${String(n).padStart(6, '0')}`;
}

export interface PlatformIdService extends IdService {
  requestId(): RequestId;
}

/**
 * IdService on a clock. `applicantId` is deterministic and unlinkable across lenders:
 * 'apl_' + 26 Crockford characters of HMAC(codes, 'applicant|<lender>|<borrower>') truncated to 128 bits.
 */
export function createIdService(opts: { clock?: PlatformClock; kms?: Kms } = {}): PlatformIdService {
  const clock = opts.clock ?? systemClock;
  const next = createUuidV7Generator(() => clock.now().getTime());
  return {
    uuid: () => next(),
    requestId: () => requestIdFromUuid(next()),
    trackingNo: (tx) => nextYearlyRef(tx, 'RC', laPazParts(clock.now()).year),
    applicationRef: (tx) => nextYearlyRef(tx, 'PA', laPazParts(clock.now()).year),
    certificatePublicId,
    shareCode,
    shortCode,
    applicantId(lenderId: LenderId, borrowerId: BorrowerId): ApplicantId {
      if (!opts.kms) throw new Error('createIdService: applicantId needs a KMS');
      const mac = opts.kms.hmac('codes', Buffer.from(`applicant|${lenderId}|${borrowerId}`, 'utf8'));
      return `apl_${encodeCrockford(mac.subarray(0, 16))}` as ApplicantId;
    },
  };
}
