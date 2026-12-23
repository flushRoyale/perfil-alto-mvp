# foundation A1 - platform core (progress)

Resume rule: continue from the first unticked item; never redo ticked items.

## Checklist
- [x] 1. Root files + npm install (§22.1 exact, publish dates >= 2 weeks) + tsconfig + vitest config + .npmrc + .gitignore + README stub
- [x] 2. Contracts §20.0-20.9 copied from drafts (identical to §20 code blocks, verified by diff) + typecheck
- [x] 3. Registry + 8 stub manifests + stub CLIs (§24.1) + stub tools so every §22.3 script is wired
- [x] 4. Primitives: clock, ids, logging, validation, i18n/es.ts (+ tests)
- [x] 5. Crypto: aead, jcs, hkdf, bidx normalizers, codes, pin (argon2id), ed25519, httpsig (RFC 9421), detached JWS (+ tests)
- [x] 6. KMS: LocalKms + vault perms + dev/test vault generation + ephemeral (+ tests)
- [x] 7. DB layer: pglite adapter, pg stub, sql tag, withRole (claims, nested guard, watchdog), unsafeAdmin, migration runner + escape-hatch lint (+ tests)
- [x] 8. FieldCrypto (borrower/system DEKs, objects, LRU, shredding) (+ tests)
- [x] 9. Config: schema/load/planes/retention + boot refusals; PlaneRegistry (+ tests)
- [x] 10. src/main.ts skeleton
- [x] 11. Harness basics (test PGlite factory, fake clock, temp vault)
- [x] 12. docs/CONVENTIONS.md, design-deviations.md, final summary

