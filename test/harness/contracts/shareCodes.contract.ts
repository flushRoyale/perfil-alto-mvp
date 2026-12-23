// ShareCodeService contract (§20.4, §13.5): Juana's code K7M2-9QXD, lender lookup without enumeration, rotation and revocation.
import { beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../../src/contracts/personas.ts';
import type { BorrowerId, CertificateId } from '../../../src/contracts/primitives.ts';
import type { ShareCodeService } from '../../../src/contracts/services.ts';
import type { ContractEnv, MakeContractEnv } from './env.ts';

const CODE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

export function runContract(make: MakeContractEnv<ShareCodeService>): void {
  describe('ShareCodeService contract', () => {
    let env: ContractEnv<ShareCodeService>;
    beforeAll(async () => { env = await make(); });

    it('showForCertificate (app_borrower): K7M2-9QXD, valid', async () => {
      const s = await env.tx('app_borrower', (tx) => env.service.showForCertificate(tx, env.refs.certificateId('juana')), { borrower: 'juana' });
      expect(s?.code).toBe(PERSONAS.borrowers.juana.shareCode);
      expect(s?.expiresAt.getTime()).toBeGreaterThan(env.clock.now().getTime());
    });

    it('resolveForLender (app_lender): the code finds Juana; unknown codes answer null (no enumeration)', async () => {
      const r = await env.tx('app_lender', (tx) => env.service.resolveForLender(tx, 'K7M2-9QXD'), { lenderUser: 'ana' });
      expect(r?.borrowerId).toBe(PERSONAS.borrowers.juana.id);
      expect(await env.tx('app_lender', (tx) => env.service.resolveForLender(tx, 'ZZZZ-ZZZZ'), { lenderUser: 'ana' })).toBeNull();
      await expect(env.tx('app_borrower', (tx) => env.service.resolveForLender(tx, 'K7M2-9QXD'), { borrower: 'juana' })).rejects.toThrow();
    });

    it('issueForCertificate (app_system) returns a XXXX-XXXX Crockford code', async () => {
      const { code } = await env.tx('app_system', (tx) => env.service.issueForCertificate(tx, PERSONAS.borrowers.rosa.id as BorrowerId,
        '0192f1c0-0000-7000-8000-0000000000f1' as CertificateId, new Date(env.clock.now().getTime() + 30 * 86_400_000)));
      expect(code).toMatch(CODE);
      await expect(env.tx('app_borrower', (tx) => env.service.issueForCertificate(tx, PERSONAS.borrowers.rosa.id as BorrowerId,
        '0192f1c0-0000-7000-8000-0000000000f2' as CertificateId, env.clock.now()), { borrower: 'rosa' })).rejects.toThrow();
    });

    it('rotateForCertificate: a new code resolves, the old one no longer does; revoke ends it', async () => {
      const cert = env.refs.certificateId('juana');
      const { code } = await env.tx('app_borrower', (tx) => env.service.rotateForCertificate(tx, cert), { borrower: 'juana' });
      expect(code).toMatch(CODE);
      expect(code).not.toBe(PERSONAS.borrowers.juana.shareCode);
      expect(await env.tx('app_lender', (tx) => env.service.resolveForLender(tx, PERSONAS.borrowers.juana.shareCode), { lenderUser: 'ana' })).toBeNull();
      expect((await env.tx('app_lender', (tx) => env.service.resolveForLender(tx, code), { lenderUser: 'ana' }))?.borrowerId).toBe(PERSONAS.borrowers.juana.id);
      await env.tx('app_system', (tx) => env.service.revokeForCertificate(tx, cert));
      expect(await env.tx('app_lender', (tx) => env.service.resolveForLender(tx, code), { lenderUser: 'ana' })).toBeNull();
    });
  });
}
