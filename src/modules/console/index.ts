// Stub manifest (§2.3, §24.1): written by the foundation; ownership transfers to module 'console' at Phase B start.
import type { ModuleManifest } from '../../contracts/module.ts';

export const manifest: ModuleManifest = {
  key: 'console',
  title: 'Staff console, access control, alerts, incidents, governance',
  specRefs: ['§1.4 G', '§1.4 H', 'F9', 'F10', 'NN-5'],
  routes: {},
};
