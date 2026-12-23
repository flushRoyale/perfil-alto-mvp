# foundation A2 - schema, ledgers, audit, storage, async (progress)

Resume rule: continue from the first unticked item; never redo ticked items. Keep the build green between items.

## Checklist
- [x] 1. Control migrations 0001-0003, 0005-0007, 0009-0010 (roles, helpers, tables, ledger fns, triggers, views, gates, checks)
- [x] 2. policyMatrix.ts + genPolicies.ts (+ inventory.ts) → control 0004_grants + 0008_inventory_comments generated; control migrates cleanly
- [x] 3. BO-B migrations 0001-0019 (roles, helpers, infra, reference, borrower auth, identity, documents, profile, consent, outputs, lender, review/support, selfservice, ledger fns, consent fns, access fns, definer fns, triggers, views)
- [x] 4. BO-B generated 0020_inventory_comments, 0028_grants, 0029_policies + hand-written 0030_checks; BO-B migrates cleanly, re-run no-op
- [x] 5. Harness: migrated snapshots per plane (var/test-cache), openMigratedDb / openTestDb({ migrated })
- [x] 6. Tests: migrations (fresh + re-run), policy-matrix (both directions, RLS forced, append-only), generator drift (schema.test.ts, policy-matrix.test.ts); planes.test.ts moves to item 9b
- [x] 7. Tests: RLS probes per predicate tag (own, lend, lend*, stf, cross-tenant insert/select denied)
- [x] 8. Ledger TS: chain helpers, checkpoint job, archive job, verification library, tools/audit-verify.ts (--demo-tamper) (+ tests incl. consent chain)
- [x] 9b. planes.test.ts (separate DBs/keys, no BO-A, cross-plane decrypt fails, independent chains)
- [x] 9. AuditService (append, appendDetached, recordDataAccess) + action registry + AccessLogService (+ tests: audit.test.ts, ledger.test.ts)
- [x] 10. LocalObjectStore (WORM, legal hold, lifecycle delete, sha check) (+ tests)
- [x] 11. Scheduler (job_runs, cron La Paz, kicks) + EventBus/dispatcher (event_consumers) + jobs events.dispatch, cleanup.ephemeral, backup.snapshot, backup.restore_test, keys.rotation_check (+ tests)
- [x] 12. content/reference/{benchmarks,shock-periods,holidays}*
- [x] 12b. definer-fns.test.ts + triggers.test.ts + reference-content.test.ts
- [x] 13. docs/CONVENTIONS.md update (§9-§16), design-deviations.md (11 lines), final summary

