// Stub manifest (§2.3, §24.1): written by the foundation; ownership transfers to module 'documents' at Phase B start.
import type { ModuleManifest } from '../../contracts/module.ts';

export const manifest: ModuleManifest = {
  key: 'documents',
  title: 'Upload pipeline, forensics, statement parsing',
  specRefs: ['§1.4 F', 'F2', 'NN-9'],
  routes: {},
};
