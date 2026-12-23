// Module consent (MVP scope, DESIGN §27.2): share with Banco A (borrower-initiated draft → PIN + code step-up → ledger
// grant + signed receipt), Mis permisos (list, detail, revoke with the PIN only), receipts, ConsentService (read
// methods + system revocations), home cards, CONSENT_GRANTED / CONSENT_REVOKED. Assisted requests, share codes,
// children, coercion signals, expiry jobs and the ASFI archive are postponed.
import type { AuditActionDef, ModuleManifest } from '../../contracts/module.ts';
import { CONSENT_HOME_CARDS } from './homeCards.tsx';
import { consentRoutes } from './routes/consents.tsx';
import { shareRoutes } from './routes/share.tsx';
import { seedConsent } from './seed.ts';
import { createConsentService } from './services/consent.ts';
import { CONSENT_TEMPLATES } from './templates.ts';

const action = (name: AuditActionDef['action']): AuditActionDef => ({
  action: name, category: 'consent', visibleToBorrower: false, requires: ['subject', 'consent_id', 'purpose_code'], detailKeys: ['receipt_code'],
});

export const manifest: ModuleManifest = {
  key: 'consent',
  title: 'Consent: share with a lender, PIN confirmation, receipts, revoke (MVP scope)',
  specRefs: ['§1.4 D', 'F4', 'F5', 'NN-1', 'NN-8'],
  routes: { web: (r, ctx) => { shareRoutes(r, ctx); consentRoutes(r, ctx); } },
  services: { consent: createConsentService },
  homeCards: CONSENT_HOME_CARDS,
  notificationTemplates: CONSENT_TEMPLATES,
  seed: seedConsent,
  auditActions: [action('consent.granted'), action('consent.revoked'), action('consent.expired'), action('consent.completed')],
};
