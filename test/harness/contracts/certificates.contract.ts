// CertificateService contract (§20.4, §13): Juana's active certificate CRT-7K2M9QXD3F v2 and its PDF bytes.
import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../../src/contracts/personas.ts';
import type { BorrowerId } from '../../../src/contracts/primitives.ts';
import type { CertificateService } from '../../../src/contracts/services.ts';
import type { ContractEnv, MakeContractEnv } from './env.ts';

export function runContract(make: MakeContractEnv<CertificateService>): void {
  describe('CertificateService contract', () => {
    let env: ContractEnv<CertificateService>;
    beforeAll(async () => { env = await make(); });

    it('readActive: CRT-7K2M9QXD3F v2, active, dev signer not certified, verify URL', async () => {
      const m = await env.tx('app_system', (tx) => env.service.readActive(tx, PERSONAS.borrowers.juana.id as BorrowerId));
      expect(m).toMatchObject({ publicId: 'CRT-7K2M9QXD3F', version: 2, status: 'active', signer: 'dev_p12', certified: false });
      expect(m?.verifyUrl.endsWith('/verificar/CRT-7K2M9QXD3F')).toBe(true);
      expect(m?.pdfSha256Hex).toMatch(/^[0-9a-f]{64}$/);
      expect(m?.snapshotHashHex).toMatch(/^[0-9a-f]{64}$/);
      expect((m?.expiresAt.getTime() ?? 0) > (m?.issuedAt.getTime() ?? 0)).toBe(true);
      expect(await env.tx('app_system', (tx) => env.service.readActive(tx, PERSONAS.borrowers.luis.id as BorrowerId))).toBeNull();
    });

    it('readPdf: the stored PDF, whose SHA-256 is pdfSha256Hex', async () => {
      const m = await env.tx('app_borrower', (tx) => env.service.readActive(tx, PERSONAS.borrowers.juana.id as BorrowerId), { borrower: 'juana' });
      const pdf = await env.tx('app_system', (tx) => env.service.readPdf(tx, env.refs.certificateId('juana')));
      expect(Buffer.from(pdf.subarray(0, 5)).toString('latin1')).toBe('%PDF-');
      expect(createHash('sha256').update(pdf).digest('hex')).toBe(m?.pdfSha256Hex);
      await expect(env.tx('app_public', (tx) => env.service.readPdf(tx, env.refs.certificateId('juana')))).rejects.toThrow();
    });
  });
}
