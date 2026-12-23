# foundation A4 - shared engines, UI kit + PWA, fakes, tools, harness, docs, Phase A acceptance (progress)

Resume rule: continue from the first unticked item; never redo ticked items. Keep the build green between items
(`npm run typecheck` 0 errors, `npm test` passing). Baseline at start: 46 files / 346 tests green (15 s).

## Checklist
- [x] 0. Read design sections (§2.3, §3.1, §3.5-3.6, §10, §15, §16.1, §20, §21, §22, §23, §24.1) + A1-A3 progress + code
- [x] 1. alerts/: AlertService (control alerts dedupe, SIEM JSONL sink, on-call ALERT_EMAIL), rule runner (alert_rule_state, thresholds), drill harness (+ alerts.test.ts)
- [x] 2. settings/: SettingsService (runtime_settings, two-person change requests, permissions per kind, fresh assertion, onApplied; org_user.role_grant → createInvite) (+ tests)
- [x] 3. reference/ + legal/: ReferenceDataService (content/reference loader at boot, grantees/branches/gremios, benchmarks, shocks, business days) + LegalTextService (content/legal loader) (+ tests)
- [x] 4. gates/: GatesService (evaluate + auto-checks G07/G08/G09/NN01-NN12/NN11, addEvidence with PII scan → WORM evidence, approve two-person) (+ tests)
- [x] 5. reviews/: ReviewService (open/get), take/release/decide engine, two-person orchestration, FraudFlagService (+ tests)
- [x] 6. uploads/: resumable protocol routes (/s/subidas*), per-chunk encryption, sniffing, UploadService (+ uploads.test.ts)
- [x] 7. lender-access/ (withApplicationConsent, provider orchestrator) + dataRights registry + platform.system() allowlist (+ tests)
- [x] 8. createPlatform (src/platform/assembly/createPlatform.tsx): PlatformServices + ModuleContext + services registry (real/fakes) + scheduler/dispatchers + edge mounting + full manifest validation + DB-backed refusals; main.ts final (listeners + scheduler + boot warning)
  - [x] 8a. assembly/{createPlatform.tsx, manifests.ts (full validation), services.ts (registry, ServiceUnavailableError), refusals.ts (pilotRefusals, release manifest)}
  - [x] 8b. devtools module src/platform/devtools/index.tsx (pages of item 13; edge uses devtoolsSession + devtoolsHome); OffsetClock in clock/; HttpApp.csrf exposed
  - [x] 8c. main.ts final (objects per plane, createPlatform, PilotRefusalError, listeners, scheduler, unservedRoutesWarning) — boot.test.ts green
  - [x] 8d. test/foundation/platform.test.ts (15 tests: listeners, unserved routes, services, contexts, seed, clients, jobs, devtools, refusals)
