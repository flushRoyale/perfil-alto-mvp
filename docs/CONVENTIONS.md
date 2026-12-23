# Perfil Alto — conventions (foundation, Phase A final)

Normative source: `docs/DESIGN.md` (§2.4 is the excerpt of this file). Phase B agents read this file before writing code;
§25–§33 cover the platform assembly, the shared engines, the UI kit, the fakes and the tools (stage A4). **Synthetic data only.**

## 1. Environment and commands

- Every shell command starts with `export PATH=/Users/jhon/Desktop/vibeapptest/.tools/node/bin:$PATH` (Node 24.21, npm 11.19).
- Dependencies are frozen (§22.1). `npm ci` is the only install command. Never edit `package.json`; escalate instead (§2.3 item 9).
- `npm run typecheck` (tsc 7, `noEmit`) · `npm test` (= typecheck → vitest project `unit` (parallel) → project `tools` (the on-disk tools end to end, alone)) · `npm run test:module -- <key>` (vitest on `src/modules/<key>/`) · `npm run test:e2e` · `npm run test:nonneg`.
- Each vitest worker holds several PGlite (WASM) databases (~0.5-1 GB): `vitest.config.ts` caps workers at 50 % of the CPUs (`VITEST_MAX_WORKERS=<n>` overrides). Keep heavy on-disk tests out of the parallel `unit` project.
- Manual runs by parallel agents: `VAR_DIR=var/agents/<key> PORT_OFFSET=<10×n>`; never the default `var/` or ports. Tests use in-memory DBs and port 0.
- `npm run setup` → `npm run dev` runs the whole platform (README.md). Module CLIs (`lender`, `mock:bancoa`, `gen:statement`, `receipt:verify`, `consent:archive`, `ceiling:replay`) print `pendiente: módulo <key>` and exit 2 until their module replaces the stub.
- `npm run check` = typecheck + tests + `static-checks` + `secrets-scan` + `tools/audit-check.ts` (npm audit with the reviewed exceptions of `docs/security/audit-exceptions.json`).

## 2. TypeScript

- ESM, strict, `noUncheckedIndexedAccess`, `allowImportingTsExtensions`: **imports end in `.ts` / `.tsx`**, relative paths only (no aliases).
- English identifiers and short comments; all user-facing copy is Spanish (`src/platform/i18n/es.ts` for shared words, `copy.es.ts` per module).
- JSX: Hono JSX (`jsxImportSource: hono/jsx`, auto-escaping). `.tsx` tests work in vitest (oxc configured in `vitest.config.ts`).
- Randomness only from `node:crypto` (`randomBytes`, `randomInt`). `Math.random` is forbidden (static check).
- Money is integer centavos (`{ centavos }`); ratios are strings in hashed payloads; floats in JCS payloads throw.
- Errors: throw `AppError` subclasses (`src/contracts/errors.ts`); pages never show `error.message`.

## 3. Where things are (after A3)

| Need | Import from |
|---|---|
| Contracts (types, vocab, routes, errors, personas) | `src/contracts/*.ts` (frozen after Phase A); fakes in `src/contracts/fakes/` (tests only, §28) |
| Clock | `src/platform/clock/index.ts` — `SystemClock`, `FakeClock`, `systemClock`, `laPazDate`, `laPazParts`, `laPazYearMonth`, `laPazStartOfDay`, `addDays`, `isIsoDate`, `parseDuration` |
| Ids | `src/platform/ids/index.ts` — `createIdService({ clock, kms })`, `shortCode`, `shareCode`, `certificatePublicId`, `requestIdFromUuid`, `createUuidV7Generator`, `isUuid`, `uuidToBytes`, Crockford helpers |
| Logging | `src/platform/logging/index.ts` — `createLogger`, `memorySink`, `nullLogger`, `redact` |
| Validation | `src/platform/validation/index.ts` — `v`, `ValidationError`, `checkJsonLimits`, `parseMoneyEs`, `normalizePhoneBo`, `splitWords`, `forbiddenAttributeWords`, `forbiddenOutwardWords` |
| Spanish vocabulary | `src/platform/i18n/es.ts` — `TIER_LABELS_ES`, `tierLabelEs`, `BUTTONS_ES`, `STATUS_PAGE_ES`, `messageEs`, `SCAM_FOOTER_ES`, `MESSAGE_FOOTER_ES`, `UNDO_HINT_ES`, `SYNTHETIC_BANNER_ES`, `formatMoneyEs`, `formatDateEs`, `formatTimeEs`, `formatDateTimeEs`, `formatMonthEs`, `formatMonthListEs` |
| Crypto | `src/platform/crypto/index.ts` (barrel) — see §6 |
| KMS | `src/platform/kms/index.ts` — `LocalKms`, `createDevVault`, `createBackupKek`, `readBackupKek`, `vaultPermissionProblems`, `signingKeyId` |
| Database | `src/platform/db/index.ts` — see §4 and §5 |
| Config | `src/platform/config/index.ts` — see §7 |
| Boot | `src/main.ts` — `boot(opts)` returns `{ config, log, clock, kms, dbs, objects, crypto, manifests, platform, close }` (steps 1-7 of §3.6); `main()` adds listeners + scheduler |
| Platform assembly | `src/platform/assembly/` — `createPlatform` (§25), `manifestProblems`, `createServiceRegistry` / `ServiceUnavailableError`, `pilotRefusals` / `verifyReleaseManifest` |
| Shared engines | `src/platform/{alerts,settings,reference,legal,gates,reviews,uploads,lender-access,dataRights,system}/` (§26) |
| UI kit / PWA / devtools | `src/platform/ui/index.ts`, `src/platform/pwa/index.ts`, `src/platform/devtools/index.tsx`; assets in `static/` (§27, §30) |
| Tools | `tools/*.ts` — each exports its work as a function (`runSetup`, `runSeed`/`seedPlatform`, `runGates`, `runBackup`, `runDrill`, `rotateKey`, `buildReleaseManifest`, `renderInventory`, `runStaticChecks`, `runSecretsScan`, `evaluateAudit`) (§29) |
| Registry | `src/modules/registry.ts` — `MODULE_MANIFESTS` (MODULE_KEYS order), `getManifest(key)` |
| Schema | `db/migrations/{control,bo-b}/` (§10); grant matrix `src/platform/db/policyMatrix.ts`, inventory tags `src/platform/db/inventory.ts`, generator `src/platform/db/genPolicies.ts` |
| Audit | `src/platform/audit/index.ts` — `createActionRegistry`, `FOUNDATION_AUDIT_ACTIONS`, `createAuditService`, `createAccessLogService` (§11) |
| Ledgers | `src/platform/ledger/index.ts` — `createCheckpoints`, `archiveSegments`, `verifyLedgers`, `describeReport`, `demoTamper`, chain helpers (§12) |
| Objects | `src/platform/objects/index.ts` — `LocalObjectStore`, `WORM_BUCKETS`, `LIFECYCLE_BUCKETS` (§13) |
| Jobs | `src/platform/jobs/index.ts` — `Scheduler`, `parseCron`/`prevFire`/`nextFire`, `foundationJobs`, backups (§14) |
| Events | `src/platform/events/index.ts` — `createEventBus` (`.forProducer`), `createDispatcher` (§15) |
| Reference content | `content/reference/benchmarks.bo-b.2026-10.json`, `shock-periods.bo-b.json`, `holidays.bo.2026-2027.json` (§16) |
| HTTP apps, routes, errors | `src/platform/http/` — `app.ts` (`createApp`), `routeBuilder.ts`, `inventory.ts`, `context.ts` (`validated(c)`, `connInfo(c)`), `cookies.ts`, `flow.ts`, `errors.tsx`, `views.tsx`, `listeners.ts`, `outbound.ts`, `edge.tsx` (`createEdge`) (§17, §24) |
| Security helpers | `src/platform/security/` — `headers.ts`, `csp.ts`, `csrf.ts`, `rateLimit.ts`, `botGuard.ts`, `geoip.ts`, `wafLite.ts`, `net.ts`, `pki.ts` (§18) |
| Notifications | `src/platform/notify/index.ts` — `NotifyService` (`edge.notify`), templates, guard, dispatcher, mock provider, outbox (§19) |
| Borrower auth | `src/platform/auth/borrower/index.ts` (`createBorrowerAuth`, `useStepUp`, `usePinProof`, `stepUpActionHash`…); guards in `src/platform/auth/guards.ts` (§20) |
| Org auth | `src/platform/auth/org/index.tsx` (`createOrgAuth`, permissions); guards in `src/platform/auth/guards.ts` (§21) |
| Lender API gateway | `src/platform/http/api-gateway/` — `gateway.ts` (`createApiGateway`), `router.ts` (E2), `buckets.ts` (§22) |
| Webhooks | `src/platform/webhooks/index.ts` — `enqueueWebhook`, `createWebhookDispatcher`, `httpsTransport`, `signWebhook` (§23) |
| Test harness | `test/harness/index.ts` — see §9; `createTestPlatform.ts` (§9.2, the default for module tests), `assertions.ts`, `pageWeight.ts`, `contracts/` (§28); A3 pieces: `edge.ts`, `http.ts`, `borrowerFlows.tsx`, `webauthn.ts`, `apiClient.ts`, `certs.ts`, `tls.ts` (§9.1) |

## 4. Database access (§2.4, §4.2)

```ts
import { sql } from '../../platform/db/sql.ts';
const row = await plane.db.withRole('app_borrower', borrower.claims(), async (tx) =>
  tx.maybeOne<{ id: string }>(sql`SELECT id FROM documents WHERE id = ${documentId}`));
```
- **`withRole` is the only query API.** It runs `SET LOCAL ROLE <role>` and one `set_config('app.<claim>', …, true)` per claim.
  Roles: data planes `app_auth|app_borrower|app_lender|app_staff|app_public|app_system`, control `ctl_public|ctl_org|ctl_gateway|ctl_system`.
- **Required claims** (`REQUIRED_CLAIMS` in `db.ts`, from the §4.2 table): every role needs `request_id`;
  `app_borrower` + `borrower_id, session_id, device_id, actor_type`; `app_lender` + `lender_id, actor_type, actor_id`;
  `app_staff` + `staff_id, staff_roles`; `app_system`/`ctl_system` + `job`; `ctl_org` + `org_user_id, org_id, org_kind, roles`.
  Unknown claim names throw `DbUsageError`. The `now` claim is added from the platform clock (so SQL `app_now()` follows the fake clock); in `pilot` passing `now` throws.
- `tx.query` / `tx.one` (0 rows → `NoRowsError` 404, >1 → `TooManyRowsError`) / `tx.maybeOne` / `tx.execute` (`{ rowCount }`) /
  `tx.setClaim('access_event_id' | 'consent_id' | 'review_item_id', v)` / `tx.afterCommit(fn)` (runs only after COMMIT).
