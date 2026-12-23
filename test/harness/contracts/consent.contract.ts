// ConsentService contract (§20.4, §7): Juana's effective consent and child, borrower summaries, assisted requests
// (6-digit code, 15 minutes, cancel), and the bulk ends (deletion / "Pausar todo"), which run last.
import { beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../../src/contracts/personas.ts';
import type { BorrowerId, Uuid } from '../../../src/contracts/primitives.ts';
import type { ConsentService } from '../../../src/contracts/services.ts';
import type { ContractEnv, MakeContractEnv } from './env.ts';

const J = PERSONAS.borrowers.juana.id as BorrowerId;

export function runContract(make: MakeContractEnv<ConsentService>): void {
  describe('ConsentService contract', () => {
    let env: ContractEnv<ConsentService>;
    beforeAll(async () => { env = await make(); });

    it('getEffective: Juana → Banco A for PA-2026-000123, loan_evaluation, outbound, read on every call', async () => {
      const id = env.refs.consentId('juana');
      const c = await env.tx('app_system', (tx) => env.service.getEffective(tx, id));
      expect(c).toMatchObject({ consentId: id, borrowerId: J, lenderId: PERSONAS.orgs.bancoa.id, direction: 'outbound', purpose: 'loan_evaluation',
        applicationRef: 'PA-2026-000123', parentConsentId: null });
      expect(c?.scopes).toContain('identity:verified');
      expect(c?.expiresAt.getTime()).toBeGreaterThan(env.clock.now().getTime());
      expect(await env.tx('app_system', (tx) => env.service.getEffective(tx, '0192ffff-0000-7000-8000-000000000002' as never))).toBeNull();
    });

    it('hasEffectiveChild: the repayment_reporting child exists; no rebuild_referral child', async () => {
      const id = env.refs.consentId('juana');
      expect(await env.tx('app_system', (tx) => env.service.hasEffectiveChild(tx, id, 'repayment_reporting'))).toMatch(/^[0-9a-f-]{36}$/);
      expect(await env.tx('app_system', (tx) => env.service.hasEffectiveChild(tx, id, 'rebuild_referral'))).toBeNull();
    });

    it('listForBorrower (app_borrower): one active Banco A permission with its child', async () => {
      const list = await env.tx('app_borrower', (tx) => env.service.listForBorrower(tx, J), { borrower: 'juana' });
      const c = list.find((x) => x.consentId === env.refs.consentId('juana'));
      expect(c).toMatchObject({ lenderDisplayName: 'Banco A', purpose: 'loan_evaluation', status: 'active', endedAt: null });
      expect(c?.children.map((x) => [x.purpose, x.status])).toContainEqual(['repayment_reporting', 'active']);
      await expect(env.tx('app_lender', (tx) => env.service.listForBorrower(tx, J), { lenderUser: 'ana' })).rejects.toThrow();
    });

    it('createRequest (app_lender): 6-digit code, QR link, 15 minutes; status pending; cancel', async () => {
      const ana = env.orgUser('ana');
      const r = await env.tx('app_lender', (tx) => env.service.createRequest(tx, ana, {
        mode: 'assisted', applicationRef: 'PA-2026-000200', branchId: PERSONAS.orgs.bancoa.branches['16JUL'].id as Uuid,
        items: [{ scope: 'identity:verified', selected: true }, { scope: 'business:self_reported', selected: true }],
      }), { lenderUser: 'ana' });
      expect(r.code).toMatch(/^\d{6}$/);
      expect(r.qrUrl).toContain(r.requestId);
      expect(r.expiresAt.getTime() - env.clock.now().getTime()).toBeLessThanOrEqual(15 * 60_000);
      expect(r.expiresAt.getTime()).toBeGreaterThan(env.clock.now().getTime());
      expect((await env.tx('app_lender', (tx) => env.service.getRequestStatus(tx, r.requestId), { lenderUser: 'ana' })).status).toBe('pending');
      await env.tx('app_lender', (tx) => env.service.cancelRequest(tx, r.requestId), { lenderUser: 'ana' });
      expect((await env.tx('app_lender', (tx) => env.service.getRequestStatus(tx, r.requestId), { lenderUser: 'ana' })).status).toBe('cancelled');
      await expect(env.tx('app_borrower', (tx) => env.service.createRequest(tx, ana, { mode: 'remote', applicationRef: 'PA-2026-000201', branchId: null, items: [] }),
        { borrower: 'juana' })).rejects.toThrow();
    });

    it('pauseAll (app_system) ends every effective consent of the borrower at once (runs last)', async () => {
      const n = await env.tx('app_system', (tx) => env.service.pauseAll(tx, J));
      expect(n).toBeGreaterThanOrEqual(1);
      expect(await env.tx('app_system', (tx) => env.service.getEffective(tx, env.refs.consentId('juana')))).toBeNull();
      expect(await env.tx('app_system', (tx) => env.service.revokeAllForDeletion(tx, J))).toBe(0);
    });
  });
}
