// Module profile (MVP scope, DESIGN §27.2): ProfileService, the scoped-data providers income / obligations / essentials /
// business (+ business assets), the read-only borrower pages /s/perfil and /s/perfil/ingresos, and the persona seed
// (Banco A pull + declared data). The profile wizard, corrections, statement upgrades and fraud signals are postponed.
import type { ModuleManifest } from '../../contracts/module.ts';
import { PROFILE_PROVIDERS } from './providers.tsx';
import { profileRoutes } from './routes.tsx';
import { seedProfile } from './seed.ts';
import { createProfileService } from './services/profile.ts';

export const manifest: ModuleManifest = {
  key: 'profile',
  title: 'Profile: income, debts, household expenses, business and assets (MVP scope)',
  specRefs: ['F2', '§2.3', '§8.3', '§27.3'],
  routes: { web: profileRoutes },
  services: { profile: createProfileService },
  scopedDataProviders: [...PROFILE_PROVIDERS],
  seed: seedProfile,
};