- **Only `sql`-tag statements are accepted** (plain `{ text, values }` objects throw). Every `${value}` becomes `$n`.
  Fragments nest (`sql\`… WHERE ${where}\``), `sql.join(fragments, sep?)`, `sql.ident('table_name')` for identifiers (never user input), `sql.empty`.
  Template-literal SQL without the tag is rejected by the static check (`untagged_sql`).
- **Never nest `withRole` on the same plane** → `NestedTransactionError` (PGlite would deadlock). Pass `tx` down. Different planes may nest.
- **No I/O inside transactions** (KMS network calls, vendors, PDF signing, Argon2). `hashPin`/`verifyPin` throw `InsideTransactionError` inside a transaction.
- **Watchdog:** a transaction open > 2 s is aborted in `dev`/tests (`TransactionTimeoutError` naming the call site, ROLLBACK) and logged (`db.tx_watchdog`) in `staging`/`pilot`. A `Tx` handle is dead after its transaction ends (`TransactionClosedError`).
- **Types from PGlite:** `bytea` → `Buffer`, `date` → `'YYYY-MM-DD'` string, `timestamptz` → `Date`, `int8`/`int4` → `number`, `numeric` → `string`, `jsonb` → object, arrays → JS arrays. Parameters: `Buffer` → bytea, `Date` → timestamptz, objects → json, arrays → PG arrays (cast in SQL, e.g. `${ids}::uuid[]`).
- PG errors keep their SQLSTATE: `isPgError(e)`, `PG.uniqueViolation`, `PG.checkViolation`, `PG.insufficientPrivilege`, `PG.raiseException`, …
- **`db.unsafeAdmin()`** (superuser, bypasses RLS) is allowed only in `src/platform/db/**`, `tools/**`, `test/harness/**` (static check). It has `query(text|sql, values)`, `exec(script)`, `transaction(fn)`. Tests outside the harness use `adminSql(db, text, values)` / `adminExec(db, script)`; platform code that only needs to know whether a later migration ran uses `relationExists(db, 'table')`.
- The db layer itself builds its `SET LOCAL ROLE` / `set_config` statements with the `sql` tag (`sql.ident(role)`), so no untagged SQL template literal exists anywhere.
- Opening databases: `openPglite({ dataDir? , loadDataDir?, relaxedDurability? })` (the only `new PGlite(` in the repo) + `createDb(adapter, { plane, launchMode, clock, log, watchdog })`. `PgAdapter` (`db/pg.ts`) is the node-postgres stub with the same `SqlAdapter` interface.

## 5. Migrations (§2.3 item 4, §3.6)

- Foundation: `db/migrations/<control|bo-b>/NNNN_name.sql` (every data plane uses `bo-b`: `migrationDirFor(plane)`).
- Module escape hatch: `src/modules/<key>/migrations/<plane dir>/NNNN_name.sql`, run after all foundation migrations, ordered by key then number, version `<key>:NNNN`.
- `runMigrations(db, loadMigrations({ rootDir, planeDir }))`: each file in its own superuser transaction; SHA-256 recorded in `schema_migrations(version, name, sha256, applied_at)` — **the runner creates this table itself** (A2 must not create it again; it may add comments, RLS and grants). A modified or missing applied file → `MigrationChecksumError` (boot refuses). Re-runs are no-ops.
- Escape-hatch lint (`lintModuleMigrations`): only `CREATE TABLE <key>_*`, `CREATE [UNIQUE] INDEX … ON <key>_*`, `CREATE POLICY … ON <key>_*`, `GRANT … ON <key>_* TO app_*/ctl_*` (no `WITH GRANT OPTION`, no `PUBLIC`), `COMMENT ON TABLE|COLUMN`, `ALTER TABLE <key>_* ENABLE|FORCE ROW LEVEL SECURITY`; every statement must target a table created by the same module's escape-hatch files; each table needs ENABLE **and** FORCE RLS; every column needs a `COMMENT ON COLUMN` with inventory tags; no forbidden-attribute words.
- Inventory tags (§4.1): `purpose=<why>;retention=<rule>;class=<pii|financial|biometric|auth|ops|ref>;enc=<b|s|none>;lender_scope=<scope type|none>` — check with `parseInventoryTags(comment)`.
- The foundation schema is frozen with Phase A (checksums). Modules add tables only through the escape hatch above; they never edit `db/migrations/**`.

## 6. Cryptography (§5)

- **FieldCrypto** (`createFieldCrypto({ kms: (plane) => Kms, defaultPlane, clock })`, the `crypto` of `PlatformServices`):
  - `seal(tx, { table, column, rowId, owner }, value)` → `Buffer` (format v1, AAD `pa1|<plane>|<table>|<column>|<rowId>`); `open<T>(tx, ref, buf)` → value (bytes come back as `Buffer`, everything else JSON-parsed — Dates come back as ISO strings). Max 64 KiB.
  - `owner`: `{ borrowerId }` (borrower DEK) or `{ system: 'otp'|'notify'|'audit'|'idem'|'archive'|'exports'|'retention'|'support'|'staging' }`.
  - The wrapped DEK is read **under the caller's role on every open** (RLS decides; E5). No visible key / no grant / shredded → `KeyUnavailableError` (404). Moved, tampered or wrong-owner ciphertext → `IntegrityError`.
  - `sealObject(tx, { bucket, key, owner, plaintext })` → `{ ciphertext, sha256Hex, dekWrapped }`; store `dekWrapped` in the row column or `ObjectMeta.dekWrapped` (base64url, §3.4). `openObject(tx, { …, ciphertext, sha256Hex, dekWrapped })` → bytes (`IntegrityError` on any mismatch). Max 8 MiB.
  - `bidx(kind, value)` normalizes first: `ci` (`'1234567-1B LP'` → `'12345671B'`), `phone` (E.164), `device` (32-byte base64url cookie secret), `counterparty` (`'ISSUER:account digits | payer name'`), `ip` (/24 or /48 with the La Paz day key), `codes`, `session`. `bidxFor(plane, …)` for another plane.
  - `codeHmac(purpose, code)` = HMAC(codes, `purpose + ':' + normalize(code)`) — the only way to hash OTP, request, share, support and complaint codes (e.g. `codeHmac('otp:' + challengeId, code)`, `codeHmac('share:' + purpose, code)`).
  - Platform-only: `createBorrowerKey(tx, borrowerId)` (signup, `app_auth`), `prepareBorrowerKey` + `storeBorrowerKey` (KMS call outside the tx), `shredBorrowerKey(tx, borrowerId)` (`app_system`, crypto-shredding), `ensureSystemKeys(tx)` (boot), `rotateSystemKey(tx, purpose)`, `rewrapAll(tx)` (after a KEK rotation).
  - It relies on A2's `borrower_keys` / `system_keys` exactly as §4.4.0.
- **JCS** (`jcs(value)` → Buffer, `canonicalize(value)` → string): objects, arrays, strings, safe integers, booleans, null; Dates → RFC 3339 ms UTC; bytes → base64url; `undefined` properties omitted; floats → `NonCanonicalNumberError`.
- **Hashes:** `sha256`, `sha256Hex`, `hmacSha256`, `safeEqual`, `hkdf`, `dayKey(root, 'YYYY-MM-DD')`, `b64url`.
- **PIN:** `hashPin(pin, { borrowerId, pepper: kms.pinPepper(), profile })` → `{ hash, pepperVersion }`; `verifyPin(pin, hash, { borrowerId, pepper: kms.pinPepper(storedVersion) })`; `pinNeedsRehash`; `pinPolicyViolation(pin, { phoneE164 })` (null = OK; any violation → copy `err.auth.pin_weak`). Profiles: `default` (m=64 MiB, t=3) and `test` (m=8 MiB, t=1, never in pilot).
- **Ed25519:** `generateEd25519`, `ed25519Sign`, `ed25519Verify`, `ed25519ToJwk`, `ed25519FromJwk`, `ed25519PublicFromPem`, `ed25519Fingerprint`.
- **RFC 9421** (`httpsig.ts`): `HTTPSIG_COMPONENTS.get|post|webhook`, `contentDigest(body)`, `signHttpMessage(msg, { components, keyId, privateKey, created })` → `{ 'signature-input', signature }`, `verifyHttpMessage(msg, { required, now, resolveKey, consumeNonce?, body? })` → `{ ok, keyId, nonce, created } | { ok: false, code: 'signature_invalid'|'signature_expired'|'replay_detected', reason }` in the §8.5 order. `msg.targetUri` must be built from the configured public base URL.
- **Detached JWS** (`jws.ts`): `signDetachedJws(payload, { kid, privateKey })` → `header..signature`; `verifyDetachedJws(jws, payload, resolveKey)`.

## 7. KMS, vault and config

- **Vault** (`<VAULT_DIR>/<plane slug>/`, default `var/vault/bo-b`, `var/vault/control`, `var/vault/backup`): dirs 0700, files 0600, no symlinks, owned by the user — `LocalKms.open({ dir | vaultRoot, plane, launchMode })` refuses anything else (`VaultPermissionError`) and refuses `pilot` (`LocalKmsRefusedError`). `createDevVault({ root, plane })` writes the §5.1 files + `meta.json` (creation times) idempotently.
- **LocalKms** implements the `Kms` contract. Key ids: webhook `bo-b-wh-1`, ledger `bo-b-ledger-1` / `control-ledger-1`. `hmac('ip', data, { day })` needs the day. `keyAges()` names look like `bo-b/kek`. Extras: `fingerprints()`, `publicKey(keyId)`, `destroy()` (zero-fills; also on process exit).
- **Tests and snapshots:** `LocalKms.fromSeed({ plane, seed })` gives the same keys in every process for the same seed; different planes always differ.
- **Config** (`loadConfig({ env, rootDir, argv, overrides })` → `AppConfig`; `platformConfigView(cfg)` → `PlatformServices.config`): defaults + optional JSON file (`PERFILALTO_CONFIG`) + overrides. Env vars read: `PLATFORM_ENV_VARS` (`LAUNCH_MODE`, `VAR_DIR`, `VAULT_DIR`, `PORT_OFFSET`, `WEB_PLANE`, `HTTPS`, `KYC_PROVIDER`, `MESSAGING_PROVIDER`, `SIGNER`, `MALWARE_SCANNER`, `BANCOA_CORE`, `KMS_PROVIDER`, `PIN_ARGON2_PROFILE`, `TRUST_PROXY_CIDRS`, `PARTNER_REQUIRE_DEVICE_CERT`, `DEVTOOLS`, `LOG_LEVEL`, `NODE_ENV`). Module settings live in `config.modules.<key>` (→ `ModuleContext.config`).
- **Boot refusals** throw `BootRefusalError` (exit 78) with every reason: key material in env/config, vault or plane dirs inside `src|content|db|static|docs|test`, vault root wider than 0700, invalid planes (shared or nested dirs, disabled plane with dirs, web plane disabled), pilot with LocalKms / mock providers / dev signer / devtools / `PIN_ARGON2_PROFILE=test`. `bootRefusals(cfg)` returns them without throwing.
- **Planes:** `planeConfigProblems`, `sharedKeyProblems(fingerprintsByPlane)`, `createPlaneRegistry(handles, webPlane)` (`get('BO-A')` → `PlaneDisabledError`). Plane ids come from config, never from user input; modules use `ctx.plane`.
- **Retention** (`RETENTION`, `retainUntilFor(bucket, at)`, `deleteAfterFor(bucket, at)`, `addYearsUtc`): the single source of §4.8 values.

