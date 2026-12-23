// The shared IdentityService contract suite (§20.10) against the real implementation. The lender read needs an
// effective consent of Juana to Banco A: it is granted here through the real consent_append_grant fixture, because
// the consent module (which seeds it in the full platform) is not loaded in this test.
import { runContract } from '../../../../test/harness/contracts/identity.contract.ts';
import { createTestPlatform } from '../../../../test/harness/createTestPlatform.ts';
import { grantConsent, type TestPlane } from '../../../../test/harness/index.ts';

runContract(async () => {
  const t = await createTestPlatform({ modules: ['onboarding'], fakes: 'others', listeners: [] });
  await t.asBorrower('juana');                       // the seed made her first device: this browser's device cools off 24 h
  t.clock.advance('25h');
  const juana = await t.asBorrower('juana');
  await grantConsent(t.planes[0] as TestPlane, { borrowerId: juana.borrowerId, deviceId: juana.deviceId, sessionId: juana.sessionId, deviceHash: Buffer.alloc(0) },
    { scopes: ['identity:verified', 'income:verified'], applicationRef: 'PA-2026-000123' });
  return t.contractEnv('identity');
});
