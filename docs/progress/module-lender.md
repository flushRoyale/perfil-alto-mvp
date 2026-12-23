# Module lender — progress (MVP scope, DESIGN §27)

Status: portal + underwriting DONE (2026-12-23); credit memo: see the next PR.

## Built
- `lender.open_application` (consent.granted → borrower-initiated application, pilot branch), inbox without personal
  data, applicant page through `withApplicationConsent` (one access event with all scopes before any read).
- Underwriting engine (`underwriting/engine.ts`, pure, integer centavos): normal month (median of the 6 newest
  non-shock months), income statement and cash flow per month, simple balance sheet (business assets; savings never
  shared), DSCR, debt-to-income, CV, seasonality, blockade impact, stress test (sales −20 %), capacity at the policy
  minimums, collateral with haircuts, payment history from the lender's own core-banking extract, recommendation
  rules + suggested reason code, the list of assumptions used. Policy thresholds in `underwriting/policy.ts`
  (overridable by `config.modules.lender.policy`).
- Dashboard on the applicant page (Spanish): recommendation, ratio table vs policy, terms form (GET, nothing stored),
  normal month, stress, monthly statements, balance sheet, collateral, seasonality, history, assumptions.
- Dev-only portal sign-in (devtools `/m/lender/entrar`).
- Seed: Banco A core-banking history (Juana 12 on time + paid off; Mario 10 reports, 2 late).

## Tests
`engine.test.ts` (10 golden vectors worked by hand), `portal.test.ts` (6), `underwriting.test.ts` (6, the core story
end to end: Juana shares live → approve, DSCR 1,98, Bs 916,80; Bs 20 000 → reduced Bs 14.500; Mario declined; Pedro
needs information; RLS on the lender's own history; Juana's access log).

## Not built
Decision recording (see deviations), API v0 routes, repayments upload, referrals, pilot dashboard, exports, lender CLI,
mock Banco A receiver.
