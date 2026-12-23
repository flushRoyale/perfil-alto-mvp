// Stub manifest (§2.3, §24.1): written by the foundation; ownership transfers to module 'onboarding' at Phase B start.
import type { ModuleManifest } from '../../contracts/module.ts';

export const manifest: ModuleManifest = {
  key: 'onboarding',
  title: 'Signup, login, recovery, identity verification, promoter view',
  specRefs: ['§1.4 A', '§1.4 B', 'F1', 'NN-4', 'NN-7'],
  routes: {},
};
