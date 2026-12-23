# Module profile — progress (MVP scope, DESIGN §27)

Status: DONE for the MVP scope (2026-12-23). `npm run test:module -- profile` green (17 tests).

## Built
- `income-summary-v1` (`summary.ts`, pure): 6 newest non-blockade months, median / mean / best / worst / CV, tier mix.
- `ProfileService` (real): income summary, ceiling inputs (app_system), completeness, tier downgrade / lift.
- Scoped-data providers `income`, `obligations` (`{ items, monthly_total_centavos }`), `essentials`, `business`
  (+ declared business costs and the business assets of the new `profile_assets` table). RLS enforces the tier rule
  row by row; savings are never visible to lenders (no savings scope).
- Borrower pages `/s/perfil` and `/s/perfil/ingresos` (read-only).
- Seed: Banco A pull (12 verified months Oct 2025 – Sep 2026, May–June blockade flagged) for Juana, Mario, Pedro;
  Mario's verified Banco A loan; declared costs, savings, household expenses (benchmark check), debts and assets
  written as the borrower; income summaries. Idempotent.

## Tests
`summary.test.ts` (vectors: Juana Bs 13 400, Mario Bs 5 000, Pedro Bs 11 050), `service.test.ts` (service, seed
idempotence, pages), `providers.test.ts` (sections and tiers, no access event ⇒ nothing, unconsented scopes absent,
portal rendering). The shared ProfileService contract suite is not run: its Rosa case needs the documents module.

## Not built
Profile wizard and edits, corrections, Banco A pull authorization flow and refresh job, statement upgrades,
round-trip / conflict detection, home card, support panel, dataRights contributor.
