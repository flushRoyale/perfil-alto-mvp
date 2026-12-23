// The contract suites (§20.10), one per cross-module service. Phase A: test/foundation/fakes.test.ts runs each one
// against its fake. Phase B: the owner runs the same suite against its real implementation, e.g.
//   import { runContract } from '../../../../test/harness/contracts/consent.contract.ts';
//   runContract(async () => (await createTestPlatform({ modules: ['consent'], fakes: 'others' })).contractEnv('consent'));
import type { Services } from '../../../src/contracts/services.ts';
import type { MakeContractEnv } from './env.ts';
import { runContract as ceiling } from './ceiling.contract.ts';
import { runContract as certificates } from './certificates.contract.ts';
import { runContract as complaints } from './complaints.contract.ts';
import { runContract as consent } from './consent.contract.ts';
import { runContract as documents } from './documents.contract.ts';
import { runContract as identity } from './identity.contract.ts';
import { runContract as lender } from './lender.contract.ts';
import { runContract as profile } from './profile.contract.ts';
import { runContract as shareCodes } from './shareCodes.contract.ts';
import { runContract as support } from './support.contract.ts';

export * from './env.ts';
export { fakeContractEnv, personaBorrowerCtx } from './fakeEnv.ts';

export const CONTRACTS: { readonly [K in keyof Services]: (make: MakeContractEnv<Services[K]>) => void } = {
  identity, documents, profile, consent, shareCodes, certificates, ceiling, lender, support, complaints,
};