## Decisions
- Config = defaults (defaults.ts) + optional JSON file (PERFILALTO_CONFIG) + programmatic overrides; env vars read: PLATFORM_ENV_VARS (LAUNCH_MODE, NODE_ENV, VAR_DIR, VAULT_DIR, PORT_OFFSET, WEB_PLANE, HTTPS, KYC_PROVIDER, MESSAGING_PROVIDER, SIGNER, MALWARE_SCANNER, BANCOA_CORE, KMS_PROVIDER, PIN_ARGON2_PROFILE, TRUST_PROXY_CIDRS, PARTNER_REQUIRE_DEVICE_CERT, DEVTOOLS, LOG_LEVEL, PERFILALTO_CONFIG). The key-material scan covers exactly these env vars + PERFILALTO_* + every config value (deviation logged).
- Plane dirs: '$VAR/...' and '$VAULT/<slug>' placeholders; vaultDir default <VAR_DIR>/vault; data planes' vault dirs '<vault>/<slug>'; LocalKms.open({ dir, plane }) accepts the exact dir.
- Config-level boot refusals implemented (exit 78): key material, vault/plane dirs inside src|content|db|static|docs|test, vault root mode > 0700, invalid planes (shared dirs, nested dirs, disabled plane with dirs, web plane not enabled), consentDefaultDays 1-90, cooling-off >= 24 h, pilot with LocalKms / mock KYC / mock messaging / mock Banco A core / heuristic scanner / dev_p12 signer / devtools / PIN_ARGON2_PROFILE=test. DB-backed refusals (gates, unapproved legal texts/ceiling params, is_synthetic rows, release manifest built_by) are LEFTOVER for A4.
- FieldCrypto routes by tx.plane (kms(plane)); bidx/codeHmac use defaultPlane (web plane); bidxFor/codeHmacFor take a plane.
- Field plaintext = [type byte 0x00 bytes | 0x01 JSON] + payload, sealed in the §5.3 v1 format; key ref = borrower id (16 B) or system_keys.id; open returns JSON-parsed values (Dates come back as ISO strings) or a Buffer.
- System DEK wrap context: { kind: 'system', ownerId: <purpose>, version }; borrower: { kind: 'borrower', ownerId: <borrowerId>, version }.
- Object: ciphertext key ref = sha256('<bucket>/<key>')[0..16], version 1, AAD objects; dekWrapped = v1 ciphertext of the object DEK under the owner key with AAD wrap|<plane>|object|<bucket>/<key>|1 (store it in the row column or meta.dekWrapped, §3.4).
- The wrapped DEK is SELECTed under the caller role on EVERY open (the LRU only caches the unwrap, keyed plane|role|kind|owner|version|hash(wrapped)), so revocation/shredding takes effect immediately; a 42501 on the key read maps to KeyUnavailableError; GCM/hash/owner mismatch -> IntegrityError; another plane's KEK -> IntegrityError('kms').
- FieldCrypto expects A2's borrower_keys/system_keys exactly as §4.4.0 (column names used: borrower_id, version, wrapped_dek, kek_version, created_at, destroyed_at / id, purpose, version, wrapped_dek, kek_version, status, created_at, retired_at).
- withRole enforces REQUIRED_CLAIMS per role (§4.2 table): app_borrower needs request_id, borrower_id, session_id, device_id, actor_type; app_lender request_id, lender_id, actor_type, actor_id; app_staff request_id, staff_id, staff_roles; app_system/ctl_system request_id, job; ctl_org request_id, org_user_id, org_id, org_kind, roles; others request_id. Unknown claim names throw.
- withRole adds the `now` claim from the clock outside pilot; in pilot a `now` claim throws (app_now() then uses now()).
- Watchdog: options.watchdog {ms=2000, mode 'abort'|'log', timers}; default mode = 'abort' when launchMode='dev', else 'log'; uses real timers unless a TimerSource (FakeClock) is passed. On abort: TransactionTimeoutError (names the call site), ROLLBACK, the Tx handle is closed (later use -> TransactionClosedError).
- Tx refuses statements not built by the sql tag; Tx handles are dead after the transaction ends. tx.one: 0 rows -> NoRowsError (404), >1 -> TooManyRowsError.
- PGlite parsers: bytea -> Buffer, date -> 'YYYY-MM-DD' string; int8 -> number; timestamptz -> Date; jsonb -> object.
- The migration runner creates schema_migrations itself (CREATE TABLE IF NOT EXISTS, §4.4.0 columns); A2 must not create it again (may add comments/RLS/grants).
- Escape-hatch lint also allows ALTER TABLE <key>_* ENABLE|FORCE ROW LEVEL SECURITY (needed by the "must enable + force RLS" rule) and restricts INDEX/POLICY/GRANT/COMMENT/ALTER to tables created by the same module's migrations (a `consent_*` prefix alone would match foundation tables like consent_ledger).
- Data planes all use db/migrations/bo-b (migrationDirFor); control uses db/migrations/control.
- KMS wrapped DEK = 0x01 | iv12 | ct32 | tag16 under the KEK, AAD 'wrap|<plane>|<kind>|<ownerId>|<version>' (plane = 'BO-B' / 'control').
- Signing key ids: '<slug>-wh-<v>' (webhook) and '<slug>-ledger-<v>' (ledger); slug = plane lowercased ('bo-b', 'control').
- keyAges() names are '<slug>/<key>' (e.g. 'bo-b/kek'); creation times from <vault>/<slug>/meta.json (written by createDevVault), else file mtime.
- hmac('ip', …) requires opts.day (HKDF day key, info 'ip|YYYY-MM-DD', empty salt).
- LocalKms.fromSeed(plane, seed): deterministic keys for tests/harness snapshots (same seed => same keys across processes).
- PIN: PHC string, base64 without padding; pinPolicyViolation() implements §5.5 rules + 50 common PINs; hashPin/verifyPin throw InsideTransactionError inside withRole.
- httpsig verify order = §8.5; nonce check via optional consumeNonce callback; @signature-params uses the raw received member value.
- deps installed with --save-exact --before=2026-09-28; all 17 pinned versions published <= 2026-09-25 (checked with npm view time).
- npm test = `npm run typecheck && vitest run --project unit` (static checks + secrets scan join as vitest suites in A4, §5.11).
- vitest projects: unit (test/foundation, test/harness, test/nonneg, src/**/*.test.*) and e2e (test/e2e); passWithNoTests at root.
- test:module = tsx test/harness/run-module-tests.ts <key> (validates key, runs vitest on src/modules/<key>/).
- Stub tools print "pendiente: ..." and exit 2: tools/{setup,seed,gates,keys-rotate,backup,static-checks,secrets-scan,release-manifest,docs-inventory,alerts-drill}.ts (A4), tools/audit-verify.ts + src/platform/db/genPolicies.ts (A2); module CLIs print "pendiente: módulo <key>".

