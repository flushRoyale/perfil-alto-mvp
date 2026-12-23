// DocumentService contract (§20.4, §11): Rosa's parsed statements, status views, parse results and evidence eligibility.
import { beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../../src/contracts/personas.ts';
import type { BorrowerId, DocumentId } from '../../../src/contracts/primitives.ts';
import type { DocumentService } from '../../../src/contracts/services.ts';
import type { ContractEnv, MakeContractEnv } from './env.ts';

const ROSA = PERSONAS.borrowers.rosa.id as BorrowerId;
const UNKNOWN = '0192ffff-0000-7000-8000-000000000001' as DocumentId;

export function runContract(make: MakeContractEnv<DocumentService>): void {
  describe('DocumentService contract', () => {
    let env: ContractEnv<DocumentService>;
    beforeAll(async () => { env = await make(); });

    it('listForBorrower: Rosa has 8 usable, clean, parsed bank statements (Feb-Sep 2026)', async () => {
      const list = await env.tx('app_system', (tx) => env.service.listForBorrower(tx, ROSA));
      const statements = list.filter((d) => d.kind === 'bank_statement');
      expect(statements).toHaveLength(8);
      for (const d of statements) {
        expect(d).toMatchObject({ status: 'usable', scanStatus: 'clean', parseStatus: 'parsed' });
        expect(['pass', 'warn_accepted']).toContain(d.forensicsStatus);
        expect(d.integrityCode).toMatch(/^[0-9A-F]{4}( [0-9A-F]{4}){3}$/);
      }
      expect(statements.map((d) => d.periodStart?.slice(0, 7)).sort()).toEqual(['2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09']);
      const own = await env.tx('app_borrower', (tx) => env.service.listForBorrower(tx, ROSA), { borrower: 'rosa' });
      expect(own.length).toBe(list.length);
    });

    it('getStatus: the view of a document; null for an unknown id', async () => {
      const first = env.refs.documentIds('rosa')[0] as DocumentId;
      expect((await env.tx('app_system', (tx) => env.service.getStatus(tx, first)))?.documentId).toBe(first);
      expect(await env.tx('app_system', (tx) => env.service.getStatus(tx, UNKNOWN))).toBeNull();
    });

    it('readParse (app_system): period, printed totals and monthly QR collections', async () => {
      const first = env.refs.documentIds('rosa')[0] as DocumentId;
      const p = await env.tx('app_system', (tx) => env.service.readParse(tx, first));
      expect(p).not.toBeNull();
      expect(p?.period.start).toMatch(/^2026-0\d-01$/);
      expect(p?.months.length).toBeGreaterThan(0);
      for (const m of p?.months ?? []) expect(Number.isSafeInteger(m.qrInCentavos)).toBe(true);
      for (const t of p?.transactions ?? []) expect(Number.isSafeInteger(t.amountCentavos)).toBe(true);
      await expect(env.tx('app_borrower', (tx) => env.service.readParse(tx, first), { borrower: 'rosa' })).rejects.toThrow();
    });

    it('evidenceInfo: SHA-256 of the stored bytes and eligibility of a usable statement', async () => {
      const first = env.refs.documentIds('rosa')[0] as DocumentId;
      const e = await env.tx('app_system', (tx) => env.service.evidenceInfo(tx, first));
      expect(e.sha256Hex).toMatch(/^[0-9a-f]{64}$/);
      expect(e.eligible).toBe(true);
    });

    it('consumeUpload: a new document starts processing (when the environment can make an upload)', async () => {
      if (!env.newUpload) return;
      const uploadId = await env.newUpload('rosa');
      const r = await env.service.consumeUpload(await env.borrowerCtx('rosa'), { uploadId, kind: 'bank_statement' });
      const v = await env.tx('app_system', (tx) => env.service.getStatus(tx, r.documentId));
      expect(v).toMatchObject({ status: 'processing', kind: 'bank_statement' });
      await expect(env.service.consumeUpload(await env.borrowerCtx('rosa'), { uploadId, kind: 'bank_statement' })).rejects.toThrow();
    });
  });
}
