// Fake DocumentService (owner documents, §20.4, §11): Rosa's 8 synthetic statements (Feb-Sep 2026) are usable, clean,
// forensics `pass`, parsed; consumeUpload creates a `processing` document. Roles: getStatus / listForBorrower by
// app_borrower, app_staff, app_system; readParse app_system only; evidenceInfo app_borrower / app_system.
import { PERSONAS } from '../personas.ts';
import type { DocumentId, IsoDate, UploadId, YearMonth } from '../primitives.ts';
import type { DocumentService, DocumentStatusView, ParsedStatement } from '../services.ts';
import { FAKE_IDS, FakeNotFoundError, integrityCode, sha256Hex, type FakeKernel } from './kernel.ts';

const VIEW = ['app_borrower', 'app_staff', 'app_system'] as const;
const SYS = ['app_system'] as const;
const EVIDENCE = ['app_borrower', 'app_system'] as const;

/** Rosa's monthly QR collections (centavos, raw), §14.10; May-June are the blockade months. */
export const ROSA_QR_MONTHS: readonly { month: YearMonth; qrIn: number }[] = ([
  ['2026-02', 1_980_000], ['2026-03', 1_140_000], ['2026-04', 1_590_000], ['2026-05', 820_000], ['2026-06', 760_000],
  ['2026-07', 2_170_000], ['2026-08', 1_280_000], ['2026-09', 1_760_000],
] as const).map(([month, qrIn]) => ({ month: month as YearMonth, qrIn }));

const lastDay = (ym: string): string => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};

interface FakeDoc { view: DocumentStatusView; borrowerId: string; sha256Hex: string; parse: ParsedStatement | null; uploadId: string | null }

export function createDocumentsFake(k: FakeKernel): DocumentService & { readonly docs: ReadonlyMap<string, FakeDoc> } {
  const docs = new Map<string, FakeDoc>();
  const consumed = new Set<string>();
  if (k.seed === 'personas') {
    ROSA_QR_MONTHS.forEach((mo, i) => {
      const id = FAKE_IDS.documents.rosa[i] as DocumentId;
      const sha = sha256Hex(`rosa-statement-${mo.month}`);
      const start = `${mo.month}-01` as IsoDate;
      const end = lastDay(mo.month) as IsoDate;
      const a = Math.floor(mo.qrIn * 0.6);
      docs.set(id, {
        borrowerId: PERSONAS.borrowers.rosa.id, sha256Hex: sha, uploadId: null,
        view: { documentId: id, kind: 'bank_statement', uploadedAt: new Date(Date.parse('2026-10-05T14:00:00.000Z') + i * 60_000), status: 'usable',
          scanStatus: 'clean', forensicsStatus: 'pass', parseStatus: 'parsed', periodStart: start, periodEnd: end, integrityCode: integrityCode(sha), copyKey: 'usable' },
        parse: {
          parserId: 'synthetic-statement', parserVersion: '1.0.0', period: { start, end }, accountRefLast4: '0427', holderName: PERSONAS.borrowers.rosa.fullName,
          openingBalanceCentavos: 250_000, closingBalanceCentavos: 250_000 + mo.qrIn - 600_000,
          printedTotals: { qrCreditsCentavos: mo.qrIn, qrCreditCount: 2, creditsCentavos: mo.qrIn, debitsCentavos: 600_000 },
          transactions: [
            { date: `${mo.month}-05` as IsoDate, direction: 'in', channel: 'qr', amountCentavos: a, counterpartyHmacHex: sha256Hex(`cp1-${mo.month}`) },
            { date: `${mo.month}-19` as IsoDate, direction: 'in', channel: 'qr', amountCentavos: mo.qrIn - a, counterpartyHmacHex: sha256Hex(`cp2-${mo.month}`) },
            { date: `${mo.month}-25` as IsoDate, direction: 'out', channel: 'transfer', amountCentavos: 600_000, counterpartyHmacHex: null },
          ],
          months: [{ month: mo.month, qrInCentavos: mo.qrIn, qrInCount: 2, otherInCentavos: 0 }],
        },
      });
    });
  }
  return {
    docs,
    async consumeUpload(borrower, input) {
      k.enter('documents', 'consumeUpload', [borrower.borrowerId, input]);
      if (consumed.has(input.uploadId)) throw new FakeNotFoundError(`upload ${input.uploadId}`);
      consumed.add(input.uploadId);
      const id = k.uuid() as DocumentId;
      const sha = sha256Hex(`upload-${input.uploadId as UploadId}`);
      const duplicateOfOwn = [...docs.values()].some((d) => d.borrowerId === borrower.borrowerId && d.sha256Hex === sha);
      docs.set(id, {
        borrowerId: borrower.borrowerId, sha256Hex: sha, parse: null, uploadId: input.uploadId,
        view: { documentId: id, kind: input.kind, uploadedAt: k.clock.now(), status: 'processing', scanStatus: 'pending', forensicsStatus: 'pending',
          parseStatus: 'pending', periodStart: null, periodEnd: null, integrityCode: integrityCode(sha), copyKey: 'processing' },
      });
      return { documentId: id, duplicateOfOwn };
    },
    async getStatus(tx, documentId) {
      k.enter('documents', 'getStatus', [documentId], tx, VIEW);
      return docs.get(documentId)?.view ?? null;
    },
    async listForBorrower(tx, borrowerId) {
      k.enter('documents', 'listForBorrower', [borrowerId], tx, VIEW);
      return [...docs.values()].filter((d) => d.borrowerId === borrowerId).map((d) => d.view)
        .sort((a, b) => a.uploadedAt.getTime() - b.uploadedAt.getTime());
    },
    async readParse(tx, documentId) {
      k.enter('documents', 'readParse', [documentId], tx, SYS);
      return docs.get(documentId)?.parse ?? null;
    },
    async evidenceInfo(tx, documentId) {
      k.enter('documents', 'evidenceInfo', [documentId], tx, EVIDENCE);
      const d = docs.get(documentId);
      if (!d) throw new FakeNotFoundError(`document ${documentId}`);
      const v = d.view;
      return { sha256Hex: d.sha256Hex, eligible: v.status === 'usable' && v.scanStatus === 'clean' && (v.forensicsStatus === 'pass' || v.forensicsStatus === 'warn_accepted') };
    },
  };
}