- [x] 9. ui/ kit (layouts, components, nav, mask, Sprite) + foundation pages on LayoutFor (org /entrar, /invitacion, /salir, step-up, borrower /salir, error pages) + test/foundation/ui.test.tsx (10)
- [x] 10. static/** (app.css 2.9 KB gz, icons.svg, js/{swreg,webauthn,speak,poll,upload}.js, sw.js template, manifest.webmanifest, icons/{192,512}.png + icon.svg) + pwa/ routes (/offline, /manifest.webmanifest, /sw.js, /static/*, /.well-known/*) + test/foundation/sw.test.ts (9)
- [x] 11. contracts fakes (src/contracts/fakes/{kernel,index,<10>.fake}.ts) + test/harness/contracts/{env,fakeEnv,index,<10>.contract}.ts + test/foundation/fakes.test.ts (42 tests)
- [x] 12. harness final: test/harness/createTestPlatform.ts (+ asBorrower/asOrgUser/apiClient/runJobs/drainEvents/contractEnv), pageWeight.ts, assertions.ts (expectNoPII, expectAudit, expectProblem); tools/seed.ts seedPlatform (used by the harness)
- [x] 13. devtools pages (outbox, reloj, personas, kyc, webhooks, trabajos, /m/:key/* via devtoolsBuilder) — src/platform/devtools/index.tsx
- [x] 14. tools: setup, seed, gates, keys-rotate, backup, static-checks, secrets-scan, release-manifest, docs-inventory, alerts-drill (+ static-checks / secrets-scan / boot-refusal suites)
  - [x] 14a. static-checks.ts (20 rules incl. forge_verify mitigation; moved unsafeAdmin users to src/platform/db/{demoTamper,inspect}.ts) + test; secrets-scan.ts + test; seed.ts (seedPlatform)
  - [x] 14b. audit-check.ts + docs/security/audit-exceptions.json (2 exceptions) + package.json `check` uses it + test
  - [x] 14c. setup (vault+backup KEK+README+dev PDF signer p12, dev PKI, boot, seed), gates, backup, keys-rotate, release-manifest
    (+ verifyReleaseManifest in pilot refusals), docs-inventory (docs/privacy/data-inventory.md generated), alerts-drill (+ recordDrillEvidence G09);
    boot holds var/data/platform.lock (one process per VAR_DIR); audit-verify --demo-tamper now tampers the first plane with records
  - [x] 14d. tools.test.ts (8: setup + idempotent rerun, gates NO-GO, backup+restore G07, drill G09, release verify, KEK rotation, lock, audit-verify/tamper) + boot.test manifest refusal
- [x] 15. HTTP→HTTPS redirect listener (staging/pilot): listeners.startRedirectListener, config ports.httpRedirect (80), edge.listen; edge-listeners test
- [x] 16. docs: CONVENTIONS.md final (§9.2, §25-§33 + stale A4 notes fixed), architecture.md, security/{key-management,threat-model,asvs-mapping}.md, privacy/data-inventory.md (generated), README.md, security/audit-exceptions.json
- [x] 17. Acceptance (2026-10-13): `npm run typecheck` 0 errors; `npm test` 60 files / 479 tests green (unit 471 + tools 8);
  `npm run setup && npm run dev` boots web :3000, partner :3100, console 127.0.0.1:3200, api :8443 (mTLS: no cert refused in the
  handshake, Banco A cert 200), devtools :3900 with the 8 stubs; the boot warning lists 160 unserved route constants; SIGINT stops
  cleanly; `npm run gates` prints NO-GO with all 23 rows (exit 1); `npm run audit:verify` passes on the fresh setup and fails at the
  tampered seq after `--demo-tamper` (run on a copy of var/); `npm run check` (incl. static-checks, secrets-scan, audit-check) exit 0.
  var/ holds a fresh dev setup (setup --reset after the last grants change; invite links in var/seed/invite-links.json).
- [x] 18. Final summary + deviations (docs/progress/design-deviations.md, A4 lines)

## Decisions
- AlertService.raise inside an open control tx is deferred (runDetached, waits for the PGlite mutex); flush() awaits. Subjects/dedupe keys: ids/codes only (AlertInputError). New or escalated high/critical → ALERT_EMAIL to active platform security officers (+ compliance for A17/A18/A24/A26/A28) + audit security.alert.raised (control).
- Rule runner: alert_rule_state.cursor = { <plane>: { cursor, last_run_at } }; thresholds = defaults ⊕ runtime setting alert.<code>.<name>.
- Settings: all writes as ctl_system; built-in appliers alert.threshold (runtime_settings[target_ref]), ops.mode, lender.exports_enabled / lender.officer_scope (orgs.settings); other kinds via onApplied handlers; approval needs fresh assertion ≤ 5 min; security_officer role grants need the security owner.
- Review resolution = one app_system tx (item update + review_actions + audit + handler.apply + review.resolved); first adverse decision / disagreement as app_staff. staff.review.view actor label 'Personal de Perfil Alto (revisión de …)', scopes per queue (QUEUE_SCOPES).
- Fraud flags: one open flag per (borrower, code) — re-raise updates evidence and escalates severity; review item (queue fraud, priority by severity) when severity ≥ medium unless openReview=false.
- Legal content: content/legal/<kind-with-dashes>/<version>.es.md with front matter (version, effective_from, title, change_summary, approved_ref, summary JSON, audio_es_ref, audio_ay_ref); a changed published version is a boot error.
- Uploads: HEAD /s/subidas/:id is served by a GET route (Hono answers HEAD with GET handlers); per-upload DEK sealed ENC(b) in upload_dek_wrapped; chunk AAD pa1chunk|plane|id|index|offset|len; ≤ 3 open sessions, 30 sessions/day (brw: bucket); sniffed type must equal the declared type.
- withApplicationConsent: officer_scope read from control orgs.settings (ctl_org, own org) else config.defaults.officerScope; actor label 'Banco A · Ana P. · Agencia 16 de Julio'.
- Gate evidence convention: a test_run evidence row with note IS NULL = passed (restore test, alerts drill).
- createTestPlatform: modules outside `modules` are stub manifests (never imported); fakes for services of inactive owners;
  persona borrowers are created on demand (same rows as signup, PIN = DEV_PIN, test Argon2 profile) and sessions are minted
  directly (cookies __Host-pa_dev/__Host-pa_sid) because the login pages belong to onboarding; org users go through the real
  invite + passkey flow; launchMode 'pilot' relabels the config only (DB keeps the fake clock); objects in a temp dir.
- Seed: org users are `invited` with fixed persona ids; invite acceptance activates that row (auth/org fix); invite links
  from the e-mail outbox → var/seed/invite-links.json (devtools /personas); Banco A keys → var/mock-bancoa/keys/.
- Alert rules A06/A10/A11/A27 are console-owned and A23 lender-owned (§24.2); the foundation ships the rule runner the
  `console.alert_rules` job calls, not the rules (the A3 leftover is resolved by ownership).

## Key files
- src/platform/alerts/{catalog,siem,service,rules,drill,index}.ts (createAlertService, createAlertRuleRunner, runAlertsDrill, alertRuleRunner(platform))
- src/platform/settings/service.ts (createSettingsService: get/request/approve/reject/onApplied/load/list/applyPending; SETTINGS_ROLES)
- test/harness/org.ts (insertOrgPersonas, orgUser), test/foundation/alerts.test.ts
- src/platform/reference/service.ts (loadReferenceContent, createReferenceDataService: load + sync lookups, business days), src/platform/legal/service.ts (createLegalTextService: load content/legal, current/get/history, problemsForPilot)
- src/platform/gates/{service,piiScan}.ts (createGatesService: evaluate/autoCheck/addEvidence/approve, formatGatesTable; scanForPersonalData)
- src/platform/reviews/service.ts (createReviewService → { open, get, engine: take/release/render/decide/counts }, createFraudFlagService; reviewEngine(platform))
- tests: reference-legal.test.ts, gates.test.ts, reviews.test.ts, uploads.test.ts, lender-access.test.ts
- src/platform/uploads/{sniff,service}.ts (sniff, imageDimensions, checkUpload, UPLOAD_LIMITS; createUploads → { service: PlatformUploadService, registerRoutes })
- src/platform/lender-access/service.ts (createLenderAccess, readScopedSections, PROVIDER_OWNERS, lenderActorLabel), src/platform/dataRights/index.ts, src/platform/system/index.ts (systemTxFor)

## Fixes to earlier stages' files
- tools/audit-verify.ts: --demo-tamper tampered only non-control planes; on a fresh setup BO-B has no audit rows, so it now
  tampers the first plane (BO-B, then control) that has records and says so when there is none.
- src/platform/ledger/demoTamper.ts → src/platform/db/demoTamper.ts (re-export kept) and the restore-test admin queries →
  src/platform/db/inspect.ts: unsafeAdmin is allowlisted only in src/platform/db/**, tools/**, test/harness/** (static check).
- src/platform/auth/org/index.tsx: invite acceptance activates a pre-created `invited` org_users row of the same org + e-mail
  (seeded personas keep their fixed ids, §20.9/§22.2) instead of always inserting a new user.
- test/foundation/rls-probes.test.ts: staff.review.view is now a foundation action (dropped the test's console declaration; uses `resource`).
- src/platform/http/app.ts: HttpApp exposes `csrf` (module devtools builder). src/platform/http/edge.tsx: devtools app gets a session layer
  (flow cookie `__Host-dt_flow`) + CSRF; home page from src/platform/devtools. src/platform/clock/index.ts: OffsetClock, isAdjustableClock.

## Test-run notes
- Each vitest worker holds several PGlite (WASM) DBs: vitest.config.ts caps workers at 50 % of the CPUs (VITEST_MAX_WORKERS overrides).
- test/foundation/tools.test.ts (on-disk PGlite boots in a temp VAR_DIR) peaks at ~2.7 GB in one worker; beside the parallel suite
  it pushed this 16 GB machine into a ~16 min system-wide stall, so it is its own vitest project `tools`, run by `npm test` after
  the `unit` project (`npm test` = typecheck → unit → tools). `npm test`: 60 files / 479 tests green in ~52 s.
- Fixed while testing: org e-mails were blocked by the guard backstop when a random invite token / UUID link matched it (deviation logged).

## Known issues
- (resolved) `npm run check` audit step: tools/audit-check.ts with docs/security/audit-exceptions.json (orchestrator decision).
- source-map-js exception expires 2026-10-15: the next phase must add an npm `overrides` pin source-map-js@1.2.2 (publish date
  2026-09-30 passes the 2-week rule on 2026-10-14) and remove the exception; node-forge exception expires 2026-11-13.

## LEFTOVER (for later stages)
- **Next phase, by 2026-10-15:** add an npm `overrides` pin `source-map-js@1.2.2` (published 2026-09-30, passes the 2-week rule on
  2026-10-14) and remove its exception from docs/security/audit-exceptions.json (it expires 2026-10-15 and `npm run check` then fails).
- node-forge exception (GHSA-86w9-cpqp-85rv) expires 2026-11-13 and is "pending security-owner sign-off".
- Phase B modules: replace the stub manifests; serve their ROUTES constants (boot warning, 160 today); seed persona rows with the
  fixed ids so the shared contract suites pass against the real implementations (`t.contractEnv(key)`); legal texts
  (`content/legal/...`, consent + selfservice) and ceiling params (`content/reference/ceiling-params.*`, outputs) are module-owned.
- Alert rules A06/A10/A11/A27 (console) and A23 (lender) are module-owned (§24.2); the foundation ships the rule runner.
- `npm run docs:inventory` must be re-run after any module escape-hatch migration (`-- --check` reports a stale file).

## Next step
Stage A4 complete (all items ticked). Phase B starts from docs/CONVENTIONS.md (§9.2, §25-§33) and the LEFTOVER list above.
