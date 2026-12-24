// Module lender (MVP scope, DESIGN §27): the portal inbox and applicant page (every read through withApplicationConsent,
// logged before reading), the consent.granted handler that opens applications, and the dev-only portal sign-in.
// The underwriting dashboard and the PDF credit memo plug into the applicant page.
import type { ModuleManifest } from '../../contracts/module.ts';
import { DEV_SIGN_IN_ACTION, lenderDevtools } from './devtools.tsx';
import { openApplication } from './handlers.ts';
import { APPLICANT_VIEW, portalRoutes } from './routes/portal.tsx';
import { MEMO_DOWNLOAD, memoRoutes } from './memo/route.tsx';
import { portfolioRoutes } from './portfolio/route.tsx';
import { seedLender } from './seed.ts';
import { analysisFor } from './underwriting/index.ts';
import { UnderwritingDashboard } from './underwriting/view.tsx';
import { href, ROUTES } from '../../contracts/routes.ts';

export const manifest: ModuleManifest = {
  key: 'lender',
  title: 'Lender portal: applications, underwriting and credit memo (MVP scope)',
  specRefs: ['§1.4 E', 'F6', '§9', '§27'],
  routes: {
    partner: (r, ctx) => {
      portalRoutes(r, ctx, async (c, a, sections) => {
        const { analysis, policy } = await analysisFor(ctx, a, sections, c.req.query());
        const q = new URLSearchParams(Object.entries(c.req.query()).filter(([k]) => ['monto', 'plazo', 'tasa'].includes(k))).toString();
        const memo = href(ROUTES.partner.applicantMemo, { applicationId: a.applicationId });
        return UnderwritingDashboard({ a: analysis, policy, formAction: href(ROUTES.partner.applicant, { applicationId: a.applicationId }), memoHref: q ? `${memo}?${q}` : memo });
      });
      memoRoutes(r, ctx);
      portfolioRoutes(r, ctx);
    },
  },
  eventHandlers: [openApplication],
  auditActions: [
    { action: APPLICANT_VIEW, category: 'data_access', visibleToBorrower: true, requires: ['subject', 'consent_id', 'data_scopes', 'purpose_code', 'resource'], detailKeys: [] },
    { action: MEMO_DOWNLOAD, category: 'data_access', visibleToBorrower: true, requires: ['subject', 'consent_id', 'data_scopes', 'purpose_code', 'resource'], detailKeys: [],
      borrowerTextEs: '{actor} descargó un informe de crédito con {scopes} · {when} · Para: {purpose}' },
    { action: DEV_SIGN_IN_ACTION, category: 'auth', visibleToBorrower: false, requires: ['resource'], detailKeys: ['app'] },
  ],
  seed: seedLender,
  devtools: lenderDevtools,
};
