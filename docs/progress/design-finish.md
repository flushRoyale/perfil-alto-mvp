# design-finish progress
- [x] 1. DESIGN.md = cat parts 01-05; H1 retitled
- [x] 2. read spec + DESIGN 0-10 + buildability 1-5 (DONE reading); grafts/fixes (apply each, tick):
  Fixes: [x]F1 access_logged SECURITY DEFINER  [x]F2 alerts partial unique idx  [x]F3 org_users.offboard_requested_at
         [x]F4 org_sessions.fresh_assertion_at  [x]F5 bo-b hmac.session key  [x]F6 grants: infra/outbox rows + enqueue fns
         [x]F7 deletion executor phone_enc/order  [x]F8 webhook_outbox consent_id/consent_seq
  Fixes2 (found on re-read, session 2): [x]F9 income_summaries tier map  [x]F10 settings kinds role_grant/officer_scope  [x]F11 roles ref 6.6
         [x]F12 abuse revoke session-only  [x]F13 Pausar todo=device_compromise  [x]F14 assumptions AS1-AS12  [x]F15 Rosa median 16.750 + 9.4 reasons line
         [x]F16 loan_applications I for app_system  [x]F17 statement_parses.result_enc  [x]F18 doc gate on obligations  [x]F19 certificates.public_summary  [x]F20 certificates status shredded  [x]F21 8.3 reasons  [x]F22 share_codes I sys  [x]F23 /entrar/pausar route  [x]F24 13.4 tx2 app_system  [x]F25 share_codes.code_enc + 11.9 counterparty_hmac  [x]F26 forbidden-attr regex lat/lng (template_id false hit)  [x]F27 10.1 routes: /s/compartir/bancoa, descargar/:token, registro/estado; notify.verifyInbound
  Grafts: [x]G1 policy-matrix source+test  [x]G2 argon2 associatedData+outside tx  [x]G3 device cooling-off CHECK
          [x]G4 step-up used CHECK + token TTL CHECK  [x]G5 review one-open idx  [x]G6 static scans (new PGlite, Math.random) + tx watchdog + .npmrc
          [x]G7 adapter timeouts/circuit breaker  [x]G8 NN03 extra asserts  [x]G9 evidence PII reject + WORM repayment files
          [x]G10 config/vault key-material refusal  [x]G11 emergency grant post-review + access review no-self  [x]G12 dev HSTS max-age=300
- [x] 3. sections 11-26 (tick each): [x]11 [x]12 [x]13 [x]14 [x]15 [x]16 [x]17 [x]18 [x]19 [x]20 [x]21 [x]22 [x]23 [x]24 [x]25 [x]26
- [x] 4. workplan.json
- [x] 5. self-check refs (section refs, tables, routes, alerts, events, templates, contracts; §20 contracts typecheck clean with tsc 7.0.2 strict in scratchpad)
Notes: required subsections: 13.6 verify, 14.6 reason codes(+rebuild map), 14.8 DS5630, 15.1 perm matrix(+SoD), 15.2 console routes, 15.6 access review, 17.3 guard, 18.1 taxonomy, 20.1 ModuleManifest(module.ts), 22.1 deps; forensic check codes F01-F14 (F12 = cross-borrower dup doc); alerts A01-A30 (A01 lender 10x, A02 exports, A03 new admin, A05-b UA change, A06 concurrent geo, A07 consent dev velocity, A08 signup velocity, A09 OTP breaker, A12 access after end, A14 webhook dead, A17 abuse, A18 officer pattern, A20 lender auth/IP, A22 KEK age, A24 access review, A26 complaint SLA, A27 offboarding, A28 coverage, A29 staff device, A30 cooling-off attempts). Ceiling = calc/ceiling2.mjs (Juana C=940, 12m 10200; Rosa 470; Mario 0).

PAUSED by orchestrator 2026-10-12 18:22 (user closing laptop). Verified by diff against the concatenated parts: fixes F1-F8 are ALL applied in DESIGN.md (do not re-apply). Resume at graft G1, then sections 11-26.
Backup of salvaged drafts (survives reboot): /Users/jhon/Desktop/vibeapptest/docs/progress/drafts (parts/, calc/ceiling*.mjs, candidate-buildability.md)

RESUMED session 2 (2026-10-12 ~20:20): re-read spec + DESIGN 0-10 + buildability grafts done. G12 = dev HSTS max-age=300.
Versions (npm --before=2026-09-28): @signpdf/* 3.3.0, unpdf 1.8.1, @types/node 24.19.0 (24.19.2 is too new: published 2026-10-09), @types/node-forge 1.3.14, @types/qrcode 1.5.6
Ceiling int check (scratch calc/int.mjs): Juana C=94000c amt12=1020000 (cf costs 168000, refOnly 96000, noSav 89000); Rosa C=47000 amt12=510000 (cf noInf 102000, allVer 96000, lam0 85000, refOnly 82000, declEss 81000); Mario 0. F21 = 8.3 reasons JSON +COSTOS/AHORROS.
Self-check: fixed §0.1 ref; added review_queues_for + reporting_authorized to §4.2; my_repayments view in §4.6
Self-check: 4.6 rows added (comprehension_checks, pilot_baselines, portal_exports, staff_device_markers, ref tables explicit); allowlists onboarding/selfservice; FakeRoleError
Self-check: 15.2 ReviewHandler.apply; 2.1 platform dirs; 2.2 module layout cli/+feature dirs; F28 1.2 mario client; F29 1.2 minor scenario
Self-check: FraudFlagService.resolve + producer foundation; emergency borrower_ids cardinality CHECK
DONE 2026-10-12 21:49: all steps complete. DESIGN.md sections 0-26 + workplan.json written.
