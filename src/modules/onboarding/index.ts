// Module onboarding (MVP scope, see docs/progress/module-onboarding.md): borrower login pages (known device, new device),
// IdentityService, the 'identity' scoped-data provider and the persona seed. Signup, KYC capture, liveness, duplicates,
// recovery and the gremio promoter view are designed (DESIGN §12) but not built in this MVP.
import type { ModuleManifest } from '../../contracts/module.ts';
import { identityProvider } from './providers/identity.tsx';
import { loginRoutes } from './routes/login.tsx';
import { seedOnboarding } from './seed.ts';
import { IDENTITY_LENDER_READ, createIdentityService } from './services/identity.ts';

export const manifest: ModuleManifest = {
  key: 'onboarding',
  title: 'Login and identity (MVP scope)',
  specRefs: ['§1.4 A', '§1.4 B', 'F1', 'NN-4'],
  routes: { web: loginRoutes },
  services: { identity: createIdentityService },
  scopedDataProviders: [identityProvider],
  auditActions: [
    { action: IDENTITY_LENDER_READ, category: 'data_access', visibleToBorrower: true, requires: ['subject', 'consent_id', 'data_scopes', 'purpose_code'], detailKeys: [] },
  ],
  seed: seedOnboarding,
};