## Decisions
- PGlite session TimeZone is set to UTC at open (src/platform/db/pglite.ts); SQL computes La Paz dates with AT TIME ZONE 'America/La_Paz'.
- Generated migrations: genPolicies.ts writes control/0004 (grants+RLS+policies, tables only; control views/functions are granted in 0002/0005/0007 because 0004 runs first), control/0008 + bo-b/0020 (inventory comments from inventory.ts over the real column list of a DB migrated up to that file), bo-b/0028 (table/column/view/sequence/function grants) and bo-b/0029 (ENABLE+FORCE RLS + policies). `--check` reports stale files.
- Table-reading access helpers (access_logged, lender_consent_covers, lender_consent_active, staff_can_access, reporting_authorized) are in bo-b/0016_access_fns (not 0002) because SQL function bodies are validated at CREATE time.
- audit payload = flat JCS object whose keys are the column names + v (control omits subject_borrower_id and reason_text_enc_sha256); audit_append checks key set, payload↔jsonb equality, actor = caller (or system/null), borrower logs only about itself; recorded_at = app_now().
- checkpoint payload {ledger, plane, period_date, first_seq, last_seq, record_count, head_hash(hex), segment_sha256(hex), prev_checkpoint_hash(hex), created_at, key_id}; checkpoint_append(ledger, payload, signature) checks contiguity, prev hash = sha256(prev payload) (zeros first) and the head at last_seq; object_key = '<plane>/<ledger>/<date>.jsonl'.
- Consent records: fixed key set of §7.2 (v, record_id, consent_id, event_type, direction, borrower_id, lender{}, parent_consent_id, purpose{code, application_ref, text_es}, scopes[sorted], duration{days, one_application, expires_at}, text{kind, version, sha256}, draft_hash, confirmation{}, actor{type,id}, reason_code, occurred_at); end records carry the same keys (copied from the grant). Child revocations are built in SQL (jcs_text) by consent_end_children.
- plpgsql gotcha: wrap CASE expressions in parentheses inside IF conditions.
- AuditService.appendDetached opens its own app_system/ctl_system tx; inside an open tx on the same plane it throws NestedTransactionError (call it after the request tx). Optional 3rd arg { requestId }.
- audit details: keys must be declared; values ids/codes (^[A-Za-z0-9][A-Za-z0-9_.:/#-]{0,79}$, no 7+ digit runs, no @, no money), safe integers, booleans, null.
- Checkpoint day = La Paz date of recorded_at (recorded_at = app_now()); segment = contiguous seq range; key_id learned by signing an empty buffer first (Kms contract has no "current key id").
- WORM archive objects: audit-archive/<plane>/<ledger>/<date>.jsonl and .../checkpoints/<date>.json (PublishedCheckpoint {payload, payload_b64url, signature_b64url, key_id}), sealed under system DEK archive, dekWrapped in meta.
- Scheduler: pollers (every < 1 min, or queue) are not recorded in job_runs (their cursor/row status is the idempotency, §3.5 column); everything else is (job, run_key) with retry backoff 10 s·2^(n-1) ≤ 1 h, max 6 attempts, A15 at 3. Cron = latest fire ≤ now (boot catch-up runs it once). onEvent jobs: in-memory debounce per run key (lost on restart; nightly jobs are the fallback).
- Dispatcher: one event per app_system tx (handler + cursor commit together); poison event skipped after maxAttempts (default 5) + A15.
- Backups: var/backups/<plane lowercase>/<YYYYMMDDTHHMMZ>.pgdump.enc = 'PABK1' | kek version u16 | iv | AES-256-GCM(dump) | tag, AAD 'backup|<plane>|<slot>'; 35 d rolling; restore test → G07 evidence (WORM evidence object under control system DEK archive + launch_gate_evidence row).
- demo-tamper rewrites payload + actor_label of the latest audit row with session_replication_role=replica; verify fails at that seq with check 2.

## Key files
- db/migrations/control/0001-0010, db/migrations/bo-b/0001-0020, 0028-0030 (0004/0008/0020/0028/0029 generated)
- src/platform/db/policyMatrix.ts (CONTROL_MATRIX, BOB_MATRIX, expandMatrix), src/platform/db/inventory.ts, src/platform/db/genPolicies.ts
- test/harness/db.ts (migratedSnapshot, openMigratedDb, openTestDb({ migrated })), test/harness/plane.ts (openTestPlane, claims)
- test/foundation/schema.test.ts, test/foundation/policy-matrix.test.ts, objects.test.ts, ledger.test.ts, audit-verify.test.ts
- src/platform/objects/localObjectStore.ts (LocalObjectStore, WORM_BUCKETS, LIFECYCLE_BUCKETS, expire())
- src/platform/ledger/{chain,checkpoint,archive,verify,demoTamper}.ts; tools/audit-verify.ts (real CLI)
- src/platform/audit/{registry,service,accessLog.tsx}.ts (FOUNDATION_AUDIT_ACTIONS, createActionRegistry, createAuditService, createAccessLogService)
- test/harness/fixtures.ts (insertGrantee, insertBorrower, grantConsent, revokeConsent, insertPinProof, consentRecord)
- src/platform/jobs/{cron,scheduler,backup,foundationJobs}.ts (Scheduler: register/runDue/runNow/kick/eventJobHandlers/start/stop; foundationJobs(deps))
- src/platform/events/{bus,dispatcher}.ts (createEventBus(...).forProducer, createDispatcher)
- tests: audit.test.ts, planes.test.ts, rls-probes.test.ts, jobs.test.ts, events.test.ts

## Known issues
- `npm run check` still fails at its `npm audit` step (A1 issue, orchestrator decision pending).
- onEvent job debounce state is in memory: a restart between the event and the debounced run loses that run (nightly jobs are the fallback).
- verifyLedgers check 7 reads consent_state in one transaction; with a very large table it may exceed the 2 s dev watchdog (pilot only logs).

## LEFTOVER (for later stages)
- A3/A4 (platform assembly): build PlatformServices in main.ts/createPlatform: one LocalObjectStore per plane (objectsDir), createAuditService({ registry: createActionRegistry(MODULE_MANIFESTS), crypto, clock, ids, dbFor }), createAccessLogService, createEventBus({ jobs: scheduler, ids }) bound per module with forProducer(key), one createDispatcher per data plane fed with the modules' eventHandlers + scheduler.eventJobHandlers(), Scheduler with foundationJobs(...) + module jobs, scheduler.start() after the listeners (first pass = boot catch-up), pass the AlertService (A4) as `alerts` everywhere (scheduler, dispatcher, archive, keys check).
- A4: ReferenceDataService must load content/reference/{benchmarks,shock-periods,holidays}* (formats in CONVENTIONS §16) idempotently at boot step 4 as app_system (append-only tables: insert missing versions only).
- A4: routes /.well-known/perfilalto-checkpoints/<plane>/<ledger>/<date>.json (publishedCheckpoint()) and /.well-known/perfilalto-ledger-keys.json; console button /c/seguridad/auditoria/verificar → verifyLedgers.
- A4: GatesService auto_check names seeded in control/0009: findings_open_critical_high, incident_drill_closed, restore_test_recent (G07 evidence rows written by backup.restore_test), mfa_coverage (view), alerts_drill_recent, nonneg_test_evidence.
- A4: tools/backup.ts can reuse snapshotPlane/restoreTest/recordRestoreEvidence (src/platform/jobs/backup.ts); tools/keys-rotate.ts uses FieldCrypto.rewrapAll + audit action keys.rotated; tools/docs-inventory.ts reads the column comments; tools/setup.ts must also create the backup KEK (createBackupKek) for backup.snapshot.
- A3: notify (notify_enqueue p-jsonb format, notifications.guard_reason), webhooks (webhook_outbox, consent_seq), API gateway (token_issue/token_lookup, idem_lookup/idem_store, rate_take 'lnd:' keys, api_nonces I/D as ctl_gateway), PinService (pin_proofs I as app_auth; step_up_challenges U(status, pin_verified_at) as app_auth), org auth pre-auth lookups (org_invite_lookup, webauthn_challenge_lookup as ctl_public).

## Next step
Stage A2 complete (all items ticked). Next: stage A3 picks up the LEFTOVER list.
