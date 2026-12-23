// Module lender (MVP scope, DESIGN §27): the portal inbox and applicant page (every read through withApplicationConsent,
// logged before reading), the consent.granted handler that opens applications, and the dev-only portal sign-in.
// The underwriting dashboard and the PDF credit memo plug into the applicant page.
import type { ModuleManifest } from '../../contracts/module.ts';
import { DEV_SIGN_IN_ACTION, lenderDevtools } from './devtools.tsx';
import { openApplication } from './handlers.ts';
import { APPLICANT_VIEW, portalRoutes } from './routes/portal.tsx';

export const manifest: ModuleManifest = {
  key: 'lender',
  title: 'Lender portal: applications, underwriting and credit memo (MVP scope)',
  specRefs: ['§1.4 E', 'F6', '§9', '§27'],
  routes: { partner: (r, ctx) => portalRoutes(r, ctx) },
  eventHandlers: [openApplication],
  auditActions: [
    { action: APPLICANT_VIEW, category: 'data_access', visibleToBorrower: true, requires: ['subject', 'consent_id', 'data_scopes', 'purpose_code', 'resource'], detailKeys: [] },
    { action: DEV_SIGN_IN_ACTION, category: 'auth', visibleToBorrower: false, requires: ['resource'], detailKeys: ['app'] },
  ],
  devtools: lenderDevtools,
};
