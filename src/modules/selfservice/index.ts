// Stub manifest (§2.3, §24.1): written by the foundation; ownership transfers to module 'selfservice' at Phase B start.
import type { ModuleManifest } from '../../contracts/module.ts';

export const manifest: ModuleManifest = {
  key: 'selfservice',
  title: 'Home, Mis datos, rights, rebuild, complaints intake, public site',
  specRefs: ['F5', 'F8', 'F10', '§2.6'],
  routes: {},
};
