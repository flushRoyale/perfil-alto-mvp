// Stub manifest (§2.3, §24.1): written by the foundation; ownership transfers to module 'consent' at Phase B start.
import type { ModuleManifest } from '../../contracts/module.ts';

export const manifest: ModuleManifest = {
  key: 'consent',
  title: 'Consent ledger, sharing, revocation, receipts, assisted handshake',
  specRefs: ['§1.4 D', 'F4', 'F5', 'NN-1', 'NN-8'],
  routes: {},
};
