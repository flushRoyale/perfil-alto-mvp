// Contract environment over the fakes (Phase A, §20.10): transactions are fakeTx(role); request contexts are built like
// the session layers build them; refs are the fixed ids of the fakes' persona seed.
import { FAKE_REFS, createFakeServices, fakeTx, type FakeServices } from '../../../src/contracts/fakes/index.ts';
import type { BorrowerCtx } from '../../../src/contracts/http.ts';
import { PERSONAS, type BorrowerPersonaKey } from '../../../src/contracts/personas.ts';
import type { BorrowerId, Uuid } from '../../../src/contracts/primitives.ts';
import type { Services } from '../../../src/contracts/services.ts';
import { FakeClock } from '../clock.ts';
import { orgUser } from '../org.ts';
import type { ContractEnv } from './env.ts';

/** BorrowerCtx of a persona (synthetic session/device ids; claims as the borrower session layer builds them). */
export function personaBorrowerCtx(p: BorrowerPersonaKey, now: Date): BorrowerCtx {
  const b = PERSONAS.borrowers[p];
  const tail = b.id.slice(-12);                              // persona ids end in their index
  const sessionId = `0192f0ab-0000-7000-8000-${tail}` as Uuid;
  const deviceId = `0192f0ac-0000-7000-8000-${tail}` as Uuid;
  return {
    borrowerId: b.id as BorrowerId, sessionId, deviceId, status: 'active', onboardingStep: 'done', kycStatus: 'verified',
    device: { status: 'trusted', firstDevice: true, consentCapableAt: new Date(now.getTime() - 86_400_000), staffMarked: false },
    consentHoldUntil: null, authMethod: 'pin', phoneHint: `***${b.phone.slice(-2)}`, isSynthetic: true,
    claims: (extra = {}) => ({ request_id: 'req_contract', borrower_id: b.id, session_id: sessionId, device_id: deviceId, actor_type: 'borrower', ...extra }),
  };
}

export function fakeContractEnv<K extends keyof Services>(key: K, o: { clock?: FakeClock; fakes?: FakeServices } = {}): ContractEnv<Services[K]> & { fakes: FakeServices; clock: FakeClock } {
  const clock = o.clock ?? new FakeClock('2026-10-12T14:00:00.000Z');
  const fakes = o.fakes ?? createFakeServices({ seed: 'personas', clock });
  let uploads = 0;
  return {
    service: fakes[key], fakes, isFake: true, clock, refs: FAKE_REFS,
    tx: async (role, fn) => fn(fakeTx(role)),
    borrowerCtx: async (p) => personaBorrowerCtx(p, clock.now()),
    orgUser: (p) => orgUser(p, { freshAt: clock.now() }),
    newUpload: async () => `0192f1e0-0000-7000-8000-${String(++uploads).padStart(12, '0')}` as Uuid,
  };
}
