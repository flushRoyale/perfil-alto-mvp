// Stub manifest (§2.3, §24.1): written by the foundation; ownership transfers to module 'lender' at Phase B start.
import type { ModuleManifest } from '../../contracts/module.ts';

export const manifest: ModuleManifest = {
  key: 'lender',
  title: 'Lender API v0, portal, decisions, repayments, referrals',
  specRefs: ['§1.4 E', '§2.8', 'F6', 'F7'],
  routes: {},
};