## Key files
- src/platform/clock/index.ts (SystemClock, FakeClock with timers, La Paz helpers, parseDuration)
- src/platform/ids/{crockford,uuidv7,index}.ts (createIdService, shortCode, shareCode, certificatePublicId, requestIdFromUuid)
- src/platform/logging/index.ts (createLogger, memorySink, redact, nullLogger)
- src/platform/validation/{index,words}.ts (v.*, ValidationError, checkJsonLimits, parseMoneyEs, normalizePhoneBo, forbidden*Words)
- src/platform/i18n/es.ts (tier labels, buttons, err.* messages, footers, formatMoneyEs/DateEs/TimeEs/MonthEs)
- src/platform/db/sql.ts (sql tag, sql.ident, sql.join, isSqlStatement)
- src/platform/db/txContext.ts (AsyncLocalStorage of open tx; assertOutsideTransaction, runDetached)
- src/platform/crypto/{hash,aead,jcs,normalize,pin,ed25519,jws,httpsig,field,index}.ts (createFieldCrypto: seal/open/sealObject/openObject/bidx/codeHmac + createBorrowerKey, shredBorrowerKey, ensureSystemKeys, rotateSystemKey, rewrapAll)
- src/platform/db/{adapter,pglite,pg,db,errors,migrate,sqlText,index}.ts (createDb/withRole/unsafeAdmin, openPglite, runMigrations, lintModuleMigrations, parseInventoryTags)
- src/main.ts (boot(): config → LocalKms per plane (+shared-key check) → on-disk PGlite per plane → runMigrations → ensureSystemKeys when system_keys exists → manifestProblems; CLI exits 78 on BootRefusalError)
- src/platform/config/{schema,defaults,load,planes,retention,index}.ts (loadConfig, BootRefusalError exit 78, bootRefusals, planeConfigProblems, sharedKeyProblems, createPlaneRegistry, RETENTION, retainUntilFor, deleteAfterFor)
- test/harness/{db,clock,vault,index,run-module-tests}.ts (openTestDb, adminSql, FakeClock, makeTempVault)
- src/platform/kms/{vault,localKms,index}.ts (createDevVault, createBackupKek, LocalKms.open/fromSeed, signingKeyId)

## Known issues
- npm audit: 3 high. node-forge (all versions, GHSA-86w9-cpqp-85rv, no fix; also via @signpdf/signer-p12) and source-map-js 1.2.1 (dev, via vitest>vite>postcss; fix 1.2.2 published 2026-09-30 = too new). So `npm run check` fails at its audit step until an exception/override is decided (logged in design-deviations.md).

## LEFTOVER (for later stages)
- A2: create SQL `next_yearly_ref(p_kind text, p_year int) RETURNS bigint` (SECURITY DEFINER over a yearly counters table; EXECUTE for app_borrower, app_public, app_system) used by IdService.trackingNo/applicationRef (deviation logged).
- A2: borrower_keys / system_keys exactly as §4.4.0 (FieldCrypto SQL depends on the column names); do NOT create schema_migrations (the runner bootstraps it; add comments/RLS/grants only); replace the stubs src/platform/db/genPolicies.ts and tools/audit-verify.ts; migrated snapshots in the harness (PlatformDb.dump() + openTestDb({ snapshot }) exist; use LocalKms.fromSeed so keys match across processes).
- A3: PinService (charge-first + lockout ladder from config.defaults.lockout) on top of hashPin/verifyPin/pinPolicyViolation; API gateway nonce store via verifyHttpMessage({ consumeNonce }); webhook signing with kms.sign('webhook') + signHttpMessage.
- A4: full manifest validation (routes/owners/templates/jobs/audit actions/providers/services) in boot(); DB-backed boot refusals (pilot gate check exit 78, unapproved legal texts / ceiling params, is_synthetic rows, release manifest built_by = active engineer, fakes outside NODE_ENV=test); listeners + scheduler in main.ts; tools (setup must write var/vault/README-DEV-ONLY.txt with mode 0600 so the vault root stays 0700/0600, the dev P12 signer + certs); static checks (new PGlite only in src/platform/db/pglite.ts, unsafeAdmin allowlist — foundation tests already use adminSql/adminExec from test/harness —, untagged SQL templates, Math.random) and secrets scan as vitest suites inside npm test; decide the npm audit exception (see Known issues).

## Next step
Stage A1 complete (all items ticked). Next: stage A2 picks up the LEFTOVER list.
