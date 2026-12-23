# Module consent — progress (MVP scope, DESIGN §27)

Status: consent DONE for the MVP scope (2026-12-23). `npm run test:module -- consent` green (10 tests).
Selfservice: DONE for the MVP scope (2026-12-23). `npm run test:module -- selfservice` green (6 tests).

## Built (selfservice)
- Public home `/` (what it is, login, "datos sintéticos", link to the lender portal).
- Borrower home `/s/inicio`, composed from every module's home cards (slot order): consent (share / active permissions
  with "Cancelar"), profile completeness, the newest access-log line; the new-phone cooling-off notice with its time.
- Mis datos `/s/mis-datos`; access log `/s/mis-datos/accesos` (AccessLogService, grouped by day) with the
  near-real-time feed `/s/mis-datos/accesos/nuevos?despues=<seq>` (plain-text lines; poll.js shows the message,
  an "Actualizar" link works without JS).

## Not built (selfservice)
Public information pages, legal pages, download (export v1), deletion and its executor, devices / phone / PIN pages,
rebuild track, complaints.

## Built (consent)
- Share with Banco A, borrower-initiated (`/s/compartir` → draft with a new `PA-YYYY-NNNNNN` → review screen →
  `/s/confirmar` PIN + code → "Compartir ahora" → `/s/compartir/listo/:code`). Optional boxes re-hash the draft;
  a proof for an old hash is never used. Cooling-off, staff-marked and on-hold devices are blocked with the §10.6 copy.
- Ledger: the exact §7.2 record through `consent_append_grant` / `consent_append_revoke` / `consent_append_system`,
  signed receipts (Ed25519 ledger key, `receipt_append`), `consent.*` events, webhooks (the device-compromise path
  is reported as `borrower_request`), CONSENT_GRANTED / CONSENT_REVOKED notifications, audit actions.
- Mis permisos: list, detail with receipts, revoke with the PIN only, receipt page. Home cards (slots 1 and 2).
- ConsentService: getEffective, listForBorrower, hasEffectiveChild, revokeAllForDeletion, pauseAll, applyConsentBlock.
- Legal text `consent_loan_evaluation` 1.0.0 (BORRADOR, `approved_ref: null`, pending counsel).
- Seed: Mario and Pedro already shared with Banco A (same states as the live flow), so the lender inbox has applicants.

## Not built
Assisted / remote requests and share codes (ConsentService request methods throw `ConsentRequestsPostponed`),
children (repayment reporting, rebuild referral), coercion signals and "Reportar abuso", comprehension check,
expiry and integrity jobs, ASFI archive and `receipt:verify` CLI, DATA_ACCESSED notices.
The shared ConsentService contract suite is not run (it expects Juana's seeded assisted consent PA-2026-000123).
