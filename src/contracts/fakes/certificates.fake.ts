// Fake CertificateService (owner outputs, §20.4, §13): Juana's active certificate CRT-7K2M9QXD3F v2 (dev signer, "NO
// CERTIFICADA"), a small deterministic PDF whose SHA-256 is pdfSha256Hex. Roles: app_borrower, app_lender, app_staff, app_system.
import { PERSONAS } from '../personas.ts';
import type { CertificateId, CertificatePublicId } from '../primitives.ts';
import type { CertificateMeta, CertificateService } from '../services.ts';
import { FAKE_IDS, FakeNotFoundError, sha256Hex, type FakeKernel } from './kernel.ts';

const READ = ['app_borrower', 'app_lender', 'app_staff', 'app_system'] as const;
const DAY = 86_400_000;
export const FAKE_VERIFY_ORIGIN = 'http://localhost:3000';

export function createCertificatesFake(k: FakeKernel): CertificateService & { readonly certs: Map<string, { meta: CertificateMeta; borrowerId: string; pdf: Uint8Array }> } {
  const certs = new Map<string, { meta: CertificateMeta; borrowerId: string; pdf: Uint8Array }>();
  if (k.seed === 'personas') {
    const j = PERSONAS.borrowers.juana;
    const pdf = new TextEncoder().encode(`%PDF-1.7\n% Perfil Alto - constancia sintetica ${j.certificate} v2 (fake)\n%%EOF\n`);
    const issuedAt = new Date(k.clock.now().getTime() - 3 * DAY);
    certs.set(FAKE_IDS.certificate.juana, {
      borrowerId: j.id, pdf,
      meta: { certificateId: FAKE_IDS.certificate.juana as CertificateId, publicId: j.certificate as CertificatePublicId, version: 2, status: 'active',
        issuedAt, expiresAt: new Date(issuedAt.getTime() + 30 * DAY), snapshotHashHex: sha256Hex(`snapshot ${j.certificate} v2`), pdfSha256Hex: sha256Hex(pdf),
        signer: 'dev_p12', certified: false, verifyUrl: `${FAKE_VERIFY_ORIGIN}/verificar/${j.certificate}` },
    });
  }
  return {
    certs,
    async readActive(tx, borrowerId) {
      k.enter('certificates', 'readActive', [borrowerId], tx, READ);
      const c = [...certs.values()].find((x) => x.borrowerId === borrowerId && x.meta.status === 'active' && x.meta.expiresAt.getTime() > k.clock.now().getTime());
      return c ? { ...c.meta } : null;
    },
    async readPdf(tx, certificateId) {
      k.enter('certificates', 'readPdf', [certificateId], tx, READ);
      const c = certs.get(certificateId);
      if (!c) throw new FakeNotFoundError(`certificate ${certificateId}`);
      return new Uint8Array(c.pdf);
    },
  };
}