## 8. Ids, validation, logging, copy

- `IdService`: `uuid()` (UUIDv7, strictly ordered per process, follows the clock), `trackingNo(tx)` → `RC-YYYY-NNNNNN`, `applicationRef(tx)` → `PA-YYYY-NNNNNN` (SQL `next_yearly_ref(kind, year)`, created by A2), `certificatePublicId()`, `shareCode()` (`XXXX-XXXX`), `shortCode()` (8 Crockford, never 3 digits in a row), `applicantId(lender, borrower)` (deterministic HMAC, `apl_` + 26), `requestId()`.
- Validation: `v.object({...})` is strict (unknown keys → `unknown_key`); `v.optional(s)` accepts missing, `null` or `''`; strings are NFC-normalized, control/bidi/zero-width characters stripped, trimmed, default `min 1 / max 200` (`v.longText` max 1 000 and keeps newlines). Builders: `string, longText, enumOf, literal, int({min,max}), boolean, money, phoneBo, crockford(n), shareCode, date, month, uuid, email, relativePath(re), array(item,{max}), optional`. `ValidationError.issues` = `[{ path, code }]` (never values). JSON bodies: `checkJsonLimits` (depth ≤ 10, arrays ≤ 1 000).
- Logging: `log.info('event.name', { ids only })`; keys matching `/phone|ci|name|pin|otp|code|token|secret|amount|income|text/i` are redacted (UUID values are kept), digit runs ≥ 7 are masked, stacks only in dev. The app log is not the audit log.
- Copy: use `tú`, short sentences, the shared words in `es.ts`; formats `Bs 1.250` · `Bs 1.250,50` · `12/10/2026` · `10:32` (La Paz). Full copy rules: DESIGN §10.11; the static checks lint every `src/modules/<key>/copy.es.ts` (§29).

## 9. Writing a test with the harness

