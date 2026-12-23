// Fake ShareCodeService (owner consent, §20.4, §13.5): one plaintext code per certificate shared by the two purposes
// (certificate_verify + lender_lookup); Juana's certificate has K7M2-9QXD. Unknown, revoked or expired codes resolve to
// null (no enumeration). Roles: issue app_system; show / rotate app_borrower; revoke app_borrower or app_system;
// resolveForLender app_lender.
import { createHash } from 'node:crypto';
import { PERSONAS } from '../personas.ts';
import type { ApplicationId, BorrowerId, CertificateId } from '../primitives.ts';
import type { ShareCodeService } from '../services.ts';
import { FAKE_IDS, FakeNotFoundError, type FakeKernel } from './kernel.ts';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const DAY = 86_400_000;

/** Canonical 'XXXX-XXXX' (uppercase, O→0, I/L→1, hyphen optional), or null. */
export function normalizeShareCode(s: string): string | null {
  const c = s.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (!/^[0-9A-HJKMNP-TV-Z]{8}$/.test(c)) return null;
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}

interface FakeCode { code: string; certificateId: CertificateId; borrowerId: BorrowerId; applicationId: ApplicationId | null; expiresAt: Date; revoked: boolean }

export function createShareCodesFake(k: FakeKernel): ShareCodeService & { readonly codes: ReadonlyMap<string, FakeCode> } {
  const byCert = new Map<string, FakeCode>();
  let n = 0;
  const now = (): Date => k.clock.now();
  const fresh = (): string => {
    n += 1;
    const h = createHash('sha256').update(`share-code-${n}`).digest();
    let s = '';
    for (let i = 0; i < 8; i++) s += CROCKFORD[(h[i] as number) % 32];
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  };
  if (k.seed === 'personas') {
    byCert.set(FAKE_IDS.certificate.juana, { code: PERSONAS.borrowers.juana.shareCode, certificateId: FAKE_IDS.certificate.juana as CertificateId,
      borrowerId: PERSONAS.borrowers.juana.id as BorrowerId, applicationId: FAKE_IDS.application.juana as ApplicationId,
      expiresAt: new Date(now().getTime() + 28 * DAY), revoked: false });
  }
  const live = (c: FakeCode | undefined): c is FakeCode => !!c && !c.revoked && c.expiresAt.getTime() > now().getTime();
  return {
    codes: byCert,
    async issueForCertificate(tx, borrowerId, certificateId, expiresAt) {
      k.enter('shareCodes', 'issueForCertificate', [borrowerId, certificateId, expiresAt], tx, ['app_system']);
      const code = fresh();
      byCert.set(certificateId, { code, certificateId, borrowerId, applicationId: null, expiresAt, revoked: false });
      return { code };
    },
    async showForCertificate(tx, certificateId) {
      k.enter('shareCodes', 'showForCertificate', [certificateId], tx, ['app_borrower']);
      const c = byCert.get(certificateId);
      return live(c) ? { code: c.code, expiresAt: c.expiresAt } : null;
    },
    async rotateForCertificate(tx, certificateId) {
      k.enter('shareCodes', 'rotateForCertificate', [certificateId], tx, ['app_borrower']);
      const c = byCert.get(certificateId);
      if (!c) throw new FakeNotFoundError(`certificate ${certificateId}`);
      const code = fresh();
      byCert.set(certificateId, { ...c, code, revoked: false });
      return { code };
    },
    async revokeForCertificate(tx, certificateId) {
      k.enter('shareCodes', 'revokeForCertificate', [certificateId], tx, ['app_borrower', 'app_system']);
      const c = byCert.get(certificateId);
      if (c) c.revoked = true;
    },
    async resolveForLender(tx, code) {
      k.enter('shareCodes', 'resolveForLender', [code], tx, ['app_lender']);
      const want = normalizeShareCode(code);
      if (!want) return null;
      const c = [...byCert.values()].find((x) => x.code === want);
      return live(c) ? { borrowerId: c.borrowerId, applicationId: c.applicationId } : null;
    },
  };
}