```ts
import { afterAll, beforeAll, expect, it } from 'vitest';
import { sql } from '../../src/platform/db/index.ts';
import { claims, grantConsent, insertBorrower, insertGrantee, openTestPlane, type TestPlane } from '../harness/index.ts';

let t: TestPlane;
beforeAll(async () => {
  t = await openTestPlane();             // migrated in-memory BO-B (cached snapshot) + LocalKms.fromSeed + FieldCrypto + system DEKs + ids, one FakeClock
  await insertGrantee(t);                // Banco A + branches (reference copies)
});
afterAll(() => t.close());

it('works', async () => {
  const b = await insertBorrower(t);     // active borrower + DEK (app_auth) + first device + session
  const c = await grantConsent(t, b, { scopes: ['identity:verified'], children: ['repayment_reporting'] });   // real consent_append_grant
  const n = await t.db.withRole('app_system', claims.system('test'), (tx) => tx.one<{ n: number }>(sql`SELECT count(*)::int AS n FROM consent_state`));
  expect(n.n).toBe(2);
  t.clock.advance('24h');                // app_now() follows the fake clock
});
```
- **Databases:** `openMigratedDb({ plane?, clock?, launchMode?, watchdog? })` = `openTestDb({ migrated: true })`: a fresh in-memory DB from the plane's fully migrated snapshot, built once per migration set and cached at `var/test-cache/<plane dir>-<sha>.tar.gz` (atomic write; stale snapshots are deleted). `openTestDb()` without `migrated` gives an empty DB with the plane's roles (A1 style, for DDL fixtures). `migratedSnapshot(plane)` returns the Blob.
- **Planes:** `openTestPlane({ plane?: 'BO-B' | 'BO-A' | 'control', clock?, seed?, watchdog? })` → `{ plane, db, kms, crypto, clock, ids, close }`. Same seed ⇒ same keys in every process; planes always differ. Several planes in one test: share the `clock` and use `planeCrypto([t1, t2])` for a FieldCrypto routed by plane (each plane's own KMS, as `main.ts` builds it).
- **Claims:** `claims.system(job)`, `claims.auth()`, `claims.public({ promoter_user_id? })`, `claims.borrower(id, { sessionId, deviceId, … })`, `claims.lender(lenderId, actorId, { actorType?: 'lender_user' | 'api_client', consent_id? })`, `claims.staff(staffId, rolesCsv, { review_item_id?, support_case_id?, emergency_grant_id? })`, `claims.org(orgUserId, orgId, orgKind, rolesCsv)`, `claims.gateway()`; `borrowerClaims(fixture, extra)` for a fixture's session/device.
- **Fixtures** (`test/harness/fixtures.ts`, synthetic only): `insertGrantee(t, lender?)`, `insertBorrower(t, { id?, phone?, status? })`, `insertCompletedStepUp`, `insertPinProof`, `consentRecord(...)` (a §7.2 record), `grantConsent(t, b, { scopes?, children?, days?, applicationRef? })`, `revokeConsent(t, b, consent)`. They go through the real SQL entry points (`consent_append_grant`, `consent_append_revoke`).
- `adminSql(db, text, values)` / `adminExec(db, script)` (superuser, bypasses RLS) for fixtures and assertions; `makeTempVault(planes)` → `{ root, cleanup }` for real vault files; `createFakeClock()`; `REPO_ROOT`.
- Determinism: no network, no wall-clock sleeps (drive time with `FakeClock.advance/set`; pass the clock as the watchdog `timers` to fire it), in-memory DBs, port 0. Each test file gets its own PGlite (loaded from the snapshot, no migrations run); share one per file in `beforeAll`.
- Test files: `test/foundation/**` (foundation), `src/modules/<key>/test/**` (modules). Name them `*.test.ts` / `*.test.tsx`.

### 9.1 Harness pieces for HTTP, auth and the API (stage A3)

```ts
import { openTestEdge } from '../harness/edge.ts';
import { mountTestAuthRoutes, signUp, loginKnown, loginNewDevice, takeCsrf, parsed } from '../harness/borrowerFlows.tsx';
let t = await openTestEdge({ apiRoutes?, auditActions?, templates?, providers?, config?, tls? });   // BO-B + control on one FakeClock + createEdge()
const b = t.browser('web');                     // cookie jar over app.request(); also 'partner' | 'console'
mountTestAuthRoutes(t);                         // JSON stand-ins for /crear*, /entrar*, /s/inicio, /s/compartir (step-up) — tests only
const id = await signUp(t, b, '+59170000101');  // BotGuard token aged 4 s, OTP from t.outbox, DEV_PIN
await t.runNotify();                            // one notify.dispatch pass (SMS fallback needs a second pass)
```
- `TestEdge`: `{ clock, bob, ctl, plane, control, crypto, config, audit, outbox (MemoryOutbox: all(), last(to), otpFor(phone)), alerts (RaisedAlert[]), kicks (job names), edge, browser(kind), runNotify(), close() }`.
- `TestBrowser` (`test/harness/http.ts`) sends `Origin`, `Sec-Fetch-Site: same-origin` and a mobile UA on POSTs, keeps `Set-Cookie`, and takes the CSRF token from any rendered `name="_csrf"` field; JSON stand-ins return `csrf`, which `takeCsrf(b, res)` copies. After a login the token binding changes (flow → session): GET a page first.
- `socketEnv({ remoteAddress, getPeerCertificate })` fakes @hono/node-server's socket for `app.request()` (client IP, TLS client certificate).
- `SoftwareAuthenticator` (`webauthn.ts`): `createCredential(options, origin, { uv? })` → RegistrationResponseJSON, `getAssertion(options, origin, { uv?, counterDelta? })`; `optionsFromHtml(html)` reads a page's `data-options`, `hiddenValue(html, name)`.
- `testCerts()` (`certs.ts`): the cached test PKI (`ca`, `server`, `bancoaClient`, `webhookClient`, `mockBancoAServer`, `rogueCa`, `rogueClient`, `expiredClient`) in `var/test-cache/certs/`; `tlsRequest({ url, ca, cert?, minVersion?, maxVersion? })` for real TLS calls.
- `TestApiClient` (`apiClient.ts`): `new TestApiClient({ clock, baseUrl: t.edge.origins.api, cert, signingKey, transport: { app } | { listenerOrigin, ca } })`, `request({ method, path, token, purpose, applicationRef, body, idempotencyKey, sign, nonce, created, interactionId, tamper })`, `token(consentId | null, { scope?, clientId? })`; `seedBancoAApiClient(ctl.db, cert)` inserts the org, `bancoa-pilot`, its active cert (x5t) and request/report keys. The token endpoint allows 30/min (burst 10): advance the fake clock between many token requests.

### 9.2 createTestPlatform — the default for module tests (stage A4)

```ts
import { createTestPlatform, type TestPlatform } from '../../../../test/harness/createTestPlatform.ts';
import { expectAudit, expectNoPII, expectProblem } from '../../../../test/harness/assertions.ts';
let t: TestPlatform;
beforeAll(async () => { t = await createTestPlatform({ modules: ['consent'], fakes: 'others' }); });   // listeners: [] to skip real ports
afterAll(() => t.close());

it('Juana shares with Banco A', async () => {
  const juana = await t.asBorrower('juana');                 // live session on her own trusted device (cookie jar, in-process)
  const page = await juana.browser.get('/s/compartir');      // your module's page, through the real middleware chain
  const ana = await t.asOrgUser('ana');                      // real invite flow + software passkey (UV); ana.login({ uv: false }) is rejected
  const api = t.apiClient('bancoaPilot');                  // mTLS cert + RFC 9421 signer; 'rogue' | 'expired' for negative tests
  await t.runJobs(); await t.drainEvents(); await t.runNotify();
  t.clock.advance('24h');                                    // SQL app_now() follows the fake clock
  expectNoPII(t.outbox.all().map((m) => m.text));
  await expectAudit({ db: t.planes[0].db, action: 'consent.granted', subject: juana.borrowerId });
});
```
- Options: `modules` (`[...]` or `'all'`; modules not listed are replaced by their stub manifest and **never imported**, so a
  broken sibling module cannot break your tests), `fakes: 'others' | 'none'` (fakes for every service whose owner is not in
  `modules`; `'none'` ⇒ `ServiceUnavailableError`), `planes` (default `['BO-B']`, nn03 adds `'BO-A'`), `seed: 'personas' | 'none'`,
  `launchMode` (`'pilot'` only relabels the config; the DB keeps following the fake clock), `startAt`, `listeners` (default
  web, partner, console, api on port 0), `config` overrides, `manifests` (foundation tests only).
- `t.p` is the whole `Platform` (createPlatform result: `edge`, `scheduler`, `dispatchers`, `gates`, `settings`, `reviews`, …);
  `t.platform` / `t.services` / `t.context(key)` give what a module sees; `t.plane`, `t.control`, `t.planes` (TestPlane with
  `db` for `adminSql`), `t.outbox` (MemoryOutbox), `t.siem`, `t.webhooks.sent` (recording transport, no network), `t.sql(plane, text, values)`.
- `asBorrower(persona, { device: 'own' | 'new' | 'staff' })`: the persona row is created on demand (same rows signup writes,
  PIN = `DEV_PIN`, `is_synthetic`) unless the onboarding seed made it; the session is minted directly (the login pages belong to
  onboarding). The client has `browser`, `borrowerId`, `deviceId`, `sessionId`, `claims(extra?)`, `stepUp(action, actionHashHex)`
  (a completed PIN+OTP proof, as `/s/confirmar` leaves it) and `pinProof(purpose)`.
- `runJobs({ names?, until? })`: one deterministic scheduler pass; `names` runs those jobs now; `until` sets the clock first
  (cron catch-up runs the latest missed fire). `drainEvents()` dispatches until no event is pending.
- `contractEnv(key)`: the environment for the shared contract suite of a service you own (§28).
- `pageWeight({ path, html }, fetch, { camera?, home? })` (`test/harness/pageWeight.ts`): gzip sizes, requests, scripts, fonts,
  third-party URLs, 3G time; `report.violations` must be `[]` for every borrower page (§10.9).
- `expectNoPII(body, { allowMoney?, allowNames? })`, `expectAudit({ db, action, subject?, consentId?, outcome? })`,
  `expectProblem(res, code, status?)` (`test/harness/assertions.ts`).

## 10. Schema, grants and RLS (§4)

- **Files:** control `0001_roles` … `0010_checks`; BO-B `0001_roles` … `0019_views`, `0020_inventory_comments`, `0028_grants`, `0029_policies`, `0030_checks` (0021–0027 reserved). Generated (never edit): control `0004_grants`, `0008_inventory_comments`; BO-B `0020`, `0028`, `0029`. After changing `policyMatrix.ts` or `inventory.ts` (Phase A only): `npm run db:gen-policies` (`-- --check` reports stale files; `schema.test.ts` fails on drift).
- **Matrix** (`policyMatrix.ts`): per table × role a list of `S(pred?, cols?)`, `I(pred?, cols?)`, `U(pred?, cols?, check?)`, `D(pred?)`. Predicates are SQL with macros `@own`, `@stf`, `@lend(type, tier)`, `@lend*`, `@lender`, expanded per table (`borrowerCol`, `borrowerVia`/`lenderVia` for parent EXISTS). "U/D imply S". `expandMatrix()` is what the generator writes and what `policy-matrix.test.ts` compares (table, column, view, sequence and function privileges, both directions; one policy per granted command; RLS forced everywhere; append-only never U/D/TRUNCATE).
- **Inventory** (`inventory.ts`): per table `{ purpose, retention, class, lender_scope?, columns: { col: overrides } }`; every `*_enc` column must say `enc: 'b' | 's'`. The generator reads the real column list, so a new column without an entry still gets the table defaults.
- **Claim helpers** (both planes): `app_claim(name)`, `app_uuid(name)`, `app_now()`; BO-B `app_borrower_id()`, `app_lender_id()`, `app_staff_id()`, `review_queues_for(roles)`; control `app_has_role(role)`, `app_is_platform()`. Access helpers (BO-B `0016_access_fns`, SECURITY DEFINER): `access_logged(b)`, `lender_consent_covers(b, type, tier)`, `lender_consent_active(b)`, `staff_can_access(b)`, `reporting_authorized(loan)`.
- **Never** write SQL that depends on the session time zone (it is UTC): La Paz dates use `AT TIME ZONE 'America/La_Paz'`; ISO strings use `iso_ms(ts)`.
- **SQL entry points** (SECURITY DEFINER; bytea inside jsonb arguments = lowercase hex; each validates the row against the role and claims):

| Function | EXECUTE | Notes |
|---|---|---|
| `audit_append(event jsonb, payload bytea, reason_text_enc bytea = NULL)` → `(o_seq, o_hash)` | all | use `AuditService`, never directly |
| `checkpoint_append(ledger, payload, signature)` | app_system / ctl_system | `createCheckpoints()` |
| `consent_append_grant(record jsonb, payload bytea)` | app_borrower | claims `step_up_id` (completed, this session+device, action hash = `draft_hash`); children in the same tx; an assisted `confirmation.assisted.request_id` must be claimed by the caller and becomes `granted` |
| `consent_append_revoke(record, payload)` | app_borrower | `borrower_request` needs claim `pin_proof_id` (purpose `consent.revoke`); `abuse_report` needs only the session; children end through the trigger |
| `consent_append_completed(record, payload)` | app_lender | `final_decision` (an approved/rejected decision exists) or `referral_created` (referral inserted in this tx) |
| `consent_append_system(record, payload)` | app_system | `expired/expiry` (only after `expires_at`), `revoked/{abuse_report,account_deletion,device_compromise}`, children `completed/loan_closed`, `expired/no_loan` |
| `event_emit(name, payload jsonb, event_id uuid = NULL)` → uuid | all | use `EventBus.emit` |
| `notify_enqueue(p jsonb)` → uuid | all | `{id, borrower_id, to_phone_enc, to_phone_bidx, channel, template_id, template_version, params, rendered_text, status: queued|blocked_by_guard, guard_reason?, dedupe_key, next_attempt_at?, short_link?: {code, target_path, expires_at}}`; a borrower notifies only itself; same dedupe_key ⇒ same id |
| `webhook_enqueue(p jsonb)` → uuid | app_borrower, app_lender, app_system | `{id, lender_id, event_id, event_type, consent_id, payload, dedupe_key?}`; `consent_seq` assigned per consent |
| `receipt_append(p jsonb)` → uuid | app_borrower, app_lender, app_system | `{id, receipt_code, consent_id, ledger_seq, event_type, borrower_id, payload (hex JCS with receipt_code, consent_id, ledger_seq, record_hash), signature (hex), key_id, notification_id?}` |
| `rate_take(key, capacity, refill_per_sec, cost = 1)` → `(allowed, retry_after_s)` | all | key prefix by role: `auth:` `brw:` `lnd:` `stf:` `pub:` (app_system any); app clock |
| `idem_lookup(key, method, path, request_hash)` → `(hit, hash_match, status_code, response_body_enc)`; `idem_store(key, method, path, request_hash, status, body_enc)` → bool | app_lender (api_client) | 24 h |
| `next_yearly_ref(kind 'RC'|'PA', year)` → bigint | app_borrower, app_lender, app_staff, app_public, app_system | use `IdService.trackingNo/applicationRef` |
| `share_code_resolve(code_hmac)` → `(borrower_id, application_id)` | app_lender | nothing for unknown/expired/locked codes |
| `public_verify_certificate(public_id, code_hmac, file_sha256, channel, ip_hmac, ua)` → `(result, certificate_id, borrower_id, issued_at, expires_at, public_summary, snapshot_hash, certified, file_match)` | app_public | result ∈ authentic/expired/revoked/superseded/not_verified/locked; writes certificate_verifications (bad_code lock: trigger) |
| `token_issue(p jsonb)` → `(token_id, expires_at)`; `token_lookup(token_hash)` | app_lender (api_client) | consent tokens: scopes ⊆ consent, purpose/application_ref equal, TTL ≤ consent; lookup returns the live consent status |
| `consent_request_claim(request_id, secret_hmac, via 'qr'|'code', claimer_hint)`; `consent_request_decline(request_id)` → bool | app_borrower | targeted requests only for their target; 5 wrong QR nonces lock |
| `consent_request_target(request_id, {phone_bidx}|{share_code_hmac}|{borrower_id})` | app_lender | returns nothing either way |
| `support_code_redeem(code_hmac)` → support case id or NULL | app_staff (support_agent) | 8 h case |
| `recovery_attest(request_code_hmac, ci_bidx, org_id)` → bool | app_lender (lender_user), app_staff (field_agent) | |
| `complaint_public_create(p)`, `complaint_public_track(tracking_no, check_code_hmac)` | app_public | |
| `complaint_confirm({complaint_id} | {whatsapp_inbound_id, complaint:{…}})` → uuid | app_borrower | |
| `ticket_link(gremio_code, ticket_no)` → uuid | app_borrower | `promoter_ticket_list(promoter_user_id)` (app_public with the `promoter_user_id` claim) → `(ticket_no, status, created_on)` |
| control: `org_invite_lookup(token_hash)`, `webauthn_challenge_lookup(id)` | ctl_public | pre-auth lookups |

- **Triggers:** `forbid_mutation` on every §4.5 append-only table (even the superuser); `guard_columns` on documents, data_items, obligations (free while `draft`), identity_images, certificates, identity_checks (frozen when decided), and in control on settings_change_requests, emergency_access_grants, access_reviews, access_review_items; `data_items_doc_gate`; `review_two_person`; `share_code_attempt`; `sod_check` (control org_users); `chain_link_check` + `consent_project` on the ledgers.

## 11. Audit (§18)

```ts
const audit = createAuditService({ registry: createActionRegistry(MODULE_MANIFESTS), crypto, clock, ids, dbFor: (plane) => dbs.get(plane) });
await audit.append(tx, { action: 'auth.borrower.pin_changed', outcome: 'success', actor: { type: 'borrower', id: borrowerId }, subjectBorrowerId: borrowerId });
const accessEventId = await audit.recordDataAccess(tx, { action: 'lender.portal.applicant.view', outcome: 'success',
  actor: { type: 'lender_user', id: orgUserId, orgId: lenderId, label: 'Banco A · Ana P. · Agencia 16 de Julio' },
  subjectBorrowerId, consentId, purposeCode: 'loan_evaluation', dataScopes: ['income:verified'] });   // BEFORE reading: RLS needs it
```
- Every action must be declared (`FOUNDATION_AUDIT_ACTIONS` or a manifest's `auditActions`): category, `requires`, `detailKeys`, `visibleToBorrower`, `borrowerTextEs` (placeholders `{actor} {scopes} {when} {date} {time} {purpose}`; required for visible non-data_access actions). Duplicates are a boot error (`createActionRegistry` throws).
- `details`: declared keys only; values are ids/codes (`^[A-Za-z0-9][A-Za-z0-9_.:/#-]{0,79}$`, no 7+ digit runs, no `@`, no money), safe integers, booleans or null. `reasonText` is sealed `ENC(s:audit)`; its SHA-256 is in the payload. `visibilityHoldUntil` ≤ 90 days.
- The DB checks the actor against the role: app_borrower logs as itself (or `system`), app_lender as `lender_user|api_client` with `actor.id` = claim `actor_id` and `actor.orgId` = the lender, app_staff as itself, app_public as `public|promoter`; `system` without an id is always allowed. A borrower logs only about itself. The control plane never takes `subjectBorrowerId`/`reasonText`.
- `appendDetached(plane, ev, { requestId? })` opens its own app_system/ctl_system tx: call it **after** the request transaction (inside an open tx on the same plane it throws `NestedTransactionError`).
- The payload is the flat JCS object of the columns (+ `v: 1`); `audit_append` refuses a payload/jsonb mismatch or unknown keys. `recorded_at` = `app_now()`.
- `createAccessLogService({ registry })`: `list(tx /* app_borrower */, { afterSeq?, limit })` (newest first, from view `borrower_access_log`), `toLines(entries)` → `{ seq, dayEs, lineEs }`, `render(entries)` (Hono JSX, grouped by day).

## 12. Ledgers (§7.3-7.4, §18.3-18.4)

- `createCheckpoints({ db, plane, kms, now })`: one signed checkpoint per La Paz day (by `recorded_at`) up to yesterday, for `audit` (+ `consent` on data planes); empty days included; idempotent. `archiveSegments({ db, plane, objects, crypto, kms, alerts? })`: WORM `audit-archive/<plane>/<ledger>/<date>.jsonl` + `…/checkpoints/<date>.json` (`PublishedCheckpoint`), sealed under system DEK `archive`; segment hash mismatch ⇒ A13, nothing written.
- `verifyLedgers({ db, plane, kms, objects?, crypto?, ledgers?, from?, witnessDir?, checks?, stopAtFirst? })` → `{ ok, ledgers: [{ ledger, records, checkpoints, lastSeq, segmentsChecked, segmentsMissing }], failures: [{ ledger, check 1-9, seq?, periodDate?, message }] }`; `describeReport(report)` for one line. Runs as the plane's system role in pages, so the console and `consent.integrity_audit` can call it.
- `npm run audit:verify [--plane BO-B|control|all] [--ledger audit|consent|all] [--from YYYY-MM-DD] [--witness dir] [--json] [--demo-tamper]` (stop the dev server first). Exit 0/1/2.
- Consent records (§7.2): fixed key set; scopes sorted and unique; `occurred_at` within ±5 min of `app_now()`; end records copy the grant's identity, purpose, scopes, duration and text. The DB builds the children's cascade revocations itself (`jcs_text`).

## 13. Objects (§3.4)

- `new LocalObjectStore({ root: <plane objectsDir>, clock })` implements `ObjectStore`. Keys: `seg(/seg)*` of `[A-Za-z0-9._-]` (no `..`). `put` refuses an existing key (`ObjectExistsError`); WORM buckets (`documents`, `certificates`, `audit-archive`, `exports`, `repayment-files`, `evidence`) get `retainUntil` (default `retainUntilFor(bucket, now)`), files 0444, and `delete` refuses while `retainUntil > now` or under legal hold (`ObjectLockedError`); lifecycle buckets (`kyc-raw` 90 d, `uploads-staging` 24 h) get `deleteAfter` and `expire(bucket, now?)` deletes them (legal hold wins). Every `get` re-checks the ciphertext SHA-256 (`IntegrityError`).
- Always store `FieldCrypto.sealObject()` output: `put(bucket, key, sealed.ciphertext, { sha256Hex: sealed.sha256Hex, contentType, dekWrapped: b64url(sealed.dekWrapped) })` (or keep `dekWrapped` in the owning row when it has a column).

## 14. Jobs (§3.5)

- `new Scheduler({ clock, planes: () => dataPlaneHandles, control, extras?, alerts?, onFailure? })`, `register(jobDef)`, `runDue()` (one deterministic pass; tests), `runNow(name, { runKey? })`, `kick(name)` (= `JobsService.kick`), `eventJobHandlers()` (give them to the dispatcher), `start()` / `stop()` (real timers, main.ts).
- `JobDef.plane: 'data'` runs once per enabled data plane (bookkeeping in that plane's `job_runs`); `'control'` runs once (control `job_runs`). Cron is 5-field La Paz wall time; the latest missed fire runs at the first pass (boot catch-up). Recorded runs: `job_runs(job, run_key)` UNIQUE, retry with backoff 10 s·2^(n−1) ≤ 1 h, max 6 attempts, A15 at the third failure. **Pollers** (`every` < 1 min or `queue: true`) are not recorded: their own cursor / row status must make them idempotent. `onEvent` jobs: one run per `runKey(ctx with event)` after `debounce` (in memory; keep a nightly fallback).
- `runKey` must be a stable function of the schedule (`laPazDate(now)`, `backupSlot(now)`, a subject id …).
- `foundationJobs({ crypto, clock, ids, alerts?, dispatcherFor, allPlanes, backup? })` → `events.dispatch`, `cleanup.ephemeral` (:07 hourly), `ledger.checkpoint` (00:05), `audit.archive` (00:15), `keys.rotation_check` (03:30, A22 > 365 d), and with `backup`: `backup.snapshot` (every 15 min, `var/backups/<plane>/<slot>.pgdump.enc`, 35 d) and `backup.restore_test` (day 1 04:00; G07 evidence).

## 15. Events (§20.5)

- `const events = createEventBus({ jobs, ids }).forProducer('consent')`; `await events.emit(tx, 'consent.granted', payload)` writes `domain_events` in the caller's tx (rolled back with it) and kicks `events.dispatch` after commit. `forProducer` enforces `EVENT_PRODUCERS`; payloads are ids, codes, safe integers, booleans, null and arrays/objects of those (no free text, no 7+ digit runs), ≤ 4 KiB.
- `createDispatcher({ db, plane, handlers: () => [...moduleHandlers, ...scheduler.eventJobHandlers()], contextFor, clock, alerts?, maxAttempts? })`: per-handler cursor `event_consumers(handler, last_seq)`; one event per app_system tx (handler + cursor commit together); failures retry next pass; after `maxAttempts` (5) the event is skipped and A15 raised. Handlers must be idempotent by `event_id`.

## 16. Reference content (§3.6 step 4)

- `content/reference/benchmarks.bo-b.2026-10.json`: `{ version, effective_from, source_label, rows: [{ category, hh_min, hh_max, p10_centavos, p50_centavos, p90_centavos }] }` → table `benchmarks`.
- `content/reference/shock-periods.bo-b.json`: `{ periods: [{ code, name_es, kind, region, start_date, end_date, params (integers, ppm), source_label, approved_ref }] }` → `shock_periods`.
- `content/reference/holidays.bo.2026-2027.json`: `{ years, holidays: [{ date, name_es, scope: national|department }] }` → business days (Mon–Fri minus these).
- All synthetic placeholders; `loadReferenceContent` (src/platform/reference) inserts them idempotently as app_system at every boot (the versioned tables are append-only); `ReferenceDataService` serves them from memory (§26).

## 17. HTTP apps and page routes (§19.1, §20.1)

- One Hono app per listener (`createApp(kind)`); the global chain is `requestId → hostCheck (421) → secureHeaders (CSP nonce) → waf-lite → listener body cap → IP-prefix rate limit → session (soft load)`; each route registered through the **RouteBuilder** adds `bodyLimit (route, default 16 KB) → csrf → guard → validation → handlers`. Never call `app.get/post` directly from module code: use `r.get(ROUTES.x.y, meta, ...handlers)` in your `RouteRegistrar` (`(r, ctx) => void`). The builder refuses a route of another app or owner, a non-constant path, `guard: 'org'` without `permission`, and duplicates (boot errors).
- `PageRouteMeta.guard`: `public` (none), `pre_auth` (pre-auth flow cookie + CSRF token for forms before login), `borrower` (session; 120 req/min), `borrower_consent_capable` (+ device checks), `org` (+ `permission`). Handlers are `async (c) => Response` (`MiddlewareHandler<AppEnv>`).
- **Input:** declare `schema: { params?, query?, body? }` with `v.*`; read the parsed values with `validated(c)` (`src/platform/http/context.ts`). Form bodies have `_csrf`, `_bt`, `sitio_web`, `_pow` stripped before the body schema runs. JSON bodies get `checkJsonLimits`.
- **Pages:** render with `renderPage(c, <LayoutBorrower c={c} title="…">…</LayoutBorrower>, status?)` (doctype added; layouts in §27). Put `<Csrf c={c} />` in every form. Scripts only with `<Script c={c} src=… />` or the layout's `scripts` prop (src + nonce); no inline script/style (CSP, static check). Data for scripts goes in `data-*` attributes (escaped by Hono JSX). `FoundationPage` (views.tsx) is kept only for test stand-ins.
- **Errors:** throw `AppError` subclasses; never build error pages yourself. 401 → `/entrar?next=<path>` (GET, `^/s/` on web, `^/(p|g)/` partner, `^/c/` console); 403 `permission.denied` / 404 → the same "No encontramos esta página." page with status 404; `csrf.*`, `consent.*`, `auth.*`, `stepup.*` 403s keep their own Spanish message; 429 has `Retry-After`; 500 shows only "Código: req_…". `Accept: application/json` (polling) gets `{ error, message, request_id }`. Unknown errors are logged by name with the route pattern, never their message.
- **Headers** are set by the platform (§19.2, exact CSP). A handler serving a display copy or PDF inline sets `Content-Security-Policy: sandbox; default-src 'none'` itself (`SANDBOX_CSP`) and the platform keeps it; hashed static files set their own `Cache-Control`. `no-store` is automatic on `/s/*`, auth pages, `/r/*`, `/verificar*`, every partner/console/api/devtools response.
- **Cookies** (`COOKIES` in `cookies.ts`): always `__Host-`, HttpOnly, Secure, Path=/: web `pa_sid` (Lax), `pa_dev` (400 d), `pa_flow` (2 h), `pa_staffdev` (30 d); partner `pp_sid`, console `cs_sid` (Strict) and the org pre-auth flows `pp_flow` / `cs_flow`. Use `readCookie` / `writeCookie` / `clearCookie`.
- **CSRF** tokens are bound to `sid:<session id>` or to the pre-auth flow (`flow:<sha256 of the flow cookie>`); `Origin` and `Sec-Fetch-Site` are checked when present. `/hooks/*` on web is exempt (provider-signed). JS may send the token as `X-CSRF-Token`.
- **Static files of a module:** `r.static()` serves `src/modules/<key>/static/**` at `/static/m/<key>/…` (hashed names `name.<8 hex>.ext` immutable); `staticPath(key, file)` gives the hashed URL.
- **Outbound calls** (adapters): `outbound.call('kyc' | 'bancoa' | 'messaging' | 'signer' | 'webhook:<lender>', (signal) => …)` — timeouts §3.7, breaker 5 failures / 60 s / one half-open probe; `BreakerOpenError` and `AdapterTimeoutError` are 503 with "El servicio está lento. Guardamos tu avance y te avisaremos." (`err.service_slow`): catch them and queue the step.

## 18. Security helpers (§19, §6.1)

- Rate limits: the IP front limiter is automatic; business limits use `rateTake(tx, key, capacity, refillPerSec)` / `rateTakeOrThrow` (SQL `rate_take`, key prefix by role: `auth:` app_auth, `brw:` app_borrower, `lnd:` app_lender, `stf:` app_staff, `pub:` app_public; app_system any). Key velocity counters by HMACs (`crypto.bidx('ip', ip)`, device hashes), never plaintext. `RateLimitedError(retryAfterS)` → 429.
- BotGuard (signup): the form needs the render token `_bt` and the empty, hidden honeypot `sitio_web`: `const f = botFormFields(c)` (`src/platform/auth/borrower/index.ts`) → `<input type="hidden" name={f.tokenField} value={f.token}/>` + `<input name={f.honeypotField} class="hp" tabindex="-1" autocomplete="off"/>` (token valid 3 s – 2 h); `borrowerAuth.flows.start(c, 'signup', …)` checks both (and the A08 velocity) itself. PoW is off unless enabled.
- `staticGeoIp.lookup(ip)` (org logins only; private/loopback = BO/El Alto, 198.51.100.0/24 = PE, 203.0.113.0/24 = ES). Never for borrowers.
- `net.ts`: `canonicalIp`, `ipInCidr`, `clientIp(remote, xff, trustProxyCidrs)`, `isNonPublicIp`. `pki.ts`: `createDevPki`, `issueCert`, `writeDevPki/readDevPki`, `certThumbprintS256`, `createDevPdfSignerP12` (`npm run setup` writes var/certs and the dev signer with them).

## 19. Notifications (§17)

```ts
await db.withRole('app_system', claims, async (tx) => {
  const link = await platform.notify.shortLink(tx, borrowerId, '/s/mis-datos/consentimientos/' + consentId);   // reserves the code
  await platform.notify.enqueue(tx, { templateId: 'CONSENT_GRANTED', params: { lender_name: 'Banco A', short_link: link },
    to: { borrowerId }, dedupeKey: `consent_granted:${consentId}` });                    // same tx: the link is inserted with the row
});
```
- Templates live in your module's `templates.ts` and reach the registry through `manifest.notificationTemplates` (`{ id, version, channels, params: { name: SafeParamKind }, text: { whatsapp, sms, smsShort? } }`). Boot refuses: kinds outside `short_link | lender_name | date | time | tracking_no | otp` (`otp` only in OTP_CODE), undeclared or unused placeholders, stray braces, literal runs of 4+ digits, worst-case renderings that trip the guard or the DB CHECK, SMS over 160 GSM-7 characters without a fitting `smsShort`, duplicate ids. Do not add the footer: the renderer appends it.
- Param values: `date` `dd/mm[/aaaa]` (`formatDateEs(...)`), `time` `HH:MM` (`formatTimeEs`), `lender_name` an exact `grantees.display_name`, `tracking_no` `RC-YYYY-NNNNNN`, `short_link` a code reserved by `notify.shortLink(tx, …)` **in the same transaction** (target `^/(s|reclamos)/…`, 30 d, one per notification). Anything else → `blocked_by_guard` (row text `[bloqueado]`, reason code, audit `notification.blocked_by_guard`, A15) and nothing is sent; `enqueue` returns `{ notificationId, status }`.
- `to: { borrowerId }` decrypts the account phone under the caller's role: use app_system (event handlers), app_auth (pre-auth) or app_borrower (itself). Lender/staff/public roles notify through an app_system event handler. `to: { phoneE164 }` only before an account exists. Same `dedupeKey` ⇒ same row.
- Org e-mails: `platform.notify.enqueueOrg({ templateId: 'APPROVAL_REQUESTED' | 'ALERT_EMAIL', toOrgUserId, params: { link, code?, severity? } })` (its own ctl_system tx; inside one use `enqueueOrgIn(tx, { templateId, toEmail, params })`). Links must point to the partner/console origins.
- `notify.dispatch` (every 2 s + kick after commit) sends WhatsApp first, SMS fallback (OTP: rejection or 30 s undelivered; others: rejection or 120 s), 6 attempts with backoff. Mock provider: numbers ending in 9 have no WhatsApp, ending in 8 fail once; receipts immediate. Inbound WhatsApp / receipts are signed with `X-Mock-Signature` (`provider.sign(body)` in tests/devtools); `/hooks/mensajes` applies receipts; `/hooks/whatsapp` (selfservice) calls `platform.notify.verifyInbound(c)`.
- Every message is also a line in `var/<plane>/outbox.jsonl` (masked recipient); tests read `t.outbox`.

## 20. Borrower authentication (§6.1)

- **Service** (`platform.borrowerAuth`, `BorrowerAuthService`; implementation `PlatformBorrowerAuthService` adds `currentFlow(c)`):
  - signup: `flows.start(c, 'signup', { phoneE164, acquisition? })` → `otp.send(c, { purpose: 'signup', flowId })` → `otp.verify(c, challengeId, code)` (flow → `otp_ok`) → `flows.completeSignup(c, flowId, pin)` (borrower `onboarding` at step `ci_front`, DEK, credentials, first device `trusted` + consent-capable, session cookie, events `borrower.signed_up` / `borrower.device_bound`). A phone already on file → 409 `conflict` (route to login).
  - new device: `flows.start(c, 'login_new_device', …)` → OTP → `flows.completeNewDeviceLogin(c, flowId, pin)` (device `cooling_off`, consent_capable_at = bound_at + 24 h, NEW_DEVICE_ALERT). No account ⇒ the same "PIN no es correcto" answer.
  - known device: `loginKnownDevice(c, { borrowerId, pin } | { passkeyResponse })` → `{ ok } | { ok: false, reason }`. The /entrar page lists the accounts bound to this device cookie itself (app_auth: `borrower_devices.device_hash = crypto.bidx('device', cookie)`).
  - `pin.verify(c, { pin, purpose })` (logged in) → `{ ok: true, pinProofId }` (2 min, single use; revoke = PIN only, allowed on cooling-off devices: pass the id as claim `pin_proof_id` to `consent_append_revoke`; other purposes consume it with `usePinProof(tx, …)`), or `{ ok: false, reason: 'wrong_pin' | 'locked' | 'requires_recovery', attemptsLeft?, lockedUntil? }`. Every wrong PIN counts toward the ladder (5 → 15 min, +3 → 1 h, +3 → 24 h + ACCOUNT_LOCKED, +3 → recovery).
  - `phone.begin(c, newPhone)` / `phone.confirm(c, id, code)`, `changePin(c, newPin)`, `passkeys.registrationOptions/register` (after the matching step-up), `passkeys.loginOptions(c)` (+ `loginKnownDevice({ passkeyResponse })`), `recovery.complete(c, caseId, newPin)`, `devices.list/revoke(tx, …)` (app_borrower), `devices.forgetThisPhone(c)`, `sessions.revokeAll(tx, borrowerId, reason, except?)`.
- **Guards** (`src/platform/auth/guards.ts`): `requireBorrower()`, `requireConsentCapableDevice()` (staff-marked → 403 `consent.staff_device` + A29; cooling off → `consent.device_cooling_off`; hold → `consent.account_on_hold`; the DB checks the borrower status), `requireStepUp(action, async (c) => params, async (c) => summaryEs)`.
- **Step-up pattern** (POST routes only): `r.post(route, { guard: 'borrower_consent_capable' }, requireStepUp('consent.grant', async (c) => ({ draft_hash })), handler)`. Without a proof it opens a challenge and 303s to `/s/confirmar/:id` (PIN, then OTP on the same page); after it the browser comes back with a GET to the same path, where your page shows the final confirm button; the next POST finds the proof in `c.var.stepUp` (`{ id, action, actionHashHex, completedAt, otpChannel }`). Pass `step_up_id: c.var.stepUp.id` in `borrower.claims({ step_up_id })` for `consent_append_grant` (which consumes it); any other consumer calls `useStepUp(tx, c.var.stepUp, now)`. The proof is bound to `stepUpActionHash(action, params)`, this session and device, 10 min.
- `BorrowerCtx.claims(extra?)` gives the app_borrower claims (+ `step_up_id` / `pin_proof_id`). The session is soft-loaded on every web request; `c.var.borrower` is set only for a valid session on its own device.
- Foundation routes: `/s/confirmar/:challengeId`, `POST /salir` (+ `olvidar=1` "Olvidar este teléfono"), `/r/:code`, `/_marcar-equipo`, `/hooks/mensajes`.

## 21. Org-user authentication (§6.2, §15.1)

- Guards: `{ guard: 'org', permission }` in the route meta (or `requireOrgUser({ app, anyRole?, permission? })`), `requireFreshAssertion(maxAgeSec = 300)` before sensitive actions (unmask, second approvals, exports, break-glass, settings, offboarding, gate approval) → 401 → `/entrar?reauth=1` (the passkey prompt refreshes the same session). Missing permission = the 404 page.
- `c.var.orgUser` (`OrgUserCtx`): `can(permission)`, `roles`, `orgKind`, `branchId`, `displayLabel` ('Ana P.'), `officerCode`, `freshAssertionAt`, `claims(extra?)` = ctl_org claims **plus** app_lender (lender), app_staff (platform) or `promoter_user_id` (gremio) claims, so `withRole('app_lender' | 'app_staff' | 'ctl_org', u.claims({ consent_id?, review_item_id?, support_case_id?, emergency_grant_id? }), …)` all work.
- Sessions: partner idle 15 min, console 10 min, absolute 8 h; logout and idle expiry send `Clear-Site-Data`. Logins are passkey-only (discoverable credential, UV required); there is no password or SMS path.
- `platform.orgAuth`: `invite(by, { orgId, email, roles, branchId? })` → `{ inviteId }` (ORG_INVITE e-mail with `/invitacion/<token>`, 72 h) or `{ changeRequestId }` for platform_admin / security_officer / lender_admin roles (two-person; the approved request is applied with `createInvite(tx, …)` by SettingsService's `org_user.role_grant` handler); `requestOffboarding`, `offboard(userId, reason, by)` (one control tx: sessions, passkeys, invites, emergency grants; then BO-B staff-device markers + emergency mirror, retried by `auth.offboard_sync`), `revokeSessions`. Lender admins may manage users of their own org only.
- Foundation routes on partner and console: `/entrar`, `/invitacion/:token`, `POST /salir`.

## 22. Lender API v0 (gateway, §8)

- Declare routes in the lender manifest's `apiRoutes` (`ApiRouteDef`); `createEdge` registers them through the E2 registry: consent/reporting routes need `purpose` + `scopes`, POST routes `idempotent: true`, the path must be a `ROUTES.api` constant owned by lender — otherwise boot fails.
- The gateway runs before your handler: mTLS cert → client (`ctx.client`), IP allowlist, RFC 9421 signature + nonce, rate limits, E1 (token, cnf, consent state read every call, `X-Purpose`, `X-Application-Ref`, scopes), idempotency. Your handler gets an `ApiContext`: `ctx.tx(fn)` (app_lender with lender, api-client actor and consent claims), `ctx.recordAccess(tx, action, scopesReturned, resource?)` **before** any personal-data read (RLS opens only after it; the label is '<lender> (sistema)'), `ctx.readSections(tx, scopes, query?)` (scoped-data providers for the token's scopes), `ctx.params / query / body` (JSON parsed, limits checked; validate fields yourself), `ctx.token`, `ctx.applicationRef`, `ctx.idempotencyKey`, `ctx.interactionId`.
- Return `{ status: 200 | 201 | 202, body, headers? }` or `{ status, problem: ProblemCode, detail? }`; throw `ProblemError(code, detail?)` anywhere. Responses are problem+json with `API-Version: 0.1.0`, `x-fapi-interaction-id` echoed, `Cache-Control: no-store`.

## 23. Webhooks (§8.4)

- Enqueue in the transaction that changes the consent: `await enqueueWebhook(tx, platform.jobs, { id, lenderId, eventId, eventType: 'consent.granted' | 'consent.revoked' | 'consent.expired' | 'profile.updated', consentId, payload, dedupeKey? })` (SQL `webhook_enqueue` numbers `consent_seq` per consent and checks the consent against the role; `profile.updated` only while effective).
- `webhooks.dispatch` (5 s + kick) signs with the plane's webhook key (receivers verify with `/.well-known/jwks.json`), delivers over mTLS to the approved `api_clients.webhook_url`, in order per consent, retries 1 m … 24 h ×3, then `dead` + A14. Body: JCS `{ id, type, created_at, plane, consent_seq, data }`; receivers dedupe by `id`.

## 24. Edge assembly (wired by createPlatform, §25)

```ts
const edge = createEdge({ config, clock, log, ids, planes, control, crypto, audit, events: bus.forProducer('foundation'), jobs: scheduler,
  manifests: MODULE_MANIFESTS, alerts, fraud, readContext: () => ({ platform, services }), contingency, tls: loadEdgeTls('var/certs') });
// PlatformServices: notify = edge.notify, borrowerAuth = edge.borrowerAuth.service, orgAuth = edge.orgAuth.service
for (const m of MODULE_MANIFESTS) for (const kind of ['web', 'partner', 'console'] as const) m.routes[kind]?.(edge.apps[kind].routes(m.key), ctxFor(m.key));
for (const j of edge.jobs()) scheduler.register(j);           // notify.dispatch, webhooks.dispatch, auth.offboard_sync
const listeners = await edge.listen();                       // web/partner/console (+api with TLS material, devtools in dev)
log.warn('boot.unserved_routes', { routes: edge.unservedRoutes().length });
```
- `edge.origins` is mutable (port 0 in tests updates it); everything reads origins at call time.
- Staging / pilot also start the plain-HTTP redirect listener (`config.ports.httpRedirect`, default 80): GET/HEAD → 301 to the HTTPS web origin, other methods → 400 (`RunningListener.role === 'redirect'`).
- Without TLS material (`var/certs`), the api listener and webhook delivery are skipped with a warning.

## 25. Platform assembly: createPlatform, ModuleContext, services (§3.6, §20.1-§20.4)

- `createPlatform(o)` (`src/platform/assembly/createPlatform.tsx`) is used by `src/main.ts` and by `createTestPlatform`. It builds
  the audit service, alerts, scheduler, event bus, settings, reference + legal services, reviews + fraud flags, gates, the edge,
  uploads, lender access and data rights, then one **ModuleContext per module**: `ctx.platform` is the shared PlatformServices
  with `events` bound to your module as producer (emitting another module's event throws `EventProducerError`) and
  `system(label, fn)` bound to `SYSTEM_TX_ALLOWLIST[<key>]` (`SystemTxLabelError` otherwise); `ctx.services` is the registry;
  `ctx.config` is `config.modules.<key>`; `ctx.log` carries `{ module }`. Job runs and event handlers of your manifest get the
  same module-bound `platform`.
- **Services:** each service is built lazily, once, by its owner's factory `manifest.services[k](ownerCtx)`. A service nobody
  implements answers every call with `ServiceUnavailableError` (Phase A); fakes replace them only in tests (`serviceOverrides`,
  refused unless `NODE_ENV=test`). `platform.serviceStatus()` says `real | override | missing` per service.
- **Manifest validation** (`manifestProblems`, boot refuses on any): registry order = `MODULE_KEYS`; title + specRefs; services
  only for keys you own (`SERVICE_OWNERS`); jobs named `<key>.<name>`, unique, plane `data|control`; event handlers `<key>.<id>`,
  unique, known event; review handlers only for your queues (`QUEUE_OWNERS`), one per queue, adverse outcomes flagged; scoped-data
  providers only for your scope types (`PROVIDER_OWNERS`), one per type; home cards / support panels `<key>.<id>`, slot 1-5;
  gate checks for known gates; alert rules (catalog codes, thresholds, `every`); data-rights sections unique, erase step 3-6.
  Routes are checked by the RouteBuilder while mounting (constant, app, owner, guard, duplicates), templates by the notification
  registry, audit actions by the action registry, API routes by the E2 registry — every problem is listed in one boot refusal.
- Mount order: foundation routes (auth, uploads, PWA, statics), then each module's `routes.web|partner|console`, review-handler
  `assets` (on the console builder of the queue owner), devtools (§30). Then every job (foundation + edge + modules) and one
  event dispatcher per data plane.
- Pilot boot (`pilotRefusals`): NO-GO gates (table printed), legal texts without `approved_ref`, no approved ceiling parameters,
  `is_synthetic` borrowers, release manifest missing / unsigned / files changed / not built by an active engineer.

## 26. Shared engines (§24.1 item 13)

| Engine | Use |
|---|---|
| Alerts (`src/platform/alerts`) | `platform.alerts.raise({ rule, severity, dedupeKey, subject, plane? })` — one open alert per dedupe key (repeat = count + escalation), SIEM line, ALERT_EMAIL to on-call security officers for high/critical (+ compliance for A17/A18/A24/A26/A28). `subject` and `dedupeKey` are ids/codes only (`AlertInputError`). Inside a control tx the raise is deferred until it ends. Scheduled rules: declare `manifest.alertRules`; the console's `console.alert_rules` job calls `alertRuleRunner(ctx.platform).runDue(ctx.now)` (thresholds = defaults ⊕ runtime setting `alert.<code>.<name>`, cursor per rule in `alert_rule_state`). |
| Settings (`src/platform/settings`) | `settings.get(key)` (sync cache of `runtime_settings`); `request(by, kind, targetRef, payload)` → change request + APPROVAL_REQUESTED mail; `approve(by, id)` (different person, fresh assertion ≤ 5 min, roles of `SETTINGS_ROLES[kind]`); `reject(by, id, note)`; `onApplied(kind, fn)` for your kinds. Built-in kinds: `alert.threshold`, `ops.mode`, `lender.exports_enabled`, `lender.officer_scope`, `org_user.role_grant`. |
| Reference (`src/platform/reference`) | `reference.grantee(lenderId)` / `granteeByCode` / `branch` / `gremio` / `benchmarks(version?)` / `shockPeriods()` / `shockFor(month)` / `isBusinessDay(date)` / `addBusinessDays(from, n)` — synchronous, from the boot cache (`load()` again after you insert reference rows, e.g. in a seed). |
| Legal texts (`src/platform/legal`) | `legal.current(kind)` / `get(kind, version)` / `history(kind)`. Files: `content/legal/<kind-with-dashes>/<version>.es.md` with front matter `version, effective_from, title, change_summary, approved_ref, summary (JSON), audio_es_ref, audio_ay_ref`; loaded at boot (missing versions only); a changed published version refuses the boot. |
| Gates (`src/platform/gates`) | `gates.evaluate()` (auto-checks: G07 restore evidence, G08 MFA coverage, G09 drill evidence, NN01-NN12 test evidence, NN11 open findings, plus `manifest.gateChecks`), `addEvidence(by, gateId, e)` (PII scan, WORM `evidence` bucket), `approve(by, gateId)` (second person, fresh assertion, auto-check passing). A test_run evidence row with `note IS NULL` counts as passed. |
| Reviews (`src/platform/reviews`) | `reviews.open({ queue, subjectType, subjectId, borrowerId, priority, reasonCodes, slaBusinessDays? }, tx?)` (one open item per subject) / `get(tx, id)`. Your queue's `ReviewHandler` (`outcomes`, `render`, `apply`, `assets?`) is driven by the engine (`p.reviews.engine.take/release/render/decide/counts`, used by the console): it writes `staff.review.view` before `render`, resolves in one app_system tx (`apply` + `review.resolved`), adverse outcomes need two different reviewers. `platform.fraud.raise({ borrowerId, code, severity, evidence, effect?, openReview? })` keeps one open flag per (borrower, code). |
| Uploads (`src/platform/uploads`) | Foundation routes `/s/subidas*` (§10.8 protocol, `static/js/upload.js`). Your module consumes a completed upload outside any transaction with `platform.uploads.readAssembled(uploadId, borrowerId)` (bytes + SHA-256 + sniffed type, re-checked) and marks it with `markConsumed(tx, uploadId)`. Limits per purpose in `UPLOAD_LIMITS`. |
| Lender access (`src/platform/lender-access`) | Portal pages: `platform.lenderAccess.withApplicationConsent(c, applicationId, async (a) => …)` — E3 (loan officer of the branch or risk manager of the lender, consent effective, else 404), `a.recordAccess(action, scopes)` **before** `a.readSections(scopes, query?)` (the scoped-data providers of onboarding/profile/outputs). |
| Data rights (`src/platform/dataRights`) | `platform.dataRights.contributors()` in erase-step order; declare `manifest.dataRights = { section, export(tx, b), eraseStep: 3-6, erase(tx, b) }`. |
| System transactions | `ctx.platform.system('<allowlisted label>', async (tx) => …, plane?)` is the only way a request handler opens app_system (static check + allowlist). |

## 27. UI kit, static assets and PWA (§10, §24.1 item 14)

- Layouts (`src/platform/ui/layouts.tsx`): `LayoutPublic`, `LayoutBorrower`, `LayoutPartner`, `LayoutConsole`, `LayoutFor`
  (picks by listener). Props: `c`, `title` (rendered `<title>` is `"<title> · Perfil Alto"`), `scripts?` (`'/static/js/x.js'` or
  `{ module, src }`; web pages add `swreg.js`; ≤ 2 scripts per page), `refreshTo?`, `bare?` (no nav: one-task screens). Every
  layout has the synthetic banner outside pilot, the scam footer, the nav from `ROUTES` (org navs filtered by permission) and
  logout as a CSRF POST.
- Components (`src/platform/ui/components.tsx`, `Sprite.tsx`, `mask.ts`, `nav.ts`): `TierBadge`, `Masked` (+ `maskName/maskCi/
  maskPhone/maskValue`), `AudioButton`, `Csrf`, `Script`, `Money`, `DateTime`, `PinPad`, `Stepper`, `StatusPage`, `ErrorPage`, `Card`,
  `Field`, `Sprite` (20 icons of `IconName`, always with visible text).
- Shared JS markup contracts (all optional enhancement; pages must work without JS):
  - `webauthn.js`: `<form class="webauthn-login|webauthn-register" data-options={JSON of the options}>` with a hidden
    `credential` input; the script runs the ceremony and submits.
  - `upload.js`: `<form class="upload" method="post" action="/s/subidas/directa" enctype="multipart/form-data" data-purpose data-next>`
    with `<Csrf/>`, a file input `archivo`, hidden `proposito` / `next`, an optional `<progress hidden>` and `<p class="upload-status" role="status">`;
    on success the browser goes to `next?subida=<id>` (the no-JS path does the same).
  - `poll.js`: `<p data-poll="/s/…/estado" data-interval="3000" data-max="60000" data-timeout="…" role="status">` answering JSON
    `{ done, next?, message? }`.
  - `speak.js`: `<AudioButton text={plain} audioSrc? field?/>`; `field` names a hidden input set to `1` when played.
- Module static files: `r.static()` + `staticPath(key, file)`; foundation files resolve to hashed names through the layouts.
  Budgets (§10.9): `app.css` ≤ 12 KB gz (2.9 KB today), sprite ≤ 8 KB, JS ≤ 15 KB per page (camera 20 KB), ≤ 5 requests, no fonts.
- PWA: `/sw.js` (precache = hashed `/static/` + `/offline`, navigations network-only with `/offline` fallback, nothing else cached),
  `/manifest.webmanifest` (from `static/manifest.webmanifest`, hashed icons), `/offline`. Personal pages also send `no-store`.

## 28. Fakes and contract suites (§20.10)

- `createFakeServices({ seed: 'personas' | 'empty', clock })` (`src/contracts/fakes/index.ts`) → every service + `calls` +
  `reset()`; deterministic persona data (Juana's consent PA-2026-000123, certificate CRT-7K2M9QXD3F v2 with K7M2-9QXD, ceiling
  Bs 940; Rosa's 8 statements and Bs 470; Mario Bs 0 + referral REJ_CAPACITY; Luis/Carmen in review); counter UUIDv7 ids;
  every method asserts `tx.role` (`FakeRoleError`). `fakeTx(role)` gives a DB-less transaction handle; `FAKE_REFS` the fixed ids.
- Contract suites: `test/harness/contracts/<service>.contract.ts` export `runContract(make)`. Owners run the same suite against
  the real implementation — the suite asserts persona-seeded facts, so your module's seed hook must create the same rows:
  ```ts
  // src/modules/consent/test/contract.test.ts
  import { runContract } from '../../../../test/harness/contracts/consent.contract.ts';
  import { createTestPlatform } from '../../../../test/harness/createTestPlatform.ts';
  runContract(async () => (await createTestPlatform({ modules: ['consent'], fakes: 'others', listeners: [] })).contractEnv('consent'));
  ```
  `ContractEnv`: `service`, `isFake`, `clock`, `refs` (certificateId/consentId/referralId/documentIds resolved from your seeded
  rows), `tx(role, fn, as?)` (borrower / lender user + consent / staff claims), `borrowerCtx(p)`, `orgUser(p)`, `newUpload?(p)`.
  For app_lender reads the env sets the consent claim; record the access event your RLS needs inside your implementation.
- A fake that passes a suite its real implementation fails is a Phase C defect: fix the real one or (with the orchestrator) the suite.

## 29. Tools, static checks, secrets scan, audit exceptions (§22.3)

- Tools boot the platform without listeners: **stop the dev server first** (the boot holds `var/data/platform.lock`; a second
  process on the same `VAR_DIR` is refused). `setup` and `seed` are dev-only and idempotent; `--reset` wipes `var/data`.
- `npm run static-checks` (and `test/foundation/static-checks.test.ts`): `pglite`, `math_random`, `unsafe_admin` (only
  `src/platform/db/**`, `tools/**`, `test/harness/**`), `module_import`, `fakes_import`, `inline_script` / `inline_style` /
  `raw_html` (non-test `src/**/*.tsx`), `planes_literal`, `untagged_sql`, `eval`, `geolocation`, `third_party_script`, `cipher`
  (AES-256-GCM + `randomBytes(12)` only), `forge_verify` (no node-forge verification outside test/), `test_only` (`.only(`),
  `outward_word` (score/rating/grade/… keys in module api/providers/routes/views), `system_label` (every `platform.system(…)` in
  module code takes a string-literal label of `SYSTEM_TX_ALLOWLIST[<own module>]`; seed files excepted), `system_tx` (no
  `withRole('app_system', …)` in `src/modules/<key>/routes|views/**`: request handlers use `platform.system`), and the copy lint for `copy.es.ts`
  (`copy_length`, `copy_jargon`, `copy_exclaim`). Exempt one line only with `// static-checks: allow <rule> <reason>`.
- `npm run secrets-scan`: PEM blocks, private-key headers, 32/64-byte literals assigned to key-like names, PKCS#12 files.
  Published test vectors: `// secrets-scan: allow <reason>` on the line or the line above.
- `tools/audit-check.ts` (last step of `npm run check`): npm audit high/critical must be listed in
  `docs/security/audit-exceptions.json` (id, package, reason, mitigation, expires, approved_by) and unexpired.
- `npm run docs:inventory` regenerates `docs/privacy/data-inventory.md`; run it after a module escape-hatch migration
  (`-- --check` reports a stale file).

## 30. Devtools for modules (§22.6)

`manifest.devtools = (r, ctx) => { r.get({ app: 'devtools', path: '/m/<key>/x', owner: '<key>' }, { guard: 'public' }, handler) }`
— paths must start with `/m/<key>/`; CSRF + validation apply as on the other listeners (forms need `<Csrf c={c}/>`). Devtools
exists only in dev on 127.0.0.1 and never shows keys, PINs or OTPs. Foundation pages: `/outbox` (+ simulated inbound WhatsApp
signed by the mock provider), `/reloj` (moves the app clock forward; persisted in `var/devtools/clock.json`), `/personas`
(+ invite links from `var/seed/invite-links.json`), `/kyc`, `/webhooks`, `/trabajos` (run any job now).

## 31. Seeds (§22.2)

- `tools/seed.ts` `seedPlatform(platform, …)` creates the platform rows (persona orgs + branches, org users **invited** with fixed
  persona ids and 72 h invites, the `bancoa-pilot` API client with the dev client certificate and fresh signing keys, the BO-B
  grantee / branches / gremio) and then calls each manifest's `seed(ctx)` in `MODULE_KEYS` order.
- `SeedContext`: `personas`, `plane`, `control`, `clock`, `platform` (module-bound), `services`, `system(fn)` (app_system tx labelled
  `seed.<key>`), `asBorrower(persona, (tx, b) => …)` (app_borrower tx; the persona must exist — onboarding seeds borrowers first).
  Every borrower row must have `is_synthetic = true`; use the fixed ids of `src/contracts/personas.ts`; go through the real
  services so CHECKs, RLS, ledgers and audit apply; be idempotent (re-runs change nothing).

## 32. Boot warning and route constants (§2.3 item 3)

The boot prints every `ROUTES` constant no listener serves (`platform.unservedRoutes()`); Phase B removes them module by module,
Phase C turns the warning into a failure. Serve every constant your module owns, through `r.get/post(ROUTES.<app>.<name>, …)`.

## 33. Deviations recorded for Phase B

`docs/progress/design-deviations.md` lists every place the code differs from DESIGN.md (append-only, one line each). Read it
before relying on a detail of §4, §6, §17 or §20.

## Copy

Spanish copy rules (DESIGN §10.11; `tools/static-checks.ts` lints every `copy.es.ts`: sentences ≤ 20 words and ≤ 12 on average, the jargon list, at most one exclamation per string):
- Use **tú**. Short sentences: ≤ 12 words on average, ≤ 20 maximum, one idea each, active voice. Buttons start with a verb ("Confirmar con mi PIN", "Cancelar permiso", "Subir extracto").
- Plain words: *permiso* (not consentimiento, except legal texts), *cuota máxima segura*, *ingreso típico* (not mediana), *deudas* (not obligaciones), *código* (not OTP); tier labels exactly as `TIER_LABELS_ES`. Never in borrower UI: scope, token, KYC, hash (on the certificate: "código de integridad").
- Always say what happens next and how to undo it (`UNDO_HINT_ES`). Errors say what happened plus what to do.
- Formats: `Bs 1.250` · `Bs 1.250,50` · `12/10/2026` · `10:32` (use the `format*Es` helpers).
- Scam footer on every page (`SCAM_FOOTER_ES`) and every message (`MESSAGE_FOOTER_ES`, appended by the notification renderer).
