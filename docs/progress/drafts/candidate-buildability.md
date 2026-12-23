# PerfilQR MVP: Technical Design (Candidate B, "buildability")

| | |
|---|---|
| Source of truth | `MVP_Website_Spec_El_Alto_Pilot.md` v0.1 (Oct 12, 2026). Spec section refs look like **[1.4 D]** or **[F4]** |
| Product codename | `perfilqr`. The UI brand is a placeholder, configurable as `config.brand.name = "PerfilQR"` (the spec gives no name) |
| Plane in scope | `BO-B` only (Bolivia, Profile B, El Alto informal QR merchants) |
| Stack (fixed) | TypeScript 7 (`tsc --noEmit`), tsx 4.23.15, Hono 4.13.9 + `@hono/node-server` 2.1.1 (SSR JSX), PGlite 0.5.8 (PostgreSQL 18.3 WASM), Vitest 5.0.2, node-forge 1.4.0, pdf-lib 1.17.1, @signpdf 3.3.0, qrcode 1.5.4, unpdf 1.8.1, @simplewebauthn/server 14.0.3, Node 24 crypto |
| Lens | Pragmatic systems and buildability. The design is schema-first, with frozen contracts, vertical-slice modules, a harness that lets each module be tested alone, deterministic mocks and a runnable demo |

> **How to read this document.** Sections 1–3 frame the system. Section 4 (schema), 6–8 (auth, consent, API) and 20 (contracts) are normative for Phase A, so the foundation agent implements them exactly. Section 24 is the work breakdown. Section 25 is the traceability matrix. "MUST" marks an enforced rule that has a test. Spanish strings are real UI copy. Identifiers and comments are in English.

---

## 1. Scope and assumptions

### 1.1 Implemented in code (real logic, runs locally)

| Area | What is real | Spec |
|---|---|---|
| Borrower auth | Phone + OTP signup, 6-digit PIN (argon2id + pepper), device binding, 24 h cooling-off for added devices, step-up (PIN + OTP), PIN-only revoke, lockout ladder, proof-of-work bot protection, optional passkeys, in-person and liveness recovery, logout that leaves nothing behind | 1.4 A, F1 |
| Workforce auth | WebAuthn passkeys only (no passwords) for staff, promoters and lender users. Invite-based enrollment, idle and absolute timeouts, fresh-auth for sensitive actions, same-day offboarding, an MFA coverage report | 1.2 #4, 1.4 A/G |
| KYC orchestration | CI front and back plus selfie capture, passive or active liveness chosen by risk, vendor adapter, duplicate detection (CI blind index, vendor face dedupe, phone, device), review queue, two-reviewer rejections, a 90-day raw-image purge with crypto-shredding | 1.4 B, F1 |
| Document pipeline | Magic-byte sniffing, size limits, malware heuristics + EICAR, active-content stripping, SHA-256 at upload, write-once storage, PDF forensics, parsing isolated in `worker_threads`, statement parser, per-value evidence hashes | 1.4 F, F2 |
| Profile | Data items, each with a tier. Banco A pull under a Ley 393 Art. 472 authorization. Obligations, including the full pasanaku model. Essentials with benchmark hints. Corrections and flags, conflict detection, tier-downgrade penalty, round-trip detection | 2.3, F2, 1.4 K |
| Consent ledger | Hash-chained append-only ledger, signed daily checkpoints, state machine, scope vocabulary, purpose binding, 30-day-or-one-application duration, consent-bound tokens, deny-by-default at the gateway, in portal reads and in the database (RLS), immediate revocation + webhooks, receipts, ASFI archive export, assisted handshake, coercion signals | 1.4 D, F4, F5 |
| Certificate | Snapshot, PDF, PKCS#7 signature (dev PKCS#12 labeled "no certificada"), QR, share code, `/verificar` with hash check, verification log visible to the borrower, 30-day validity | 1.4 F, F3 |
| Ceiling v0 | Transparent formula with versioned parameters, a doubled worst-scenario stress, reason codes, reproducibility (inputs hash), DS 5630 handling | 2.5, 1.4 L |
| Lender API v0 | mTLS listener, OAuth2 client credentials (RFC 8705 cert-bound tokens), RFC 9421 request signatures, signed webhooks, IP allowlist, rate limits, idempotency keys, problem+json errors, purpose header, anomaly alerts, repayment intake | 1.4 E, 2.8 |
| Lender portal | Officer, risk manager and lender admin roles. Share-code lookup, profile/certificate/ceiling panels, decisions, assisted consent wait screen, dashboard, watermarked exports (off by default), signed CSV repayment upload, referrals | F6, F7, F8 |
| Console | Role and permission matrix, masked data by default, unmask with a reason, break-glass with approval, separation of duties, quarterly access reviews, review queues with the two-person rule, security-officer read-only views, promoter view, incident register, legal-request register | 1.4 G/H, F9 |
| Support | Public complaint form, WhatsApp entry that opens a draft the borrower confirms after login, tracking numbers, business-day deadlines, in-app support verification code | F10 |
| Platform | Envelope-encryption KMS, field encryption with AAD, blind indexes, Ed25519 signers, tamper-evident audit log, WORM object storage emulation, job scheduler, domain-event outbox, notification guard, security headers and CSP nonces, CSRF, rate limiting, launch-gate interlock | 1.2, 1.4 C/H/I |

### 1.2 Mocked behind adapters (deterministic local implementations)

Every adapter interface is defined in `src/core/contracts/adapters.ts` (§20). The mock is the only implementation in the MVP. Production swaps it through config (`adapters.<name>.impl`).

| Adapter | Mock (owner) | Exact mock behavior | Production target |
|---|---|---|---|
| `KycVendor` | `src/mocks/kyc-vendor/` (kyc) | Picks a scenario in this order: (1) a PNG `tEXt` / JPEG COM marker `x-kyc-scenario=<s>;face=<F>;ci=<n>;name=<..>` in synthetic fixtures, (2) the devtools override for the phone (`/dev/kyc`), (3) default `pass`. Scenarios: `pass` (doc 0.97, face 0.95, liveness 0.96), `low_confidence` (face 0.72), `fail_liveness` (0.10), `fail_document` (0.20), `duplicate_face` (returns `duplicateOfVendorRef`), `blurry` (capture quality error), `vendor_timeout` (sleeps past the adapter timeout). The face index is a JSON file `var/mock-kyc/faces.json`, keyed by the face marker or the image SHA-256. Every result is deterministic for the same input | Vendor with Bolivian CI support (open decision §26) |
| `NotificationProvider` | `src/core/notify/providers/devOutbox.ts` (foundation) | Writes each message to the `notifications` row and to `var/outbox/<date>.ndjson`. Visible at `http://127.0.0.1:8099/dev/outbox`. Fails on purpose for phones ending in `0000` (tests the SMS fallback). Returns `providerMessageId = "dev-" + uuid` | Verified WhatsApp Business (authentication templates) + SMS aggregator |
| `SignatureCertifier` | `src/modules/certificate/signing/devP12.ts` (certificate) | Signs with the dev PKCS#12 `DEV Firma de prueba (no certificada)` from the vault. Returns `certified: false`. The PDF prints "Firma de prueba NO certificada" while `dataMode=synthetic` | AGETIC or a private certifier (§26) |
| `BancoACore` | `src/mocks/bancoa/core/` (profile), served by the mock Banco A process | mTLS. Checks the signed authorization assertion (Ed25519), then returns fixture QR and account history for synthetic CIs in `fixtures/bancoa/clients.json`. Responses are Ed25519-signed by the mock's own key (separate vault dir `.vault-dev/mock-bancoa/`). CIs ending in `99` return 404 `client_not_found`. Header `x-mock-delay-ms` simulates slowness | Banco A core / altoke API (Phase 0 agreement) |
| `MalwareScanner` | `src/modules/documents/scanner/heuristic.ts` (documents) | Verdict `infected` for EICAR, embedded executables (`MZ` + PE header, ELF), ZIP polyglots inside PDF. `suspicious` for PDF `/JavaScript`, `/JS`, `/Launch`, `/EmbeddedFile(s)`, `/OpenAction` with JS, `/AA`, `/RichMedia`, `/XFA`, header not at offset 0, image decompression bombs (> 50 MP). Otherwise `clean` | ClamAV / cloud AV in an isolated container |
| `Kms` | `src/core/crypto/localKms.ts` (foundation) | Root KEKs (32 B) per plane in `VAULT_DIR/<plane>/kek-v<N>.key` (mode 0600). AES-256-GCM key wrap. KEK bytes are never exported from the closure | Cloud KMS with HSM-backed keys |
| `ObjectStore` | `src/core/storage/localWorm.ts` (foundation) | `var/objects/<bucket>/<key>` + `.meta.json`. Object-lock COMPLIANCE emulation: put-if-absent, files chmod 0444, `delete` refused until `retainUntil`, legal hold. Lifecycle buckets (non-locked) are purged by a job | S3/GCS with Object Lock (compliance mode) |
| `SiemSink` | `src/core/alerts/siemFile.ts` (foundation) | Appends alerts and security audit events to `var/siem/events.ndjson`. Critical alerts also go to the dev outbox as e-mail to the security officer | Managed SIEM |
| `GeoIp` | `src/core/auth/geoip.ts` (foundation) | Static CIDR-to-city table (127.0.0.0/8 = El Alto; test ranges = La Paz, Santa Cruz, Madrid) for impossible-travel checks | Commercial GeoIP |

### 1.3 Organizational only: tracked as launch gates + documents

These cannot be coded. Each one becomes a `launch_gates` row (§22.4) with an evidence slot (a file in the WORM `evidence` bucket, SHA-256 recorded). Each has a supporting document or template in `docs/` (§23). `dataMode=real` refuses to boot until all blocking gates pass (§22.4, NN11).

| Gate id | Item | Evidence expected |
|---|---|---|
| `G-ASFI-LETTER` | ASFI sandbox no-objection letter or written counsel sign-off [1.5] | PDF letter |
| `G-PENTEST` | Independent pen test, 0 open critical/high [1.2 #11] | `pentest-summary.json` (schema-validated counts) + report PDF |
| `G-THREAT-DPIA` | Threat model + DPIA reviewed [1.5] | Signed review memo |
| `G-CONSENT-COMPREHENSION` | Merchants explain back what, who, how to cancel [1.5] | Test protocol results CSV (≥ 80 % pass, configurable) |
| `G-BANCOA-REVIEW` | Banco A security and legal review; data clauses signed [1.5] | Signed clauses |
| `G-TABLETOP` | IR tabletop done (every 6 months) [1.2 #12] | Minutes; valid 183 days |
| `G-BACKUP-RESTORE` | Backup restore tested (monthly) [1.4 J] | **Automated**: `npm run backup:restore-test` evidence, valid 31 days |
| `G-MFA-100` | 100 % MFA for staff and lender users [1.5] | **Automated**: `npm run report:mfa` |
| `G-LOGGING-ALERTS` | Logging and alerts live and tested [1.5] | **Automated**: synthetic alert round trip in the last 24 h + audit chain verifies |
| `G-VENDOR-DPA` | Vendor DPAs signed (KYC, cloud, WhatsApp, SMS, certifier) [1.4 O] | One file per vendor |
| `G-MDM` | All officer devices enrolled in MDM [1.4 M] | Device inventory CSV, all `enrolled=true` |
| `G-SECURITY-OWNER` | Named security owner / fractional CISO [1.4 P] | Appointment letter |
| `G-POLICIES` | InfoSec, cybersecurity, data protection, risk, internal control policies + external audit plan [1.4 P] | Policy PDFs |
| `G-COUNSEL-RETENTION` | Retention periods confirmed [3.4] | Counsel memo |
| `G-COUNSEL-CEILING` | Ceiling classified as an affordability tool, not scoring [2.5] | Counsel memo |
| `G-HOSTING` | Hosting region confirmed with counsel/ASFI [1.4 J] | Memo |
| `G-BACKGROUND-CHECKS` | Background checks for everyone with data access [1.4 P] | HR attestation |
| `G-NN-TESTS` | All 12 non-negotiable test files green on the release commit | **Automated**: `var/evidence/nn-results.json` produced by `npm run test:nn` |
| `G-DEPS` | 0 critical/high dependency advisories older than the patch deadline (7 d / 30 d) [1.4 I] | **Automated**: `npm run audit:deps` |
| `G-SECRETS-SCAN` | Secrets scan clean [1.4 I] | **Automated**: `npm run scan:secrets` |

### 1.4 Explicit non-goals (spec 2.2 right column, plus scope guards)

- No native iOS/Android apps. No paid marketing. No SEGIP or Ciudadanía Digital integration (the adapter seam `IdentityAuthority` is declared and unimplemented). No direct integrations with other banks or wallets (uploads only). No pasanaku app (Sommos remains an open decision). No self-report bonds or insurance. No property titles or Profile A (`BO-A` exists only as a **test-only** plane used to prove separation). **No credit score shown or sold.** No shadow score is built in the MVP either; `features.shadowScore=false` and a test asserts that no response field matches `/score/i`. No second lender (the schema is multi-lender, but only Banco A is seeded). No Paraguay. No lending or payments, ever.
- Not in this MVP: SSO federation with Banco A's IdP (seam `WorkforceIdp`, §26), real HSM, infrastructure-as-code, real MDM integration, bug bounty, Aymara full UI (audio slots only).
- Real personal data never enters the system. `dataMode=synthetic` is the default. Seed data uses reserved fake ranges (CI `99xxxxx`, phones `+591 7000 0xxx`), and every borrower row has `synthetic=true`.

### 1.5 Assumptions

- Single Node process for all HTTPS surfaces, because PGlite is single-connection, in-process and single-writer. Mock Banco A and the lender CLI are separate processes that talk HTTPS only.
- Currency BOB as integer centavos. Display uses `es-BO` (`Bs 4.250`, `Bs 4.250,50`). Time zone `America/La_Paz` (UTC−4, no DST) for display and schedules. Storage is UTC.
- Business days for complaint deadlines use a Bolivian holiday list in `config/holidays.bo.json` (counsel to confirm the ASFI deadline, default 5 business days, §26).
- Every regulatory rule is configurable and marked "pending counsel" where the spec says so.

---

## 2. Repository layout and file ownership

### 2.1 Tree (F = foundation-owned, M:<key> = module-owned, C = Phase C)

```
perfilqr/                                   (project root = /Users/jhon/Desktop/vibeapptest)
├── package.json, package-lock.json          F  all deps pinned exact; all npm scripts pre-wired (§22.1)
├── tsconfig.json, vitest.config.ts          F
├── .npmrc                                   F  save-exact=true, ignore-scripts=true, audit-level=high
├── .gitignore                               F  var/, .vault-dev/, evidence/local/
├── README.md                                F
├── config/                                  F  default.json, dev.json, test.json, holidays.bo.json (non-secret only)
├── fixtures/
│   ├── kyc/                                 M:kyc        synthetic CI/selfie PNGs with scenario markers
│   ├── statements/                          M:documents  generated synthetic PDFs (clean + forged variants)
│   └── bancoa/                            M:profile    clients.json for the mock core API
├── static/                                  F  app.css, icons.svg, js/{poll,webauthn,pow,form-resume,upload-chunks,speak}.js, sw.js, manifest.webmanifest, offline.html, img/*.svg, audio/es/*, audio/ay/* (slots)
├── src/
│   ├── main.ts                              F  boots planes, registry, listeners, scheduler
│   ├── core/                                F  platform (frozen after Phase A)
│   │   ├── config.ts  clock.ts  ids.ts  errors.ts  validation.ts  money.ts  dates.ts  logger.ts
│   │   ├── crypto/    localKms.ts envelope.ts blindIndex.ts pin.ts signing.ts canonical.ts httpsig.ts tokens.ts hash.ts vault.ts
│   │   ├── db/        adapter.ts pglite.ts pgNode.ts(stub) migrate.ts actors.ts policy-matrix.ts inventory.ts
│   │   │   └── migrations/{control,bo_b}/NNNN_*.sql
│   │   ├── planes/    registry.ts                (PlaneRegistry: BO-B + test-only BO-A)
│   │   ├── chain/     hashChain.ts checkpoints.ts
│   │   ├── audit/     auditLog.ts accessLog.ts verify.ts
│   │   ├── alerts/    alerts.ts rules.ts siemFile.ts
│   │   ├── reviews/   reviews.ts                 (queues, assignment, two-person rule)
│   │   ├── storage/   objectStore.ts localWorm.ts buckets.ts
│   │   ├── jobs/      scheduler.ts queue.ts
│   │   ├── events/    bus.ts                     (transactional outbox + idempotent consumers)
│   │   ├── notify/    notifier.ts guard.ts templates.ts links.ts providers/devOutbox.ts
│   │   ├── auth/      borrowerSessions.ts devices.ts otp.ts pinService.ts stepup.ts pow.ts workforceSessions.ts webauthn.ts guards.ts csrf.ts geoip.ts
│   │   ├── http/      appFactory.ts listeners.ts tls.ts middleware/{requestId,secureHeaders,bodyLimit,rateLimit,session,csrf,errors,noStore}.ts
│   │   ├── legal/     legalTexts.ts routes.tsx   (/legal/*, versioned texts)
│   │   ├── lenders/   lenderDirectory.ts         (read-only directory)
│   │   ├── gates/     launchGates.ts checks.ts
│   │   ├── ui/        layout.tsx components.tsx icons.tsx tiers.tsx strings.es.ts nav.ts slots.ts
│   │   ├── modules/   types.ts registry.ts container.ts routePrefixes.ts
│   │   ├── contracts/ common.ts adapters.ts services.ts events.ts slots.ts index.ts
│   │   ├── stubs/     <one file per contract>.ts (deterministic fakes)
│   │   ├── seed/      personas.ts runner.ts
│   │   └── devtools/  routes.tsx                 (/dev/outbox, /dev/reloj, /dev/trabajos)
│   ├── modules/
│   │   ├── account/      M:account      borrower auth flows, account lifecycle, support & complaints, public pages
│   │   ├── kyc/          M:kyc          identity verification
│   │   ├── documents/    M:documents    incoming document pipeline + parser + forensics
│   │   ├── profile/      M:profile      income, obligations, essentials, tiers, fraud signals
│   │   ├── consent/      M:consent      ledger, sharing, Mis datos, share codes, ASFI export
│   │   ├── certificate/  M:certificate  certificate, /verificar, ceiling, rebuild plan
│   │   ├── lender/       M:lender       lender API, webhooks, outcomes, portal business pages, CLI
│   │   └── console/      M:console      workforce identity, internal console, monitoring, promoters, incidents
│   │       (each: index.ts, routes/, services/, views/, strings.es.ts, static/, migrations/{bo_b,control}.sql, jobs.ts, seed.ts, cli/, tests/)
│   └── mocks/
│       ├── bancoa/server.ts               F  shell process (port 9600) that mounts the two sub-apps below
│       ├── bancoa/core/                   M:profile
│       ├── bancoa/receiver/               M:lender
│       └── kyc-vendor/                      M:kyc
├── scripts/                                 F  setup.ts, gates.ts, audit-verify.ts, backup.ts, restore-test.ts, report-mfa.ts, scan-secrets.ts, scan-static.ts, sbom.ts, db-reset.ts, seed.ts, demo.ts, demo-tamper.ts
├── test/
│   ├── harness/                             F  createTestEnv, FakeClock, FakeNotifier, SoftAuthenticator, testPki, httpsig client, html helpers, factories/*
│   ├── global-setup.ts                      F  builds migrated PGlite template images + test vault + test PKI once per run
│   ├── contracts/                           F  contract test suites (run by owners against their impls)
│   ├── nonnegotiables/nn01..nn12-*.test.ts  F skeletons (NN02, NN03, NN07a, NN10, NN11, NN12 completed in Phase A), C completes the rest
│   └── e2e/                                 C
└── docs/                                    F CONVENTIONS.md + README.md index. C writes the documents in §23
```

### 2.2 Ownership rules (the parallel-safety contract)

1. **Disjoint writes.** A Phase B agent writes only under `src/modules/<key>/**` plus the extra paths listed for its key in §24.2 (`src/mocks/...`, `fixtures/...`). It never edits `src/core/**`, `test/harness/**`, `package.json`, `static/**` (foundation static), config, or another module's files.
2. **No new npm dependencies in Phase B.** Phase A installs everything (§22.1). A module that needs something more implements it locally or escalates to the orchestrator (Phase C).
3. **Table ownership.** The foundation creates every table (§4). Each table has exactly one *writer module* (column "W" in §4). Only that module's services write it at runtime. Other modules read it **through the owner's contract** (§20), never by SQL. Exceptions: platform tables written through foundation services (audit, alerts, events, jobs, notifications, reviews, objects, kms keys). Tests may insert any table through the foundation factories (`test/harness/factories`).
4. **Module-local migrations** (`src/modules/<key>/migrations/bo_b.sql`, `control.sql`, pre-created empty) may only: add indexes on tables the module writes, add RLS policies or grants **for tables the module writes**, add `CHECK` constraints there, and create tables prefixed `<key>_` if truly needed. A foundation test (`policy-matrix.test.ts`) parses module migrations and rejects statements touching non-owned tables. Migrations are applied after core migrations in registry order and recorded as `module:<key>:<plane>` with a checksum.
5. **Routes.** A module registers routes only under the prefixes assigned in `src/core/modules/routePrefixes.ts` (§2.4). The app factory throws at boot if a module registers outside its prefixes. A test asserts this.
6. **UI composition by slots, not imports.** A module never imports another module's views. Cross-module pages render *slot contributions* (§2.5).
7. **Strings, static assets, audio** are module-local: `strings.es.ts`, `static/` (served at `/static/m/<key>/…`), audio at `static/audio/{es,ay}/<audioKey>.mp3`. Shared vocabulary (tier labels, buttons, errors, scam warning) lives in `src/core/ui/strings.es.ts` and is frozen.
8. **Nav is pre-wired.** `src/core/ui/nav.ts` lists every menu entry for every surface with its path, icon, required permission and owning module. An entry renders only if the owning module declares `provides.routes` for it. Modules never edit nav.
9. **npm scripts are pre-wired** to module-owned entry files that Phase A creates as stubs (e.g. `"asfi:export": "tsx src/modules/consent/cli/asfi-export.ts"`). The module replaces the stub's body.
10. **Each module runs only its own tests**: `npx vitest run src/modules/<key>` plus the relevant `test/contracts/<service>.contract.ts` suite, imported by a test in its own folder.

### 2.3 The plug-in mechanism

`src/core/modules/registry.ts` (foundation, frozen) statically imports the eight `src/modules/<key>/index.ts` files. Phase A pre-creates each `index.ts` as `export default defineModule({ key: '<key>' })`. Each module agent owns and rewrites its `index.ts`:

```ts
// src/core/modules/types.ts (foundation)
export type ModuleKey = 'account'|'kyc'|'documents'|'profile'|'consent'|'certificate'|'lender'|'console';
export type Surface = 'public'|'borrower'|'portal'|'console'|'api'|'devtools'|'mockBancoA';

export interface ModuleDefinition {
  key: ModuleKey;
  /** Route registration per surface. `r` is a Hono sub-app pre-mounted with surface middleware. */
  routes?: Partial<Record<Surface, (r: SurfaceRouter, c: Container) => void>>;
  /** Implementations of contracts this module owns (see §20, `ContractOwner`). Factories are lazy. */
  services?: Partial<{ [K in keyof Services]: (c: Container) => Services[K] }>;
  /** UI slot contributions (see §2.5). */
  slots?: SlotContributions;
  jobs?: JobDefinition[];                 // recurring + queue handlers (§3.4)
  subscriptions?: EventSubscription[];    // domain events (§20.4)
  notificationTemplates?: NotificationTemplate[]; // validated by the guard at boot (§17)
  dataExport?: (tx: Tx, borrowerId: BorrowerId) => Promise<ExportSection>;   // F5 download
  erase?: (tx: Tx, borrowerId: BorrowerId) => Promise<EraseReport>;          // F5 delete
  seed?: (s: SeedContext) => Promise<void>;                                  // persona states (§22.2)
  metrics?: MetricsContributor[];         // `npm run report:metrics`
  gateChecks?: AutomatedGateCheck[];      // extra automated launch-gate checks
  devtools?: (r: SurfaceRouter, c: Container) => void;   // dev-only routes under /dev/<key>
}
export function defineModule(d: ModuleDefinition): ModuleDefinition;
```

`src/core/modules/container.ts` builds `Services`. For each contract key it uses the owning module's factory if one is provided, else the stub in `src/core/stubs/`. Stubs are deterministic in-memory fakes that satisfy the same contract test suite. Each stub logs one warning (`stub in use: consent.ConsentService`) at boot. In Phase C every stub must be replaced. The test `container.test.ts` asserts `stubsInUse() == []` under `PERFILQR_REQUIRE_REAL=1`.

### 2.4 Route prefix ownership (`routePrefixes.ts`)

| Surface (listener) | foundation | account | kyc | documents | profile | consent | certificate | lender | console |
|---|---|---|---|---|---|---|---|---|---|
| public (:8443) | `/legal`, `/offline`, `/static`, `/sw.js`, `/manifest.webmanifest`, `/n`, `/.well-known`, `/salud` | `/` (exact), `/como-funciona`, `/seguridad`, `/entidades`, `/ayuda`, `/reclamos` | | | | | `/verificar` | | |
| borrower (:8443, session) | `/inicio`, `/confirmar` | `/cuenta`, `/mis-reclamos` | `/identidad` | `/perfil/documentos` | `/perfil` (except `/perfil/documentos`) | `/compartir`, `/solicitudes`, `/mis-datos`, `/comprobantes`, `/reportar-abuso` | `/constancia`, `/techo`, `/plan` | | |
| portal (:8444) | `/portal/static` | `/portal/recuperacion`, `/portal/registro-asistido` | | | | `/portal/buscar`, `/portal/solicitudes` | | `/portal` (exact), `/portal/solicitantes`, `/portal/panel`, `/portal/pagos`, `/portal/referencias`, `/portal/exportaciones`, `/portal/api` | `/portal/ingresar`, `/portal/invitacion`, `/portal/salir`, `/portal/admin` |
| console (:8445) | `/consola/static` | `/consola/reclamos`, `/consola/recuperacion` | `/consola/kyc` | `/consola/documentos` | `/consola/perfil` | `/consola/cumplimiento/asfi` | | `/consola/entidades` | `/consola` (exact) + every other `/consola/*` |
| api (:9443 mTLS) | | | | | | | | `/oauth`, `/v0`, `/.well-known` | |
| devtools (:8099, dev only) | `/dev/outbox`, `/dev/reloj`, `/dev/trabajos` | `/dev/account` | `/dev/kyc` | `/dev/documents` | `/dev/profile` | `/dev/consent` | | `/dev/lender` | `/dev/console` |
| mockBancoA (:9600) | `/` (index) | | | | `/core` | | | `/webhooks` | |

### 2.5 UI slots (cross-module composition)

```ts
// src/core/contracts/slots.ts
export interface SlotContribution<C> { id: string; order: number; render(ctx: C): Promise<JSX.Element | null>; }
export interface SlotCtxMap {
  'borrower.home.cards':     { req: BorrowerRequestCtx; tx: Tx };                       // /inicio
  'borrower.misdatos.sections': { req: BorrowerRequestCtx; tx: Tx };                    // /mis-datos
  'portal.applicant.panels': { req: PortalRequestCtx; tx: Tx; grant: AccessGrant };    // /portal/solicitantes/:id
  'console.review.detail':   { req: ConsoleRequestCtx; tx: Tx; item: ReviewItem };     // filtered by item.queue
  'console.ticket.panels':   { req: ConsoleRequestCtx; tx: Tx; borrowerId: BorrowerId; masked: true }; // support ticket context
}
```

| Slot | Contributions (order) |
|---|---|
| `borrower.home.cards` | account: onboarding progress (10); consent: pending lender requests (20); profile: profile completeness (30); certificate: certificate + ceiling status (40), rebuild plan (45); account: complaints in progress (90) |
| `borrower.misdatos.sections` | consent: active permissions (10), access log (20); profile: "Corregir mis datos" (30); account: download my data (40), delete my account (50) |
| `portal.applicant.panels` | consent: consent summary (10); profile: identity + business (20), income (30), obligations (40), essentials (50); certificate: certificate (60), ceiling (70); lender: decision form + history (80) |
| `console.review.detail` | kyc: `identity`, `duplicate`; documents: `document`; profile: `fraud_flag`, `correction` |
| `console.ticket.panels` | account: account status (10); kyc: identity status (20); consent: permissions (30) |

Every renderer that reads personal data for a lender takes the `AccessGrant` and calls a grant-checked service. The service writes the access event (§18), so composing a page cannot skip logging.

---

## 3. Runtime topology

### 3.1 Processes and listeners

| Process | Listener | TLS | Purpose |
|---|---|---|---|
| `server` (`npm run dev` / `npm start` → `tsx src/main.ts`) | `:8443` public + borrower | HTTPS, server cert from dev CA, TLS 1.2 min, 1.3 preferred | Public pages, `/verificar`, borrower PWA |
| | `:8444` lender portal | HTTPS | `/portal/*` |
| | `:8445` staff console | HTTPS. Bound to `127.0.0.1` by default (`console.bindHost`) to model "internal network only" | `/consola/*` |
| | `:9443` lender API | **mTLS**: `requestCert: true, rejectUnauthorized: true, ca: [lenderClientCA]`, TLS 1.2 min, ciphers restricted to ECDHE + AES-GCM/ChaCha20 | `/oauth/token`, `/v0/*`, `/.well-known/*` |
| | `:8099` devtools | Plain HTTP on `127.0.0.1` only. **Not started** unless `APP_ENV=dev` | Outbox, KYC scenario control, clock offset, job runner |
| | `:8080` | HTTP | 301 to `https://…:8443` (HSTS is set on the HTTPS responses) |
| | in-process scheduler | n/a | Jobs (§3.5), event dispatch (§3.6) |
| `mock-bancoa` (`npm run mock:bancoa`) | `:9600` | mTLS (our outbound client cert issued by the *mock Banco A CA*. Server cert from the same CA) | `/core/v1/*` (profile-owned), `/webhooks` receiver + `/` log viewer (lender-owned) |
| `lender-cli` (`npm run lender -- …`) | client only | mTLS with `bancoa-api-client` cert + Ed25519 request-signing key | Exercises API v0 like Banco A would |

All HTTPS listeners use `serve({ fetch: app.fetch, port, createServer: https.createServer, serverOptions })` from `@hono/node-server`. Handlers reach the TLS socket through `c.env.incoming.socket` (`TLSSocket.getPeerCertificate(true)`, `getProtocol()`).

**Hostnames.** In dev every surface is `localhost:<port>`. Browsers share cookies across ports, so each surface uses a distinct `__Host-` cookie name (`__Host-b_sid`, `__Host-l_sid`, `__Host-s_sid`, `__Host-dvc`, `__Host-pre`). Each surface looks up only its own cookie in its own session table, so a cookie leaked to another port is inert. Production uses separate hosts: `app.`, `portal.`, `consola.` (VPN/IP-restricted) and `api.` (mTLS) under one registrable domain. WebAuthn RP ID: `localhost` in dev, the registrable domain in production. `expectedOrigin` is set per surface.

### 3.2 Request pipeline (per surface, built by `createSurfaceApp`)

```
requestId → secureHeaders(CSP nonce) → bodyLimit(route) → rateLimit(surface,key) → [api: mtlsClient → ipAllowlist → httpSignature]
→ session(surface) → csrf(state-changing) → guard(route) → handler → errorHandler (problem+json | Spanish error page, no stack)
```

`RequestCtx` (one per request) carries: `requestId`, `surface`, `actor` (§20.1), `plane: DataPlane` (always `BO-B` in the MVP, resolved from the session or token), `clock`, `services`, `logger` (redacting), `ipHash`, `deviceUidHash`, `nonce`, `t` (strings).

### 3.3 Data planes

**Two kinds of database, each a separate PGlite instance with its own data directory, key namespace and roles:**

| DB | Path (dev) | Holds | Never holds |
|---|---|---|---|
| `control` | `var/db/control/` | Plane registry, lenders + branches + settings, workforce users (staff, promoters, lender users), passkeys, workforce sessions/invites/challenges, API clients + certs + keys, signature nonces, alerts, access reviews, launch gates, incidents, feature flags, config changes, control-plane audit chain | Any borrower personal data or borrower identifiers beyond opaque UUIDs in alert subjects |
| `bo_b` (data plane `BO-B`) | `var/db/bo-b/` | Everything about borrowers: accounts, devices, identity, documents, profile, consent ledger, tokens, certificates, ceilings, lender decisions/loans/repayments, complaints, review items, emergency grants, data-plane audit chain, notifications, objects index, data keys | Workforce credentials |

**How "separate databases and keys per country and per profile" (NN03) is realized.**
1. `PlaneRegistry` (`src/core/planes/registry.ts`) reads `config.planes`: `[{ id: 'BO-B', country: 'BO', profile: 'B', dbDir: 'var/db/bo-b', vaultNs: 'bo-b', enabled: true }]`. Every data-plane access goes through `planes.get(id)`, which returns `{ id, db, crypto (FieldCrypto bound to this plane's KMS namespace), blindIndex, signer, objects (bucket prefix `<plane>/`) }`. No code path builds a DB or key handle any other way. A static scan test enforces that `new PGlite(` appears only in `src/core/db/pglite.ts`.
2. Keys are per plane: KEK, PIN pepper, blind-index keys, OTP HMAC key and signing keys all live under `VAULT_DIR/<vaultNs>/`. The control plane has its own `VAULT_DIR/control/`.
3. Ciphertext AAD includes the plane id (`BO-B|table|column|rowId`), and DEKs are wrapped under the plane KEK with AAD `kek-wrap|<plane>|<dekId>`. A ciphertext moved to another plane fails authentication even with the same table, column and row.
4. Borrower rows carry `plane_id text NOT NULL CHECK (plane_id = 'BO-B')`. The CHECK constant is templated per plane at migration time.
5. Production: one Postgres cluster per plane in a separate cloud account, with a KMS key ring per plane (`docs/infrastructure.md`). `BO-A` is a later, consent-gated audited transfer (spec 2.9). It is not implemented.

**Test-only plane `BO-A`.** `test/harness` can instantiate a second plane `BO-A` (fresh vault namespace, in-memory DB) to prove separation. NN03 asserts:
- (a) distinct KEK, pepper, BI and signing key bytes;
- (b) a `BO-B` ciphertext fails to decrypt under `BO-A`, and also under `BO-B` with a different row id;
- (c) the blind index of the same CI differs across planes;
- (d) the `control` schema has no table with personal columns (it introspects `information_schema` against the inventory classification), and `bo_b` has no workforce credential tables;
- (e) the data dirs are distinct paths and neither is inside `src/`;
- (f) inserting `plane_id='BO-A'` into `bo_b.borrowers` violates the CHECK.

### 3.4 Storage buckets (`ObjectStore`, `src/core/storage/buckets.ts`)

All objects are app-encrypted with AES-256-GCM before write. Each object has its own DEK, or a per-check DEK for KYC sets, so deletion can be **crypto-shredding**. Keys look like `<plane>/<bucket-specific path>`.

| Bucket | Lock | Retention / lifecycle | Contents | DEK granularity | Deletion path |
|---|---|---|---|---|---|
| `documents-original` | WORM (COMPLIANCE) | `retainUntil = upload + 10y` (counsel, §26) | Uploaded statements and attachments, byte-identical ciphertext of the original | per document | Account deletion → **destroy DEK** (`kms_data_keys.status='destroyed'`). Ciphertext stays immutable and unreadable |
| `kyc-raw` | lifecycle (not locked) | `delete_after = decision + 90d` | CI front/back, selfie, liveness frames | per identity check | Daily purge job deletes the object **and** destroys the DEK |
| `display-copies` | lifecycle | 30 d (regenerable) | Sanitized PDFs and metadata-stripped images for reviewers | per document | Purge job |
| `certificates` | WORM | `expires_at + 10y` | Signed certificate PDFs | per certificate | Account deletion destroys the DEK. The verification page then answers "Revocada" |
| `audit-archive` | WORM | 10 y | Daily NDJSON segments of both audit chains + the consent ledger, and signed checkpoints | per day per plane | None (legal record) |
| `asfi-archive` | WORM | 10 y | Consent authorization archive exports + signed manifests | per export | None |
| `exports` | lifecycle | 24 h | Borrower "download my data" bundles, lender watermarked exports | per export | Purge job |
| `repayment-submissions` | WORM | 10 y | Signed CSVs + detached signatures as received | per submission | None |
| `evidence` | WORM | 10 y | Launch-gate evidence files | none (no personal data allowed. The upload is rejected if the scanner finds CI/phone patterns) | None |
| `backups` | WORM | 35 d | Encrypted `dumpDataDir()` tarballs per plane | per backup | Expiry |

`objects` table (per DB) indexes every object: `bucket, key, plaintext_sha256, ciphertext_sha256, size, content_type, dek_id, retain_until, legal_hold, created_at, deleted_at`. `LocalWorm.put` fails with `ObjectExistsError` when the key is present, so documents are never overwritten (NN09).

### 3.5 Background jobs (`src/core/jobs/scheduler.ts`)

The scheduler is in-process and driven by `Clock`. In tests `harness.runJobs({ until })` drives it deterministically. Recurring jobs are keyed by **window**: a `job_schedules` row stores `last_window`, and a run executes only if the window (`YYYY-MM-DD`, `YYYY-MM-DDTHH:mm` truncated) is new. Queue jobs carry a unique `idempotency_key`. Handlers check state before acting, so re-running is a no-op. Lease: `locked_until = now + 2 min`. Retries use exponential backoff `[10s, 1m, 5m, 30m, 2h, 12h]`. After `max_attempts` a job goes to `dead`, which raises `job.dead` (medium).

| Job | Owner | Schedule (America/La_Paz) | Idempotency | Behavior |
|---|---|---|---|---|
| `consent.expire` | consent | every 1 min | consent state check | Active consents with `expires_at ≤ now` → ledger `expired`, receipt, `consent.expired` event (webhook) |
| `consent.requestExpire` | consent | every 1 min | state check | Pending requests past TTL → `request_expired` |
| `consent.checkpoint` | consent | daily 00:05 | `day` PK | Signs the checkpoint for the previous day, writes the WORM copy |
| `audit.checkpoint` | foundation | daily 00:10, both DBs | `day` PK | Same for the audit chains + seals the daily NDJSON segment to `audit-archive` |
| `audit.verifyRecent` | foundation | hourly | window | Verifies the last 24 h of each chain. A mismatch raises `audit.chain_broken` (critical) |
| `kyc.purgeRaw` | kyc | daily 02:00 | per image `deleted_at` | Deletes raw KYC objects past `delete_after` and destroys the DEK |
| `doc.scan` / `doc.analyze` | documents | queue | `doc:<id>:scan` / `:analyze` | Pipeline steps (§11) |
| `profile.ingestParse` | profile | event `document.parsed` | event consumption | Creates data items + transactions + summary |
| `webhook.dispatch` | lender | every 10 s + immediately after commit | delivery id | Signed POST with retries. Per-consent ordering |
| `notify.dispatch` | foundation | every 5 s + immediately | notification id | Sends through the provider. Falls back WhatsApp → SMS after a provider error or 120 s undelivered for OTP |
| `certificate.expire` | certificate | hourly | state check | `active` → `expired` at `expires_at` |
| `rebuild.checkin` | certificate | daily 10:00 | `plan:<id>:<YYYY-MM>` | Monthly check-in notification + snapshot |
| `exports.purge`, `displayCopies.purge` | foundation (buckets) | hourly | object state | Lifecycle deletion |
| `sessions.purge`, `otp.purge`, `nonces.purge`, `ratelimit.gc`, `idempotency.purge` | foundation | hourly | n/a | Housekeeping |
| `monitoring.detect` | console | every 5 min | window | Off-hours access, impossible travel, failed-login bursts, mass exports, new admin accounts (§16) |
| `lender.volumeBaseline` | lender | daily 00:20 | `lender:day` | Trailing 14-day median of distinct applicants per lender |
| `accessReview.schedule` | console | daily | `YYYY-Qn` | Opens the quarterly review on the 1st day of each quarter (due +14 d). Overdue → alert |
| `offboarding.check` | console | hourly | n/a | `end_date < today` and still active → auto-suspend + alert `offboarding.overdue` |
| `breakglass.expire` | console | every 1 min | state | Ends grants at `ends_at` |
| `incident.deadlineWatch` | console | hourly | window | Raises `incident.deadline` at 48 h and 66 h after detection if users or the regulator have not been notified |
| `repayment.coverage` | lender | monthly, day 10, 09:00 | `YYYY-MM` | Coverage of the previous month < 95 % → `repayment.coverage_low` |
| `complaints.deadlines` | account | hourly | state | SLA warnings at 1 business day before `response_due_at` |
| `retention.enforce` | foundation (+ module `erase` hooks) | daily 03:00 | per row | Applies the data-inventory retention table (§4.6) |
| `backup.snapshot` | foundation | every 15 min if `backup.enabled` (default off in dev) | window | Encrypted `dumpDataDir` to `backups` (models RPO 15 min) |
| `keys.ageCheck` | foundation | daily | window | Key age > 365 d → `keys.rotation_due` |

### 3.6 Domain events (transactional outbox)

`events.publish(tx, event)` inserts into `domain_events` **inside the writer's transaction**. After commit, `bus.dispatchSoon()` runs subscribers. Each subscriber gets its own transaction as `app_system`, and `event_consumptions(event_id, consumer)` makes delivery exactly-once. Failed subscribers retry through the jobs queue. In tests, `await harness.drainEvents()`. The event types are in §20.4.

### 3.7 Fault tolerance (ASFI API requirement, blockade resilience)

- Adapter calls have timeouts: KYC 20 s, Banco A core 10 s, provider 5 s. A circuit breaker opens after 5 consecutive failures and stays open 60 s. The UI then says "El servicio está lento. Guardamos tu avance; te avisaremos." and the step resumes from the queue.
- **No external I/O or CPU-heavy work inside `withTx`**, because PGlite serializes every transaction. Pattern: read tx → compute or call → write tx. The `withTx` wrapper aborts any transaction longer than 2 s in dev/test and logs the call site.
- Every borrower step is persisted server-side, so a dropped connection loses at most the current form (§10.5).

---

## 4. Data model

### 4.1 Conventions (normative for the foundation)

- PK `id uuid`, generated in TypeScript as **UUIDv7** (`ids.uuidv7()`). Timestamps are `timestamptz` and default to `app_now()`. Money is in centavos (`bigint`), and **inside encrypted JSON whenever it is borrower money**.
- `*_enc bytea` = field-encrypted (§5.2) with AAD `plane|table|column|row_id`. `*_bi bytea` = blind index (HMAC-SHA-256, 32 B), with `*_bi_v smallint` for the key version. `*_hint text` = a non-sensitive masked hint for display (e.g. `•••• 4521`).
- Enums are `text CHECK (x IN (...))`. Arrays of scope keys are `text[]`, sorted.
- **W:** = the single writer module (§2.2). **RLS** = the policy set (§4.5). **AO** = append-only (grants + trigger, §4.5.4). **ENC/BI** marks protected columns.
- Every table holding borrower data has `borrower_id uuid NOT NULL` so RLS can key on it, plus a `scope_key` (stored generated column) when lenders may read it.
- File layout: `src/core/db/migrations/control/0001_base.sql … 0090_policies.sql` and `…/bo_b/0001_base.sql … 0099_reference_seed.sql` (§4.2–4.4 order). Policies and grants are **generated** from `src/core/db/policy-matrix.ts` into `0090_policies.sql` by `npm run db:gen-policies` (Phase A only), so the matrix and SQL cannot drift.

**Shared SQL helpers (both DBs, `0001_base.sql`):**

```sql
CREATE FUNCTION app_now() RETURNS timestamptz LANGUAGE sql STABLE AS
$$ SELECT coalesce(nullif(current_setting('app.now', true), '')::timestamptz, now()) $$;
CREATE FUNCTION app_claim(name text) RETURNS text LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting(name, true), '') $$;
CREATE FUNCTION app_claim_uuid(name text) RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting(name, true), '')::uuid $$;
CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION 'append-only table %', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege'; END $$;
-- chain heads: one row per hash chain in this DB ('audit', 'consent')
CREATE TABLE chain_heads (chain text PRIMARY KEY, last_seq bigint NOT NULL, last_hash bytea NOT NULL);
CREATE FUNCTION chain_link_check() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE h chain_heads%ROWTYPE;
BEGIN
  SELECT * INTO h FROM chain_heads WHERE chain = TG_ARGV[0] FOR UPDATE;
  IF NEW.seq <> h.last_seq + 1 OR NEW.prev_hash <> h.last_hash THEN
    RAISE EXCEPTION 'chain % broken: expected seq % prev %', TG_ARGV[0], h.last_seq + 1, encode(h.last_hash,'hex');
  END IF;
  UPDATE chain_heads SET last_seq = NEW.seq, last_hash = NEW.entry_hash WHERE chain = TG_ARGV[0];
  RETURN NEW;
END $$;
```

**Claims set by `withTx` (every transaction):** `app.now`, `app.request_id`, `app.actor_type`, `app.actor_id`, and as relevant `app.borrower_id`, `app.lender_id`, `app.consent_id`, `app.staff_id`, `app.grant_id` (break-glass), `app.ticket_id` (support). They are always set with `set_config(name, value, true)` (transaction-local) **after** `SET LOCAL ROLE <role>`.

### 4.2 Control-plane DB (`control`)

```sql
-- 0001_base.sql: helpers above + platform tables shared by both DBs (see 4.4: kms_data_keys, objects,
--   jobs, job_schedules, domain_events, event_consumptions, rate_limit_buckets, audit_log, audit_checkpoints)

-- 0002_registry.sql ------------------------------------------------------------- W: foundation
CREATE TABLE planes (id text PRIMARY KEY, country char(2) NOT NULL, profile char(1) NOT NULL,
  status text NOT NULL CHECK (status IN ('enabled','disabled')), db_locator text NOT NULL, vault_ns text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT app_now());
CREATE TABLE feature_flags (key text PRIMARY KEY, value jsonb NOT NULL, updated_by uuid, updated_at timestamptz NOT NULL DEFAULT app_now(), reason text NOT NULL);
CREATE TABLE config_changes (id uuid PRIMARY KEY, key text NOT NULL, old_value jsonb, new_value jsonb NOT NULL,   -- AO; never secrets
  changed_by uuid NOT NULL, reason text NOT NULL, changed_at timestamptz NOT NULL DEFAULT app_now());

-- 0003_lenders.sql -------------------------------------------------------------- W: console (admin), read by LenderDirectory
CREATE TABLE lenders (id uuid PRIMARY KEY, slug text UNIQUE NOT NULL, display_name text NOT NULL, legal_name text NOT NULL,
  plane_id text NOT NULL REFERENCES planes(id), status text NOT NULL CHECK (status IN ('active','suspended','offboarding')),
  webhook_url text, synthetic boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT app_now());
CREATE TABLE lender_branches (id uuid PRIMARY KEY, lender_id uuid NOT NULL REFERENCES lenders(id), name text NOT NULL, city text NOT NULL);
CREATE TABLE lender_settings (lender_id uuid PRIMARY KEY REFERENCES lenders(id),             -- W: lender (request) + console (approve)
  exports_enabled boolean NOT NULL DEFAULT false,
  exports_requested_by uuid, exports_requested_at timestamptz, exports_approved_by uuid, exports_approved_at timestamptz,
  daily_profile_quota int NOT NULL DEFAULT 200, anomaly_autothrottle boolean NOT NULL DEFAULT true,
  CHECK (NOT exports_enabled OR (exports_requested_by IS NOT NULL AND exports_approved_by IS NOT NULL
                                 AND exports_requested_by <> exports_approved_by)));

-- 0004_workforce.sql ------------------------------------------------------------ W: console
CREATE TABLE workforce_users (id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('staff','lender_user','promoter')),
  lender_id uuid REFERENCES lenders(id), branch_id uuid REFERENCES lender_branches(id),
  gremio_ref uuid,                                 -- bo_b.gremios.id for promoters (cross-DB ref, no FK)
  email text UNIQUE NOT NULL CHECK (email = lower(email)), full_name text NOT NULL,
  roles text[] NOT NULL CHECK (roles_valid(kind, roles)),   -- §15.1 role catalog + SoD (function in 0004)
  status text NOT NULL CHECK (status IN ('invited','active','suspended','offboarded')),
  end_date date, invited_by uuid REFERENCES workforce_users(id), invited_at timestamptz, activated_at timestamptz,
  last_login_at timestamptz, offboarded_at timestamptz, offboarded_by uuid, offboard_reason text,
  background_check_ref text, created_at timestamptz NOT NULL DEFAULT app_now(),
  CHECK ((kind = 'lender_user') = (lender_id IS NOT NULL)), CHECK ((kind = 'promoter') = (gremio_ref IS NOT NULL)));
CREATE TABLE workforce_credentials (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES workforce_users(id),
  credential_id bytea UNIQUE NOT NULL, public_key bytea NOT NULL, sign_count bigint NOT NULL DEFAULT 0,
  transports text[], aaguid text, backed_up boolean, device_type text, nickname text,
  created_at timestamptz NOT NULL DEFAULT app_now(), last_used_at timestamptz, disabled_at timestamptz);
CREATE TABLE workforce_invites (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES workforce_users(id),
  token_hash bytea UNIQUE NOT NULL, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT app_now(),
  expires_at timestamptz NOT NULL, used_at timestamptz, revoked_at timestamptz);
CREATE TABLE workforce_sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES workforce_users(id),  -- W: foundation
  surface text NOT NULL CHECK (surface IN ('portal','console')), token_hash bytea UNIQUE NOT NULL, csrf_secret bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT app_now(), last_seen_at timestamptz NOT NULL, idle_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL, fresh_auth_at timestamptz NOT NULL, ip_hash bytea, ua_hash bytea, geo_city text,
  revoked_at timestamptz, revoked_reason text);
CREATE TABLE webauthn_challenges (id uuid PRIMARY KEY, purpose text NOT NULL CHECK (purpose IN ('register','login','fresh')),
  user_id uuid, challenge bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT app_now(), expires_at timestamptz NOT NULL, used_at timestamptz);
CREATE TABLE workforce_notifications (id uuid PRIMARY KEY, user_id uuid REFERENCES workforce_users(id), to_email text NOT NULL,
  template_id text NOT NULL, params jsonb NOT NULL, status text NOT NULL, created_at timestamptz NOT NULL DEFAULT app_now(), sent_at timestamptz);

-- 0005_api_clients.sql ---------------------------------------------------------- W: lender (console approves cert registration)
CREATE TABLE api_clients (id uuid PRIMARY KEY, lender_id uuid NOT NULL REFERENCES lenders(id), client_id text UNIQUE NOT NULL,
  name text NOT NULL, status text NOT NULL CHECK (status IN ('active','suspended','revoked')),
  ip_allowlist cidr[] NOT NULL, rate_per_min int NOT NULL DEFAULT 120, token_rate_per_min int NOT NULL DEFAULT 60,
  created_at timestamptz NOT NULL DEFAULT app_now());
CREATE TABLE api_client_certs (id uuid PRIMARY KEY, client_id uuid NOT NULL REFERENCES api_clients(id),
  x5t_s256 bytea UNIQUE NOT NULL, subject_dn text NOT NULL, serial_hex text NOT NULL,
  not_before timestamptz NOT NULL, not_after timestamptz NOT NULL, revoked_at timestamptz, revoked_reason text);
CREATE TABLE api_client_keys (id uuid PRIMARY KEY, client_id uuid NOT NULL REFERENCES api_clients(id), keyid text UNIQUE NOT NULL,
  alg text NOT NULL CHECK (alg = 'ed25519'), public_key bytea NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('request_signing','report_signing')),
  created_at timestamptz NOT NULL DEFAULT app_now(), revoked_at timestamptz);
CREATE TABLE signature_nonces (keyid text NOT NULL, nonce text NOT NULL, expires_at timestamptz NOT NULL, PRIMARY KEY (keyid, nonce));

-- 0006_security_ops.sql --------------------------------------------------------- W: foundation (alerts) / console (rest)
CREATE TABLE alerts (id uuid PRIMARY KEY, rule_id text NOT NULL, severity text NOT NULL CHECK (severity IN ('low','medium','high','critical')),
  status text NOT NULL CHECK (status IN ('open','acknowledged','closed')), plane_id text,
  subject_type text, subject_ref text,             -- opaque ids only (no PII); enforced by the alert param guard
  summary_es text NOT NULL, details jsonb NOT NULL DEFAULT '{}', dedupe_key text NOT NULL,
  first_seen_at timestamptz NOT NULL, last_seen_at timestamptz NOT NULL, count int NOT NULL DEFAULT 1,
  acknowledged_by uuid, acknowledged_at timestamptz, closed_by uuid, closed_at timestamptz, closure_note text);
CREATE UNIQUE INDEX alerts_open_dedupe ON alerts (dedupe_key) WHERE status <> 'closed';
CREATE TABLE access_reviews (id uuid PRIMARY KEY, period text UNIQUE NOT NULL,          -- '2026-Q4'
  opened_at timestamptz NOT NULL, due_at timestamptz NOT NULL, completed_at timestamptz, completed_by uuid);
CREATE TABLE access_review_items (id uuid PRIMARY KEY, review_id uuid NOT NULL REFERENCES access_reviews(id),
  user_id uuid NOT NULL REFERENCES workforce_users(id), roles_snapshot text[] NOT NULL, last_login_at timestamptz,
  decision text CHECK (decision IN ('keep','revoke','change')), new_roles text[], decided_by uuid, decided_at timestamptz, note text,
  CHECK (decided_by IS NULL OR decided_by <> user_id));                                   -- no self-review
CREATE TABLE launch_gates (id text PRIMARY KEY, title_es text NOT NULL, title_en text NOT NULL,
  category text NOT NULL CHECK (category IN ('security','legal','operations','product')),
  kind text NOT NULL CHECK (kind IN ('automated','evidence')), blocking boolean NOT NULL DEFAULT true,
  status text NOT NULL CHECK (status IN ('open','passed','failed','expired')),
  evidence_object_key text, evidence_sha256 bytea, evidence_summary jsonb, recorded_by uuid, recorded_at timestamptz,
  valid_until timestamptz, last_check_at timestamptz, last_check_result jsonb, spec_ref text NOT NULL);
CREATE TABLE launch_gate_events (id uuid PRIMARY KEY, gate_id text NOT NULL REFERENCES launch_gates(id),   -- AO
  at timestamptz NOT NULL DEFAULT app_now(), actor_id uuid, from_status text, to_status text NOT NULL, note text, evidence_sha256 bytea);
CREATE TABLE incidents (id uuid PRIMARY KEY, code text UNIQUE NOT NULL,                   -- 'INC-2026-001'
  title text NOT NULL, severity text NOT NULL CHECK (severity IN ('sev1','sev2','sev3','sev4')),
  status text NOT NULL CHECK (status IN ('open','contained','notifying','closed')), plane_id text,
  detected_at timestamptz NOT NULL, notify_deadline_at timestamptz NOT NULL,              -- detected_at + 72h (config)
  regulator_notified_at timestamptz, users_notified_at timestamptz, affected_count int, summary text NOT NULL,
  created_by uuid NOT NULL, closed_at timestamptz,
  CHECK (notify_deadline_at = detected_at + interval '72 hours'));
CREATE TABLE incident_events (id uuid PRIMARY KEY, incident_id uuid NOT NULL REFERENCES incidents(id),       -- AO
  at timestamptz NOT NULL DEFAULT app_now(), actor_id uuid NOT NULL, event text NOT NULL, note text);
```

`roles_valid(kind, roles)` is an IMMUTABLE SQL function. It encodes the role catalog per kind (§15.1) **and the separation-of-duties conflict pairs** (§15.4), so an SoD-violating assignment is impossible even through direct SQL.

### 4.3 Platform tables (present in **both** DBs, `0001_base.sql`). W: foundation

```sql
CREATE TABLE kms_data_keys (id uuid PRIMARY KEY, purpose text NOT NULL,        -- 'field:identity','field:financial','field:contact','doc:<id>','kyc:<checkId>','export:<id>','legal-hold','backup:<id>'
  version int NOT NULL, wrapped_key bytea NOT NULL, kek_id text NOT NULL, kek_version int NOT NULL,
  status text NOT NULL CHECK (status IN ('active','decrypt_only','destroyed')),
  created_at timestamptz NOT NULL DEFAULT app_now(), rotated_at timestamptz, destroyed_at timestamptz,
  CHECK (status <> 'destroyed' OR (wrapped_key = '\x'::bytea AND destroyed_at IS NOT NULL)));   -- shredding blanks the wrapped key
CREATE UNIQUE INDEX kms_active_purpose ON kms_data_keys (purpose) WHERE status = 'active';
CREATE TABLE objects (bucket text NOT NULL, key text NOT NULL, plaintext_sha256 bytea NOT NULL, ciphertext_sha256 bytea NOT NULL,
  size_bytes bigint NOT NULL, content_type text NOT NULL, dek_id uuid REFERENCES kms_data_keys(id), retain_until timestamptz,
  legal_hold boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT app_now(), deleted_at timestamptz,
  PRIMARY KEY (bucket, key));
CREATE TABLE jobs (id uuid PRIMARY KEY, type text NOT NULL, payload jsonb NOT NULL, run_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','running','done','failed','dead')), attempts int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 7, locked_until timestamptz, idempotency_key text UNIQUE NOT NULL, last_error text,
  created_at timestamptz NOT NULL DEFAULT app_now(), finished_at timestamptz);
CREATE INDEX jobs_due ON jobs (status, run_at);
CREATE TABLE job_schedules (name text PRIMARY KEY, last_window text, last_run_at timestamptz, last_result text);
CREATE TABLE domain_events (id uuid PRIMARY KEY, seq bigserial UNIQUE, type text NOT NULL, payload jsonb NOT NULL,   -- ids/codes only
  occurred_at timestamptz NOT NULL, published_at timestamptz);
CREATE TABLE event_consumptions (event_id uuid NOT NULL REFERENCES domain_events(id), consumer text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT app_now(), PRIMARY KEY (event_id, consumer));
CREATE TABLE rate_limit_buckets (key text PRIMARY KEY, window_start timestamptz NOT NULL, count int NOT NULL, updated_at timestamptz NOT NULL);
CREATE TABLE audit_log (seq bigint PRIMARY KEY, id uuid UNIQUE NOT NULL, occurred_at timestamptz NOT NULL,
  category text NOT NULL CHECK (category IN ('auth','consent','data_access','admin','config','document','identity','notification','security','support','lender','system')),
  action text NOT NULL,                                  -- taxonomy §18.1, e.g. 'data_access.lender_api.read'
  outcome text NOT NULL CHECK (outcome IN ('allowed','denied','success','failure')),
  actor_type text NOT NULL, actor_id text NOT NULL, actor_display text NOT NULL,   -- 'Banco A · Oficial M. Q.'
  lender_id uuid, subject_borrower_id uuid, consent_id uuid, grant_id uuid,
  scope_keys text[] NOT NULL DEFAULT '{}', purpose_code text, purpose_ref text,
  reason_code text, reason_note text CHECK (char_length(reason_note) <= 140),
  request_id text, ip_hash bytea, details jsonb NOT NULL DEFAULT '{}',              -- allowlisted keys only (§18.2)
  borrower_visible boolean NOT NULL DEFAULT false, prev_hash bytea NOT NULL, entry_hash bytea NOT NULL);
CREATE INDEX audit_subject ON audit_log (subject_borrower_id, occurred_at DESC) WHERE subject_borrower_id IS NOT NULL;
CREATE INDEX audit_lender_day ON audit_log (lender_id, occurred_at) WHERE lender_id IS NOT NULL;
CREATE TRIGGER audit_ao BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_ao_t BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_chain BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION chain_link_check('audit');
CREATE TABLE chain_checkpoints (chain text NOT NULL, day date NOT NULL, first_seq bigint, last_seq bigint NOT NULL,   -- AO
  entry_count int NOT NULL, last_hash bytea NOT NULL, prev_checkpoint_hash bytea NOT NULL, checkpoint_hash bytea NOT NULL,
  signature bytea NOT NULL, key_id text NOT NULL, worm_object_key text NOT NULL, created_at timestamptz NOT NULL DEFAULT app_now(),
  PRIMARY KEY (chain, day));
INSERT INTO chain_heads VALUES ('audit', 0, digest_genesis('audit'));   -- genesis = SHA-256('perfilqr/audit/v1/genesis/' || plane)
```

### 4.4 Data-plane DB (`bo_b`)

```sql
-- 0002_platform_dp.sql ---------------------------------------------------------- W: foundation
CREATE TABLE legal_texts (id uuid PRIMARY KEY, slug text NOT NULL, version int NOT NULL, locale text NOT NULL DEFAULT 'es',   -- AO
  title_es text NOT NULL, body_md text NOT NULL, sha256 bytea NOT NULL,          -- sha256 of canonical body (§7.1)
  legal_status text NOT NULL CHECK (legal_status IN ('pending_counsel','approved')), approved_by_label text,
  change_summary_es text NOT NULL, published_at timestamptz NOT NULL, UNIQUE (slug, version, locale));
CREATE TABLE notifications (id uuid PRIMARY KEY, borrower_id uuid, to_enc bytea NOT NULL, to_bi bytea NOT NULL,
  channel text NOT NULL CHECK (channel IN ('whatsapp','sms')), template_id text NOT NULL, params jsonb NOT NULL,   -- guard-validated typed params
  link_id text, status text NOT NULL CHECK (status IN ('queued','sent','failed','suppressed','fell_back')),
  attempts smallint NOT NULL DEFAULT 0, provider_message_id text, created_at timestamptz NOT NULL DEFAULT app_now(),
  sent_at timestamptz, error_code text);
CREATE TABLE notification_links (id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9]{22}$'), borrower_id uuid,
  target_path text NOT NULL CHECK (target_path ~ '^/[a-z0-9/_-]*$'), created_at timestamptz NOT NULL DEFAULT app_now(),
  expires_at timestamptz NOT NULL, opened_at timestamptz);
CREATE TABLE form_tokens (token_hash bytea PRIMARY KEY, session_id uuid, form_id text NOT NULL,      -- idempotent POSTs (§10.5)
  created_at timestamptz NOT NULL DEFAULT app_now(), used_at timestamptz, result_location text);
CREATE TABLE device_uids (uid_hash bytea PRIMARY KEY, first_seen_at timestamptz NOT NULL, last_seen_at timestamptz NOT NULL);
CREATE TABLE device_uid_links (uid_hash bytea NOT NULL REFERENCES device_uids, borrower_id uuid NOT NULL,
  first_linked_at timestamptz NOT NULL, last_seen_at timestamptz NOT NULL, PRIMARY KEY (uid_hash, borrower_id));
CREATE TABLE pow_redemptions (challenge_id text PRIMARY KEY, redeemed_at timestamptz NOT NULL);
CREATE TABLE review_items (id uuid PRIMARY KEY,
  queue text NOT NULL CHECK (queue IN ('identity','duplicate','document','fraud_flag','correction')),
  owner_module text NOT NULL, subject_borrower_id uuid NOT NULL, ref_type text NOT NULL, ref_id uuid NOT NULL,
  priority smallint NOT NULL DEFAULT 3, reason_codes text[] NOT NULL,
  status text NOT NULL CHECK (status IN ('open','assigned','pending_second','decided','escalated','cancelled')),
  assigned_to uuid, assigned_at timestamptz, second_assignee uuid,
  first_decision text, first_decided_by uuid, first_decided_at timestamptz,
  second_decision text, second_decided_by uuid, second_decided_at timestamptz,
  final_decision text, decided_at timestamptz, requires_two_for text[] NOT NULL,   -- e.g. '{reject}', '{confirm}'
  sla_due_at timestamptz, created_at timestamptz NOT NULL DEFAULT app_now(),
  CHECK (second_decided_by IS NULL OR second_decided_by <> first_decided_by),
  CHECK (second_assignee IS NULL OR second_assignee <> first_decided_by));
CREATE UNIQUE INDEX review_one_open ON review_items (queue, ref_type, ref_id) WHERE status NOT IN ('decided','cancelled');
CREATE TABLE review_decisions (id uuid PRIMARY KEY, item_id uuid NOT NULL REFERENCES review_items(id),   -- AO
  step text NOT NULL CHECK (step IN ('first','second','escalation')), reviewer_id uuid NOT NULL, decision text NOT NULL,
  reason_code text NOT NULL, note_enc bytea, decided_at timestamptz NOT NULL);

-- 0003_borrower_auth.sql -------------------------------------------------------- W: foundation (auth core) unless noted
CREATE TABLE gremios (id uuid PRIMARY KEY, name text NOT NULL, market_name text NOT NULL, city text NOT NULL DEFAULT 'El Alto',
  active boolean NOT NULL DEFAULT true);                                               -- W: console
CREATE TABLE borrowers (id uuid PRIMARY KEY, plane_id text NOT NULL CHECK (plane_id = 'BO-B'),   -- W: account
  status text NOT NULL CHECK (status IN ('registering','active','locked','recovery','deleting','deleted')),
  onboarding_step text NOT NULL CHECK (onboarding_step IN ('pin','identity','basic_info','income','obligations','essentials','done')),
  phone_enc bytea NOT NULL, phone_bi bytea NOT NULL, phone_bi_v smallint NOT NULL, phone_hint text NOT NULL,   -- ENC + BI
  ci_enc bytea, ci_bi bytea, ci_bi_v smallint, ci_hint text,                                                 -- ENC + BI (written by kyc via AccountService)
  nit_enc bytea, nit_bi bytea, nit_bi_v smallint,                                                            -- ENC + BI, optional
  full_name_enc bytea, display_name text,              -- display_name = first given name only (greetings)
  is_adult boolean,
  business_type text CHECK (business_type IN ('abarrotes','comida','ropa','artesania','servicios','transporte','otro')),
  gremio_id uuid REFERENCES gremios(id),
  arrival_channel text CHECK (arrival_channel IN ('whatsapp','poster_qr','officer','gremio','direct')),
  assisted_by_user_id uuid, promoter_ticket_id uuid,
  preferred_channel text NOT NULL DEFAULT 'whatsapp' CHECK (preferred_channel IN ('whatsapp','sms')),
  marketing_opt_in boolean NOT NULL DEFAULT false, marketing_opt_in_at timestamptz,     -- separate opt-in, unused (1.4 L)
  consent_blocked_until timestamptz,                   -- account-level cooling-off after phone change / recovery
  synthetic boolean NOT NULL DEFAULT true, registered_at timestamptz NOT NULL, activated_at timestamptz,
  deleted_at timestamptz, created_at timestamptz NOT NULL DEFAULT app_now(), updated_at timestamptz NOT NULL DEFAULT app_now(),
  scope_key text GENERATED ALWAYS AS ('business:self_reported') STORED);
CREATE UNIQUE INDEX borrowers_phone_live ON borrowers (phone_bi) WHERE status <> 'deleted';
CREATE INDEX borrowers_ci_bi ON borrowers (ci_bi) WHERE ci_bi IS NOT NULL;        -- NOT unique: duplicates go to review
CREATE TABLE borrower_credentials (borrower_id uuid PRIMARY KEY REFERENCES borrowers(id),
  pin_hash text NOT NULL, pin_set_at timestamptz NOT NULL, failed_count int NOT NULL DEFAULT 0,
  lock_level smallint NOT NULL DEFAULT 0, locked_until timestamptz, last_failed_at timestamptz, updated_at timestamptz NOT NULL);
CREATE TABLE borrower_devices (id uuid PRIMARY KEY, borrower_id uuid NOT NULL REFERENCES borrowers(id),
  secret_hash bytea UNIQUE NOT NULL, device_uid_hash bytea NOT NULL, label text NOT NULL,
  bound_via text NOT NULL CHECK (bound_via IN ('signup','otp_new_device','recovery_in_person','recovery_liveness','phone_change')),
  bound_at timestamptz NOT NULL, consent_eligible_at timestamptz NOT NULL, last_seen_at timestamptz NOT NULL,
  revoked_at timestamptz, revoked_reason text,
  CHECK (bound_via = 'signup' OR consent_eligible_at >= bound_at + interval '24 hours'));   -- cooling-off floor in the DB
CREATE TABLE borrower_passkeys (id uuid PRIMARY KEY, borrower_id uuid NOT NULL REFERENCES borrowers(id),
  device_id uuid NOT NULL REFERENCES borrower_devices(id), credential_id bytea UNIQUE NOT NULL, public_key bytea NOT NULL,
  sign_count bigint NOT NULL DEFAULT 0, transports text[], created_at timestamptz NOT NULL DEFAULT app_now(),
  last_used_at timestamptz, disabled_at timestamptz);
CREATE TABLE borrower_sessions (id uuid PRIMARY KEY, borrower_id uuid NOT NULL REFERENCES borrowers(id),
  device_id uuid NOT NULL REFERENCES borrower_devices(id), token_hash bytea UNIQUE NOT NULL, csrf_secret bytea NOT NULL,
  auth_method text NOT NULL CHECK (auth_method IN ('signup','pin','passkey','recovery')),
  created_at timestamptz NOT NULL, last_seen_at timestamptz NOT NULL, idle_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL, pin_verified_at timestamptz, revoked_at timestamptz, revoked_reason text);
CREATE TABLE otp_challenges (id uuid PRIMARY KEY,
  purpose text NOT NULL CHECK (purpose IN ('signup','login_new_device','stepup','phone_change_old','phone_change_new','recovery','unlock')),
  phone_bi bytea NOT NULL, borrower_id uuid, code_hmac bytea NOT NULL, channel text NOT NULL,
  created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, attempts smallint NOT NULL DEFAULT 0,
  max_attempts smallint NOT NULL DEFAULT 5, verified_at timestamptz, consumed_at timestamptz, notification_id uuid);
CREATE TABLE stepup_challenges (id uuid PRIMARY KEY, borrower_id uuid NOT NULL, session_id uuid NOT NULL, device_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('consent.grant','source_pull.authorize','referral.accept','phone.change',
                                         'certificate.download','data.download','account.delete')),
  action_hash bytea NOT NULL, otp_challenge_id uuid NOT NULL REFERENCES otp_challenges(id),
  pin_verified_at timestamptz, otp_verified_at timestamptz, attempts smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, consumed_at timestamptz,
  CHECK (consumed_at IS NULL OR (pin_verified_at IS NOT NULL AND otp_verified_at IS NOT NULL)));
CREATE TABLE borrower_webauthn_challenges (id uuid PRIMARY KEY, borrower_id uuid, device_id uuid,
  purpose text NOT NULL CHECK (purpose IN ('register','login')), challenge bytea NOT NULL,
  created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, used_at timestamptz);
-- W: account ---------------------------------------------------------------------------------
CREATE TABLE recovery_cases (id uuid PRIMARY KEY, borrower_id uuid NOT NULL REFERENCES borrowers(id),
  method text NOT NULL CHECK (method IN ('in_person','liveness')),
  initiated_by_type text NOT NULL CHECK (initiated_by_type IN ('staff','lender_user','borrower')), initiated_by_id uuid,
  location_label text, code_hash bytea, new_phone_bi bytea, liveness_check_id uuid,
  status text NOT NULL CHECK (status IN ('open','identity_confirmed','completed','expired','cancelled')),
  created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, completed_at timestamptz);
CREATE TABLE data_exports (id uuid PRIMARY KEY, borrower_id uuid NOT NULL, stepup_challenge_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','ready','downloaded','expired','failed')),
  json_object_key text, pdf_object_key text, requested_at timestamptz NOT NULL, ready_at timestamptz,
  expires_at timestamptz, downloaded_at timestamptz);
CREATE TABLE erasure_requests (id uuid PRIMARY KEY, borrower_id uuid NOT NULL, stepup_challenge_id uuid NOT NULL,
  requested_at timestamptz NOT NULL, status text NOT NULL CHECK (status IN ('running','completed','failed')),
  module_reports jsonb NOT NULL DEFAULT '{}', completed_at timestamptz);
CREATE TABLE retained_identities (borrower_id uuid PRIMARY KEY, full_name_enc bytea NOT NULL, ci_enc bytea,   -- legal-hold DEK
  reason text NOT NULL, retain_until date NOT NULL, created_at timestamptz NOT NULL);
CREATE TABLE support_verifications (id uuid PRIMARY KEY, borrower_id uuid NOT NULL, code_hmac bytea NOT NULL,
  created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, used_at timestamptz, used_by_staff_id uuid, complaint_id uuid);
CREATE TABLE complaints (id uuid PRIMARY KEY, tracking_number text UNIQUE NOT NULL CHECK (tracking_number ~ '^R-[0-9]{4}-[0-9]{6}$'),
  borrower_id uuid, channel text NOT NULL CHECK (channel IN ('web','whatsapp','branch','phone')),
  category text NOT NULL CHECK (category IN ('permiso_datos','datos_incorrectos','fraude_estafa','presion_abuso','privacidad','servicio','otro')),
  description_enc bytea NOT NULL, contact_phone_enc bytea, contact_phone_bi bytea,
  status text NOT NULL CHECK (status IN ('received','in_progress','responded','closed','escalated')),
  received_at timestamptz NOT NULL, ack_due_at timestamptz NOT NULL, response_due_at timestamptz NOT NULL,
  responded_at timestamptz, response_enc bytea, assigned_to uuid, identity_confirmed_at timestamptz,
  closed_at timestamptz, origin_draft_id uuid);
CREATE TABLE complaint_events (id uuid PRIMARY KEY, complaint_id uuid NOT NULL REFERENCES complaints(id),   -- AO
  at timestamptz NOT NULL, actor_type text NOT NULL, actor_id text NOT NULL, event text NOT NULL, note_enc bytea);
CREATE TABLE complaint_drafts (id uuid PRIMARY KEY, from_phone_bi bytea NOT NULL, channel text NOT NULL CHECK (channel = 'whatsapp'),
  link_token_hash bytea UNIQUE NOT NULL, created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, confirmed_complaint_id uuid);
-- W: console ---------------------------------------------------------------------------------
CREATE TABLE promoter_tickets (id uuid PRIMARY KEY, code text UNIQUE NOT NULL CHECK (code ~ '^G[0-9]-[0-9]{4}$'),
  gremio_id uuid NOT NULL REFERENCES gremios(id), promoter_user_id uuid NOT NULL, batch_id uuid NOT NULL,
  created_at timestamptz NOT NULL, attached_borrower_id uuid, attached_at timestamptz);
CREATE VIEW promoter_ticket_status WITH (security_barrier = true) AS        -- the ONLY thing app_promoter can read
  SELECT t.code, t.attached_at::date AS started_on,
         CASE WHEN b.id IS NULL THEN 'sin_usar' WHEN b.status = 'deleted' THEN 'retirado'
              WHEN b.onboarding_step = 'done' THEN 'perfil_completo'
              WHEN b.onboarding_step IN ('basic_info','income','obligations','essentials') THEN 'identidad_lista'
              ELSE 'empezo' END AS stage
  FROM promoter_tickets t LEFT JOIN borrowers b ON b.id = t.attached_borrower_id
  WHERE t.promoter_user_id = app_claim_uuid('app.staff_id');
CREATE TABLE field_events (id uuid PRIMARY KEY, gremio_id uuid REFERENCES gremios(id), event_date date NOT NULL,
  location_label text NOT NULL, relax_ip_velocity boolean NOT NULL DEFAULT true, created_by uuid NOT NULL, created_at timestamptz NOT NULL);

-- 0004_identity.sql -------------------------------------------------------------- W: kyc
CREATE TABLE identity_checks (id uuid PRIMARY KEY, borrower_id uuid NOT NULL REFERENCES borrowers(id),
  purpose text NOT NULL CHECK (purpose IN ('onboarding','recovery','recheck')), attempt_no smallint NOT NULL,
  status text NOT NULL CHECK (status IN ('capturing','submitted','processing','verified','review','failed','retake','rejected')),
  risk_level text NOT NULL CHECK (risk_level IN ('normal','high')), liveness_mode text NOT NULL CHECK (liveness_mode IN ('passive','active')),
  active_challenge jsonb,                               -- e.g. {"steps":["turn_left","blink"],"nonce":"…"}
  vendor text NOT NULL, vendor_ref text, doc_score numeric(4,3), face_score numeric(4,3), liveness_score numeric(4,3),
  vendor_duplicate_ref text, ocr_name_enc bytea, ocr_ci_enc bytea, is_adult boolean,     -- ENC; no birth date stored
  decision text CHECK (decision IN ('verified','review','failed','rejected')), decision_reason text,
  decided_by text CHECK (decided_by IN ('auto','review')), review_item_id uuid,
  submitted_at timestamptz, decided_at timestamptz, raw_delete_after timestamptz, raw_purged_at timestamptz,
  created_at timestamptz NOT NULL, scope_key text GENERATED ALWAYS AS ('identity:verified') STORED);
CREATE TABLE kyc_images (id uuid PRIMARY KEY, check_id uuid NOT NULL REFERENCES identity_checks(id), borrower_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('ci_front','ci_back','selfie','liveness_frame')), object_key text NOT NULL, dek_id uuid NOT NULL,
  sha256 bytea NOT NULL, size_bytes int NOT NULL CHECK (size_bytes <= 8388608), content_type text NOT NULL,
  captured_at timestamptz NOT NULL, delete_after timestamptz NOT NULL, deleted_at timestamptz);
CREATE TABLE duplicate_cases (id uuid PRIMARY KEY, borrower_id uuid NOT NULL, other_borrower_id uuid,
  match_type text NOT NULL CHECK (match_type IN ('ci','face','phone','device')), check_id uuid, review_item_id uuid,
  status text NOT NULL CHECK (status IN ('open','confirmed','dismissed')), created_at timestamptz NOT NULL, resolved_at timestamptz);

-- 0005_documents.sql ------------------------------------------------------------- W: documents
CREATE TABLE document_upload_sessions (id uuid PRIMARY KEY, borrower_id uuid NOT NULL, declared_size int NOT NULL CHECK (declared_size <= 10485760),
  declared_sha256 bytea NOT NULL, content_type text NOT NULL, chunk_size int NOT NULL DEFAULT 1048576, chunks_total int NOT NULL,
  chunks_received int[] NOT NULL DEFAULT '{}', temp_dek_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('open','completed','expired','aborted')), created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL);
CREATE TABLE documents (id uuid PRIMARY KEY, borrower_id uuid NOT NULL REFERENCES borrowers(id),
  kind text NOT NULL CHECK (kind IN ('bank_statement','wallet_statement','payment_screenshot','supporting_other')),
  content_type text NOT NULL CHECK (content_type IN ('application/pdf','image/jpeg','image/png')),
  size_bytes int NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  sha256 bytea NOT NULL, ciphertext_sha256 bytea NOT NULL, object_key text UNIQUE NOT NULL, dek_id uuid NOT NULL,
  uploaded_at timestamptz NOT NULL, upload_session_id uuid,
  status text NOT NULL CHECK (status IN ('stored','scanning','rejected_malware','analyzing','parsed','attached','needs_review','rejected','failed','shredded')),
  scan_verdict text CHECK (scan_verdict IN ('clean','suspicious','infected')), scan_findings text[],
  forensics_verdict text CHECK (forensics_verdict IN ('pass','warn','fail')), forensics jsonb,   -- flags + metrics only
  parse_id uuid, display_object_key text, review_item_id uuid,
  tier_label text NOT NULL DEFAULT 'self_reported_doc' CHECK (tier_label IN ('self_reported_doc','self_reported')),  -- never 'verified' (NN09)
  source_confirmed_at timestamptz, shredded_at timestamptz, created_at timestamptz NOT NULL);
CREATE INDEX documents_sha ON documents (sha256);                          -- same file in two profiles → fraud signal
-- trigger documents_immutable: BEFORE UPDATE raises if any of sha256, ciphertext_sha256, object_key, dek_id,
--   borrower_id, uploaded_at, size_bytes, content_type changes (NN09).
CREATE TABLE statement_parses (id uuid PRIMARY KEY, document_id uuid NOT NULL REFERENCES documents(id), borrower_id uuid NOT NULL,
  parser text NOT NULL, parser_version text NOT NULL, status text NOT NULL CHECK (status IN ('ok','unrecognized','failed','timeout')),
  result_enc bytea, months_covered int, worker_ms int, error_code text, created_at timestamptz NOT NULL);

```sql
-- 0006_profile.sql --------------------------------------------------------------- W: profile
CREATE TABLE benchmarks (id uuid PRIMARY KEY, version text NOT NULL,                      -- third-party tier, non-personal, AO
  kind text NOT NULL CHECK (kind IN ('essentials_household','sector_income','inflation')), key text NOT NULL,
  value jsonb NOT NULL, source_label_es text NOT NULL, valid_from date NOT NULL, UNIQUE (version, kind, key));
CREATE TABLE source_pulls (id uuid PRIMARY KEY, borrower_id uuid NOT NULL, source text NOT NULL CHECK (source = 'bancoa_core'),
  consent_id uuid NOT NULL,                             -- consent kind 'source_pull' (Ley 393 Art. 472)
  status text NOT NULL CHECK (status IN ('authorized','fetching','done','failed','not_client')),
  requested_at timestamptz NOT NULL, completed_at timestamptz, response_sha256 bytea, response_signature bytea,
  response_key_id text, months_covered int, error_code text);
CREATE TABLE data_items (id uuid PRIMARY KEY, borrower_id uuid NOT NULL REFERENCES borrowers(id),
  data_type text NOT NULL CHECK (data_type IN ('income','savings','business')),
  item_kind text NOT NULL CHECK (item_kind IN ('income.monthly_total','income.cash_declared','savings.buffer','business.sector')),
  tier text NOT NULL CHECK (tier IN ('verified','self_reported','self_reported_doc','third_party')),
  source text NOT NULL CHECK (source IN ('borrower','document','bancoa_core','kyc_vendor','benchmark','derived')),
  value_enc bytea NOT NULL,                             -- ENC: {"amount_cents":425000,"month":"2026-09"} etc.
  period_start date, period_end date, evidence_document_id uuid REFERENCES documents(id), evidence_sha256 bytea,
  source_ref text, verified_at timestamptz, flags text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','withdrawn','excluded')),
  superseded_by uuid REFERENCES data_items(id), created_at timestamptz NOT NULL,
  scope_key text GENERATED ALWAYS AS (data_type || ':' || tier) STORED,
  CHECK (tier <> 'verified' OR source IN ('bancoa_core','kyc_vendor')),                       -- NN09
  CHECK (tier <> 'verified' OR (verified_at IS NOT NULL AND evidence_sha256 IS NOT NULL)),
  CHECK (source <> 'document' OR (tier IN ('self_reported_doc','self_reported') AND evidence_sha256 IS NOT NULL)),
  CHECK (tier <> 'third_party' OR source = 'benchmark'));
-- trigger data_items_immutable: UPDATE may change only status, superseded_by, flags.
CREATE TABLE qr_transactions (id uuid PRIMARY KEY, borrower_id uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('bancoa_core','document')), source_pull_id uuid, document_id uuid,
  evidence_sha256 bytea NOT NULL, txn_date date NOT NULL, month char(7) NOT NULL,
  direction text NOT NULL CHECK (direction IN ('in','out')), amount_enc bytea NOT NULL,     -- ENC
  channel text NOT NULL CHECK (channel IN ('qr','transfer','cash','other')),
  counterparty_bi bytea, counterparty_self boolean NOT NULL DEFAULT false, dedupe_hash bytea NOT NULL,
  excluded boolean NOT NULL DEFAULT false,
  exclusion_reason text CHECK (exclusion_reason IN ('round_trip','duplicate','own_transfer')),
  created_at timestamptz NOT NULL, UNIQUE (borrower_id, dedupe_hash));
CREATE INDEX qr_cp ON qr_transactions (counterparty_bi) WHERE counterparty_bi IS NOT NULL;   -- cross-profile round trips
CREATE TABLE income_summaries (id uuid PRIMARY KEY, borrower_id uuid NOT NULL,
  tier text NOT NULL CHECK (tier IN ('verified','self_reported_doc')), window_from char(7) NOT NULL, window_to char(7) NOT NULL,
  months_used int NOT NULL, summary_enc bytea NOT NULL,   -- ENC {median,best,worst,mean,cv,months:[{month,total,flag}]}
  source_item_ids uuid[] NOT NULL, inputs_hash bytea NOT NULL, algorithm_version text NOT NULL,
  status text NOT NULL CHECK (status IN ('current','superseded')), computed_at timestamptz NOT NULL,
  scope_key text GENERATED ALWAYS AS ('income:' || tier) STORED);
CREATE UNIQUE INDEX income_current ON income_summaries (borrower_id, tier) WHERE status = 'current';
CREATE TABLE obligations (id uuid PRIMARY KEY, borrower_id uuid NOT NULL REFERENCES borrowers(id),
  kind text NOT NULL CHECK (kind IN ('pasanaku','supplier','family','informal','bank')),
  tier text NOT NULL CHECK (tier IN ('verified','self_reported','self_reported_doc')),
  source text NOT NULL CHECK (source IN ('borrower','document','bancoa_core')),
  details_enc bytea NOT NULL, monthly_equivalent_enc bytea NOT NULL,                        -- ENC (§10.3 shapes)
  reprogrammed_ds5630 boolean NOT NULL DEFAULT false,
  evidence_document_id uuid, evidence_sha256 bytea, source_ref text, verified_at timestamptz, flags text[] NOT NULL DEFAULT '{}',
  status text NOT NULL CHECK (status IN ('active','superseded','withdrawn','closed')), superseded_by uuid, created_at timestamptz NOT NULL,
  scope_key text GENERATED ALWAYS AS ('obligations:' || tier) STORED,
  CHECK (tier <> 'verified' OR source = 'bancoa_core'));
CREATE TABLE essentials (id uuid PRIMARY KEY, borrower_id uuid NOT NULL REFERENCES borrowers(id),
  household_size smallint NOT NULL CHECK (household_size BETWEEN 1 AND 20),
  housing_mode text NOT NULL CHECK (housing_mode IN ('alquiler','anticretico','propia','familiar')),
  items_enc bytea NOT NULL, total_enc bytea NOT NULL,                                       -- ENC
  benchmark_version text NOT NULL, below_benchmark boolean NOT NULL,
  tier text NOT NULL DEFAULT 'self_reported' CHECK (tier = 'self_reported'),
  status text NOT NULL CHECK (status IN ('active','superseded')), superseded_by uuid, created_at timestamptz NOT NULL,
  scope_key text GENERATED ALWAYS AS ('essentials:self_reported') STORED);
CREATE TABLE profile_flags (id uuid PRIMARY KEY, borrower_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('false_self_report','round_trip','forged_document','duplicate_identity')),
  status text NOT NULL CHECK (status IN ('open','confirmed','dismissed')), review_item_id uuid,
  visible_to_lender boolean NOT NULL DEFAULT false, summary_code text NOT NULL, created_at timestamptz NOT NULL, resolved_at timestamptz,
  CHECK (NOT visible_to_lender OR status = 'confirmed'));                 -- only two-person-confirmed flags are shown
CREATE TABLE corrections (id uuid PRIMARY KEY, borrower_id uuid NOT NULL,
  target_table text NOT NULL CHECK (target_table IN ('data_items','obligations','essentials','income_summaries','identity_checks')),
  target_id uuid NOT NULL, kind text NOT NULL CHECK (kind IN ('correct','flag_error')), note_enc bytea,
  status text NOT NULL CHECK (status IN ('open','applied','rejected')), review_item_id uuid,
  created_at timestamptz NOT NULL, resolved_at timestamptz, resolved_by uuid);

-- 0007_consent.sql --------------------------------------------------------------- W: consent
CREATE TABLE consent_ledger (seq bigint PRIMARY KEY, entry_id uuid UNIQUE NOT NULL, consent_id uuid NOT NULL,   -- AO + chain
  event text NOT NULL CHECK (event IN ('requested','granted','declined','cancelled','request_expired','revoked','expired','fulfilled')),
  kind text NOT NULL CHECK (kind IN ('data_share','repayment_reporting','source_pull','rebuild_referral')),
  borrower_id uuid NOT NULL, grantee_type text NOT NULL CHECK (grantee_type IN ('lender','source')), grantee_id uuid NOT NULL,
  scopes text[] NOT NULL, purpose_code text NOT NULL, purpose_ref text, purpose_text_es text NOT NULL,
  duration_policy text NOT NULL, expires_at timestamptz, status_after text NOT NULL,
  text_slug text NOT NULL, text_version int NOT NULL, text_sha256 bytea NOT NULL,
  confirmation jsonb NOT NULL, actor_type text NOT NULL, actor_id text NOT NULL, occurred_at timestamptz NOT NULL,
  prev_hash bytea NOT NULL, entry_hash bytea NOT NULL);
CREATE INDEX consent_ledger_c ON consent_ledger (consent_id, seq);
CREATE INDEX consent_ledger_b ON consent_ledger (borrower_id, seq);
-- triggers: forbid_mutation (row + truncate), chain_link_check('consent'); chain_heads row 'consent' at genesis
CREATE TABLE consent_state (consent_id uuid PRIMARY KEY, borrower_id uuid NOT NULL REFERENCES borrowers(id),
  kind text NOT NULL, grantee_id uuid NOT NULL, scopes text[] NOT NULL, purpose_code text NOT NULL, purpose_ref text,
  application_ref text, loan_id uuid,
  status text NOT NULL CHECK (status IN ('requested','active','declined','cancelled','request_expired','revoked','expired','fulfilled')),
  requested_at timestamptz, granted_at timestamptz, expires_at timestamptz, ended_at timestamptz, end_reason text,
  last_seq bigint NOT NULL REFERENCES consent_ledger(seq), request_id uuid, device_uid_hash bytea, updated_at timestamptz NOT NULL);
CREATE INDEX consent_state_g ON consent_state (grantee_id, status, expires_at);
-- trigger consent_state_guard (BEFORE INSERT OR UPDATE, SECURITY DEFINER):
--   (1) a ledger row exists with seq = NEW.last_seq AND consent_id = NEW.consent_id AND status_after = NEW.status
--       AND scopes = NEW.scopes AND grantee_id = NEW.grantee_id;
--   (2) only transitions in §7.4 are allowed; (3) terminal statuses can never change.
CREATE TABLE consent_requests (id uuid PRIMARY KEY, lender_id uuid NOT NULL, requested_by_user_id uuid NOT NULL,
  branch_id uuid, borrower_id uuid NOT NULL, kind text NOT NULL CHECK (kind = 'data_share'),
  scopes_requested text[] NOT NULL, purpose_code text NOT NULL, purpose_ref text NOT NULL, include_repayment_reporting boolean NOT NULL,
  assisted boolean NOT NULL, status text NOT NULL CHECK (status IN ('pending','approved','declined','expired','cancelled')),
  created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, resolved_at timestamptz, consent_id uuid);
CREATE TABLE consent_receipts (id uuid PRIMARY KEY, borrower_id uuid NOT NULL, consent_id uuid NOT NULL,       -- AO
  event text NOT NULL CHECK (event IN ('granted','access','revoked','expired','fulfilled','declined')),
  ledger_seq bigint, audit_seq bigint, receipt_code text UNIQUE NOT NULL CHECK (receipt_code ~ '^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$'),
  body jsonb NOT NULL, signature bytea NOT NULL, key_id text NOT NULL, created_at timestamptz NOT NULL, notification_id uuid);
CREATE TABLE applicant_aliases (lender_id uuid NOT NULL, applicant_id text NOT NULL, borrower_id uuid NOT NULL,
  created_at timestamptz NOT NULL, PRIMARY KEY (lender_id, applicant_id), UNIQUE (lender_id, borrower_id));
CREATE TABLE share_codes (id uuid PRIMARY KEY, borrower_id uuid NOT NULL REFERENCES borrowers(id),
  code_bi bytea UNIQUE NOT NULL, code_hint text NOT NULL,                  -- 'K7M2-••••'; the code is shown once and stored only as BI
  created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz, lookups int NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX share_codes_one_active ON share_codes (borrower_id) WHERE revoked_at IS NULL;
CREATE TABLE abuse_reports (id uuid PRIMARY KEY, borrower_id uuid NOT NULL, consent_id uuid, request_id uuid, lender_id uuid,
  category text NOT NULL CHECK (category IN ('presion','engano','no_fui_yo','otro')), note_enc bytea,
  auto_revoked boolean NOT NULL, alert_id uuid, status text NOT NULL CHECK (status IN ('open','reviewed','closed')), created_at timestamptz NOT NULL);

-- 0008_certificate.sql ----------------------------------------------------------- W: certificate
CREATE TABLE ceiling_params (version text PRIMARY KEY, model_version text NOT NULL, params jsonb NOT NULL,     -- AO
  approved_by_label text NOT NULL, effective_from date NOT NULL, notes_es text NOT NULL);
CREATE TABLE ceiling_results (id uuid PRIMARY KEY, borrower_id uuid NOT NULL, model_version text NOT NULL,
  params_version text NOT NULL REFERENCES ceiling_params(version), inputs_enc bytea NOT NULL, inputs_hash bytea NOT NULL,
  outputs_enc bytea NOT NULL, reason_codes text[] NOT NULL,      -- codes only, plaintext for metrics
  term_months smallint NOT NULL, computed_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('current','superseded')),
  scope_key text GENERATED ALWAYS AS ('ceiling:derived') STORED);
CREATE TABLE certificates (id uuid PRIMARY KEY, public_id text UNIQUE NOT NULL CHECK (public_id ~ '^[A-Za-z0-9]{22}$'),  -- 128-bit, in URLs
  borrower_id uuid NOT NULL REFERENCES borrowers(id), version int NOT NULL,
  status text NOT NULL CHECK (status IN ('active','expired','revoked','superseded')),
  snapshot_enc bytea NOT NULL, snapshot_sha256 bytea NOT NULL, pdf_object_key text NOT NULL, pdf_sha256 bytea NOT NULL,
  signer_subject text NOT NULL, signer_certified boolean NOT NULL, issued_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
  revoked_at timestamptz, revoked_reason text, created_at timestamptz NOT NULL,
  scope_key text GENERATED ALWAYS AS ('certificate:mixed') STORED,
  UNIQUE (borrower_id, version), CHECK (expires_at = issued_at + interval '30 days'));
CREATE TABLE certificate_verifications (id uuid PRIMARY KEY, certificate_id uuid NOT NULL REFERENCES certificates(id),   -- AO
  borrower_id uuid NOT NULL, occurred_at timestamptz NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('authentic','not_authentic','expired','revoked','bad_code','rate_limited')),
  method text NOT NULL CHECK (method IN ('link','qr','file_upload','api')), hash_matched boolean,
  verifier_ip_hash bytea, verifier_ua_class text);
CREATE TABLE rebuild_plans (id uuid PRIMARY KEY, borrower_id uuid NOT NULL, referral_id uuid, consent_id uuid,
  status text NOT NULL CHECK (status IN ('active','ready_to_reapply','completed','abandoned')),
  started_at timestamptz NOT NULL, target_review_at timestamptz NOT NULL, steps jsonb NOT NULL,   -- [{code,status,done_at}]
  baseline_ceiling_id uuid, last_checkin_at timestamptz, next_checkin_at timestamptz NOT NULL, created_at timestamptz NOT NULL,
  CHECK (target_review_at BETWEEN started_at + interval '90 days' AND started_at + interval '183 days'));
CREATE TABLE rebuild_checkins (id uuid PRIMARY KEY, plan_id uuid NOT NULL REFERENCES rebuild_plans(id), borrower_id uuid NOT NULL,
  period char(7) NOT NULL, due_at timestamptz NOT NULL, sent_at timestamptz, completed_at timestamptz, snapshot jsonb NOT NULL DEFAULT '{}',
  UNIQUE (plan_id, period));

-- 0009_lender_domain.sql --------------------------------------------------------- W: lender
CREATE TABLE access_tokens (id uuid PRIMARY KEY, token_hash bytea UNIQUE NOT NULL, client_id uuid NOT NULL, lender_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('consent','reporting')), consent_id uuid, scopes text[] NOT NULL,
  purpose_code text, purpose_ref text, cnf_x5t_s256 bytea NOT NULL, issued_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
  revoked_at timestamptz, revoked_reason text,
  CHECK ((kind = 'consent') = (consent_id IS NOT NULL)), CHECK (expires_at <= issued_at + interval '300 seconds'));
CREATE TABLE idempotency_keys (client_ref text NOT NULL, key text NOT NULL CHECK (char_length(key) BETWEEN 8 AND 64),
  request_hash bytea NOT NULL, status_code int, response_body jsonb, created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
  PRIMARY KEY (client_ref, key));                                    -- client_ref = api client id or 'portal:<user>'
CREATE TABLE applications (id uuid PRIMARY KEY, lender_id uuid NOT NULL, borrower_id uuid NOT NULL, consent_id uuid NOT NULL,
  application_ref text NOT NULL, opened_at timestamptz NOT NULL, first_viewed_at timestamptz,
  status text NOT NULL CHECK (status IN ('open','decided','closed')), decided_at timestamptz, UNIQUE (lender_id, application_ref));
CREATE TABLE lender_decisions (id uuid PRIMARY KEY, application_id uuid NOT NULL REFERENCES applications(id),
  lender_id uuid NOT NULL, borrower_id uuid NOT NULL, consent_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('approved','rejected','needs_info')), reason_code text NOT NULL,
  note_enc bytea, decided_by_user_id uuid, decided_via text NOT NULL CHECK (decided_via IN ('portal','api')),
  loan_ref text, amount_cents bigint, term_months smallint, decided_at timestamptz NOT NULL, form_open_ms int,
  CHECK (decision <> 'approved' OR loan_ref IS NULL OR (amount_cents > 0 AND term_months > 0)));
CREATE TABLE loans (id uuid PRIMARY KEY, lender_id uuid NOT NULL, borrower_id uuid NOT NULL, lender_loan_ref text NOT NULL,
  application_id uuid REFERENCES applications(id), amount_cents bigint NOT NULL, term_months smallint NOT NULL,
  disbursed_on date, reporting_consent_id uuid,           -- consent kind 'repayment_reporting'; NULL = reports refused
  status text NOT NULL CHECK (status IN ('active','paid_off','written_off')), created_at timestamptz NOT NULL,
  UNIQUE (lender_id, lender_loan_ref));
CREATE TABLE repayment_submissions (id uuid PRIMARY KEY, lender_id uuid NOT NULL, channel text NOT NULL CHECK (channel IN ('api','csv')),  -- AO
  payload_sha256 bytea NOT NULL, signature bytea NOT NULL, signing_keyid text NOT NULL, signature_valid boolean NOT NULL,
  rows_total int NOT NULL, rows_accepted int NOT NULL, rows_rejected int NOT NULL, submitted_by text NOT NULL,
  object_key text, created_at timestamptz NOT NULL);
CREATE TABLE repayment_reports (id uuid PRIMARY KEY, loan_id uuid NOT NULL REFERENCES loans(id), lender_id uuid NOT NULL, borrower_id uuid NOT NULL,
  period char(7) NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  status text NOT NULL CHECK (status IN ('on_time','late','missed','reprogrammed_ds5630','paid_off')),
  days_late int CHECK (days_late IS NULL OR days_late >= 0), in_shock_period boolean NOT NULL,
  submission_id uuid NOT NULL REFERENCES repayment_submissions(id), superseded_by uuid, created_at timestamptz NOT NULL,
  CHECK ((status = 'late') = (days_late IS NOT NULL AND days_late > 0)));
CREATE UNIQUE INDEX repayment_current ON repayment_reports (loan_id, period) WHERE superseded_by IS NULL;
CREATE TABLE referrals (id uuid PRIMARY KEY, lender_id uuid NOT NULL, borrower_id uuid NOT NULL, application_id uuid NOT NULL,
  reason_code text NOT NULL, status text NOT NULL CHECK (status IN ('pending_borrower','accepted','declined','expired')),
  created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, responded_at timestamptz, rebuild_plan_id uuid, referral_consent_id uuid);
CREATE TABLE webhook_deliveries (id uuid PRIMARY KEY, lender_id uuid NOT NULL, event_id uuid NOT NULL, event_type text NOT NULL,
  consent_id uuid, seq_per_consent int NOT NULL, payload jsonb NOT NULL, attempt int NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','delivered','failed','dead')), last_status_code int, last_error text,
  delivered_at timestamptz, created_at timestamptz NOT NULL, UNIQUE (event_id, lender_id));
CREATE TABLE lender_exports (id uuid PRIMARY KEY, lender_id uuid NOT NULL, user_id uuid NOT NULL, kind text NOT NULL,
  row_count int NOT NULL, watermark_id text NOT NULL, object_key text NOT NULL, created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL, downloaded_at timestamptz);
CREATE TABLE lender_daily_volume (lender_id uuid NOT NULL, day date NOT NULL, distinct_applicants int NOT NULL, calls int NOT NULL,
  baseline_median int, PRIMARY KEY (lender_id, day));

-- 0010_console_dp.sql ------------------------------------------------------------ W: console
CREATE TABLE emergency_access_grants (id uuid PRIMARY KEY, requester_id uuid NOT NULL, approver_id uuid, borrower_id uuid NOT NULL,
  ticket_ref text NOT NULL, reason text NOT NULL CHECK (char_length(reason) BETWEEN 20 AND 500),
  scope text NOT NULL CHECK (scope = 'read'), duration_minutes int NOT NULL CHECK (duration_minutes BETWEEN 15 AND 120),
  status text NOT NULL CHECK (status IN ('requested','approved','denied','expired','revoked')),
  requested_at timestamptz NOT NULL, approved_at timestamptz, starts_at timestamptz, ends_at timestamptz,
  post_review_by uuid, post_review_at timestamptz, post_review_note text,
  CHECK (approver_id IS NULL OR approver_id <> requester_id),
  CHECK (post_review_by IS NULL OR post_review_by <> requester_id));
CREATE TABLE legal_requests (id uuid PRIMARY KEY, received_at timestamptz NOT NULL, authority text NOT NULL, legal_basis text NOT NULL,
  scope_desc text NOT NULL, counsel_reviewer text, counsel_decision text NOT NULL CHECK (counsel_decision IN ('pending','valid','invalid')),
  borrower_ids uuid[] NOT NULL DEFAULT '{}', fulfilled_at timestamptz, created_by uuid NOT NULL, notes text);
CREATE TABLE incident_affected (incident_id uuid NOT NULL, borrower_id uuid NOT NULL, notified_at timestamptz,
  notification_id uuid, PRIMARY KEY (incident_id, borrower_id));

-- 0099_reference_seed.sql: planes row, legal_texts v1 (§7.6), benchmarks 2026-10 (synthetic), ceiling_params '2026-10-01' (§14),
--   gremios (synthetic), chain_heads genesis rows. Synthetic personas are seeded by `npm run seed`, never by migrations.
```

### 4.5 DB roles, grants and row-level security

#### 4.5.1 Roles (all `NOLOGIN`; the app connects as the owner and switches with `SET LOCAL ROLE` inside every transaction)

| DB | Role | Used for | Claims required |
|---|---|---|---|
| bo_b | `app_public` | Unauthenticated: signup start, OTP verify before a session exists, `/verificar`, public complaint form, `/n/:id` link resolver | `app.request_id` |
| bo_b | `app_borrower` | Borrower session requests | `app.borrower_id`, `app.actor_id` |
| bo_b | `app_lender` | Portal + API. Data reads only under an `AccessGrant` | `app.lender_id`, `app.actor_id`, and `app.consent_id` for data reads |
| bo_b | `app_reviewer` | Review queue pages | `app.staff_id` |
| bo_b | `app_support` | Support ticket pages | `app.staff_id`, `app.ticket_id` |
| bo_b | `app_security` | Security officer, read-only logs | `app.staff_id` |
| bo_b | `app_compliance` | Complaints oversight, legal-request register, ASFI export *request* | `app.staff_id` |
| bo_b | `app_breakglass` | Engineer during an approved emergency grant (read-only) | `app.staff_id`, `app.grant_id` |
| bo_b | `app_promoter` | Promoter view | `app.staff_id` |
| bo_b | `app_system` | Jobs, event subscribers, pipeline, approved exports | `app.actor_id = 'job:<name>'` |
| control | `ctl_public` / `ctl_workforce` / `ctl_lender_admin` / `ctl_staff_admin` / `ctl_security` / `ctl_api` / `ctl_system` | Login ceremonies / own session + credentials + directory reads / own-lender user admin / staff + promoter admin / read-only logs, alerts, gates, incidents (ack/close alerts) / API client, cert, key and nonce lookups / jobs | `app.staff_id` or `app.lender_id` as relevant |

**There is no engineer role in `bo_b`.** Engineers have no grants on any personal table. Their only path is `app_breakglass`, gated by an approved grant row (NN05).

#### 4.5.2 Policy helper functions (`SECURITY DEFINER`, `STABLE`, `SET search_path = public`, owned by the migration owner)

```sql
-- Deny-by-default at the database: a lender can read a row only for the consent named in its claim,
-- if that consent is active, unexpired, granted to this lender, and covers the row's scope.
CREATE FUNCTION lender_can_read(b uuid, scope text) RETURNS boolean AS $$
  SELECT EXISTS (SELECT 1 FROM consent_state cs
    WHERE cs.consent_id = app_claim_uuid('app.consent_id') AND cs.grantee_id = app_claim_uuid('app.lender_id')
      AND cs.borrower_id = b AND cs.kind = 'data_share' AND cs.status = 'active'
      AND cs.expires_at > app_now() AND scope = ANY (cs.scopes)) $$ LANGUAGE sql STABLE SECURITY DEFINER;
CREATE FUNCTION lender_has_active_consent(b uuid) RETURNS boolean AS $$      -- list views, confirmed profile flags
  SELECT EXISTS (SELECT 1 FROM consent_state cs WHERE cs.grantee_id = app_claim_uuid('app.lender_id') AND cs.borrower_id = b
    AND cs.kind = 'data_share' AND cs.status = 'active' AND cs.expires_at > app_now()) $$ LANGUAGE sql STABLE SECURITY DEFINER;
CREATE FUNCTION reviewer_can_see(b uuid) RETURNS boolean AS $$             -- only items in MY queue
  SELECT EXISTS (SELECT 1 FROM review_items r WHERE r.subject_borrower_id = b
    AND r.status IN ('assigned','pending_second','escalated')
    AND app_claim_uuid('app.staff_id') IN (r.assigned_to, r.second_assignee)) $$ LANGUAGE sql STABLE SECURITY DEFINER;
CREATE FUNCTION support_can_see(b uuid) RETURNS boolean AS $$              -- ticket-scoped, after in-app identity confirmation
  SELECT EXISTS (SELECT 1 FROM complaints c WHERE c.id = app_claim_uuid('app.ticket_id') AND c.borrower_id = b
    AND c.assigned_to = app_claim_uuid('app.staff_id') AND c.status IN ('received','in_progress','escalated')
    AND c.identity_confirmed_at IS NOT NULL) $$ LANGUAGE sql STABLE SECURITY DEFINER;
CREATE FUNCTION breakglass_can_see(b uuid) RETURNS boolean AS $$
  SELECT EXISTS (SELECT 1 FROM emergency_access_grants g WHERE g.id = app_claim_uuid('app.grant_id')
    AND g.requester_id = app_claim_uuid('app.staff_id') AND g.borrower_id = b AND g.status = 'approved'
    AND app_now() BETWEEN g.starts_at AND g.ends_at) $$ LANGUAGE sql STABLE SECURITY DEFINER;
```

#### 4.5.3 Grant and policy matrix (`policy-matrix.ts` is the source; this is the normative content)

Legend: `S` select, `I` insert, `U(cols)` update limited to columns, `D` delete, `—` nothing. Policy tags: **own** = `borrower_id = app.borrower_id` (USING + WITH CHECK). **lscope** = `lender_can_read(borrower_id, scope_key)`. **lany** = `lender_has_active_consent(borrower_id)`. **lid** = `lender_id = app.lender_id`. **rev** = `reviewer_can_see(borrower_id)`. **sup** = `support_can_see(borrower_id)`. **bg** = `breakglass_can_see(borrower_id)`. **sys** = `true`. ENABLE + FORCE RLS is on for every table below.

| Table | public | borrower | lender | reviewer | support | breakglass | security | compliance | promoter | system |
|---|---|---|---|---|---|---|---|---|---|---|
| borrowers | — (account creation runs as `app_system` with actor `system:signup` after OTP proof) | S U(business_type, gremio_id, preferred_channel, display_name, full_name_enc, nit_*, onboarding_step) own | S(id, business_type, gremio_id, scope_key) lscope | S rev | S sup | S bg | — | — | — | S I U D sys |
| borrower_credentials, borrower_devices, borrower_sessions, borrower_passkeys, stepup_challenges | — (created by the auth core as `app_system` after OTP proof) | S I U own | — | — | — | — | — | — | — | S U D sys |
| otp_challenges | I S U(attempts, verified_at, consumed_at) | S I U own | — | — | — | — | — | — | — | D sys |
| identity_checks | — | S I U own | S(id, borrower_id, decision, decided_at, ocr_name_enc, is_adult, scope_key) lscope **and** decision='verified' | S rev | S(decision, decided_at, status) sup | S bg | — | — | — | S I U sys |
| kyc_images | — | I own (no S) | — | S rev | — | — | — | — | — | S U D sys |
| duplicate_cases | — | — | — | S rev | — | S bg | — | — | — | S I U sys |
| documents, statement_parses, document_upload_sessions | — | S I U(status) own | — | S rev | — | S bg | — | — | — | S I U sys |
| data_items, obligations, essentials, income_summaries | — | S I U(status, superseded_by, flags) own | S lscope | S rev | — | S bg | — | — | — | S I U D sys |
| qr_transactions, source_pulls, corrections | — | S own (corrections: I) | — | S rev | — | S bg | — | — | — | S I U D sys |
| profile_flags | — | S own | S lany **and** visible_to_lender | S rev | — | S bg | — | — | — | S I U sys |
| consent_ledger | — | S I own | S where grantee_id = app.lender_id | — | — | S bg | S (no S on `confirmation`) | S | — | S I sys |
| consent_state | — | S I U own | S where grantee_id = app.lender_id | — | S sup | S bg | S | S | — | S I U sys |
| consent_requests | — | S U(status, resolved_at, consent_id) own | S I U(status) lid | — | — | — | — | — | — | S U sys |
| consent_receipts, share_codes, abuse_reports | — | S I own (share_codes U(revoked_at)) | share_codes: — (resolution only through `ShareCodeService` as system) | — | — | S bg | abuse_reports S | abuse_reports S | — | S I U sys |
| applicant_aliases | — | — | S I lid | — | — | — | — | — | — | S I sys |
| certificates | — (verification through the `verify_certificate()` definer function, minimal columns) | S I U(status) own | S(public_id, version, status, pdf_object_key, pdf_sha256, snapshot_sha256, signer_*, issued_at, expires_at, scope_key) lscope | — | — | S bg | — | — | — | S I U sys |
| certificate_verifications | I | S own | — | — | — | — | S | — | — | S sys |
| ceiling_results | — | S I own | S lscope | — | — | S bg | — | — | — | S I U sys |
| rebuild_plans, rebuild_checkins | — | S U own | rebuild_plans S(status) where referral lid | — | — | S bg | — | — | — | S I U sys |
| access_tokens, idempotency_keys | — | — | S I lid | — | — | — | — | — | — | S U D sys |
| applications, lender_decisions, loans, referrals, lender_exports | — | referrals S U(status, responded_at) own | S I U(status, decided_at) lid | — | — | S bg | — | — | — | S I U sys |
| repayment_submissions, repayment_reports | — | repayment_reports S own | S I lid | — | — | — | — | — | — | S I U(superseded_by) sys |
| webhook_deliveries, lender_daily_volume | — | — | — | — | — | — | S | — | — | S I U sys |
| complaints, complaint_events | I (web form) | S I own | — | — | S U(status, response_enc, responded_at, identity_confirmed_at) where `id = app.ticket_id AND assigned_to = app.staff_id` | — | — | S | — | S I U sys |
| complaint_drafts, support_verifications, recovery_cases, data_exports, erasure_requests | (drafts: I by the inbound webhook) | S I U own | — | — | support_verifications S U(used_at, used_by_staff_id) | — | — | — | — | S I U D sys |
| retained_identities | — | — | — | — | — | — | — | — | — | S I sys (export job only) |
| review_items, review_decisions | — | — | — | S U(status, decisions…) / I decisions where me ∈ {assigned_to, second_assignee} | — | — | S | — | — | S I U sys |
| emergency_access_grants | — | — | — | — | — | S where requester = me | S | — | — | S I U sys (console service runs request/approve as system after the permission check) |
| promoter_tickets | — | — | — | — | — | — | — | — | **view `promoter_ticket_status` only** | S I U sys |
| audit_log | I (actor_type='anonymous') | S where subject = me AND borrower_visible. I (actor = me) | I (actor ∈ lender_*, lender_id = me) | I | I | I | S, I | S, I | I | S I |
| notifications, notification_links | (links: S by id) | S own | — | — | — | — | — | — | — | S I U D sys |
| legal_texts, benchmarks, ceiling_params, gremios | S | S | S | S | S | S | S | S | S | S (+ I for reference seeding) |
| kms_data_keys, objects, jobs, job_schedules, domain_events, event_consumptions, rate_limit_buckets, form_tokens, device_uid*, pow_redemptions, chain_heads, chain_checkpoints | — (auth core uses definer functions for rate limits, form tokens and PoW) | — | — | — | — | — | chain_checkpoints S | — | — | S I U (D on housekeeping tables) |

`UPDATE` and `DELETE` are **never** granted on append-only tables (§4.5.4) to any role, `app_system` included. `TRUNCATE` is revoked from all app roles on all tables. **Matrix test** (`src/core/db/policy-matrix.test.ts`, Phase A): for every table × role × privilege it compares `has_table_privilege` / `has_column_privilege` with the matrix. It also asserts `relrowsecurity AND relforcerowsecurity` on every table in `bo_b`, and runs a behavioral probe per tag (e.g. a lender with consent A cannot select a `data_items` row of consent B. A reviewer without an assignment sees 0 rows).

#### 4.5.4 Append-only and immutability enforcement

| Table | Mechanism |
|---|---|
| `audit_log` (both DBs), `consent_ledger` | No U/D/TRUNCATE grants + `forbid_mutation` row and statement triggers + `chain_link_check` trigger + hourly and on-demand verification (§18.3) + daily WORM segments + signed checkpoints |
| `chain_checkpoints`, `consent_receipts`, `legal_texts`, `ceiling_params`, `benchmarks`, `review_decisions`, `repayment_submissions`, `certificate_verifications`, `complaint_events`, `launch_gate_events`, `config_changes`, `incident_events` | No U/D grants + `forbid_mutation` triggers |
| `documents` (core columns), `data_items` (values), `kyc_images` (`sha256`, `object_key`) | Column-limited UPDATE grants + immutability triggers comparing `OLD`/`NEW` |
| `consent_state` | `consent_state_guard` ties every row to its ledger entry (projection cannot diverge) |
| `borrower_devices` | `CHECK` enforces the 24 h cooling-off floor |
| Superuser | PGlite's superuser can `ALTER TABLE … DISABLE TRIGGER`. That is exactly what `npm run demo:tamper` does, and the chain verifier plus WORM checkpoints detect it (NN06). In production the app never holds a superuser credential |

### 4.6 Retention (data inventory summary; full per-column inventory in `src/core/db/inventory.ts` → `docs/data-inventory.md`)

| Data | Retention (default, pending counsel per 3.4) | Mechanism |
|---|---|---|
| Raw KYC images (CI front/back, selfie, liveness frames) | 90 days after decision (dispute window) | `kyc.purgeRaw`: delete object + destroy DEK, set `raw_purged_at` |
| KYC match results + vendor reference | Account lifetime. After deletion, only name + CI in `retained_identities` while consent records exist (10 y) | `erase` hooks |
| Phone, CI, NIT, name | Account lifetime | `erase`: ciphertext nulled, BI kept 30 days for fraud dedupe of rapid re-signups, then nulled |
| Uploaded documents | Account lifetime. WORM ciphertext persists up to 10 y but is **crypto-shredded** at deletion | DEK destruction |
| Profile values (items, obligations, essentials, summaries, transactions, flags) | Account lifetime | `erase` deletes rows (`app_system` D) |
| Consent ledger, consent state, receipts | 10 y (reference: past ASFI bureau rule, 1.4 H) | AO; pseudonymous |
| Audit logs (both planes) | 10 y | AO + WORM |
| Certificates | PDF: shredded at deletion or 1 y after expiry. Row kept as `revoked`/`expired` 10 y | Job + DEK destruction |
| Lender decisions, loans, repayment reports | 10 y pseudonymized (open decision §26) | Kept, excluded from any sharing after deletion |
| Complaints | 5 y after closure (ASFI consumer rules, counsel) | `retention.enforce` |
| Sessions 30 d; OTP 24 h; step-up 30 d; notifications 1 y; tokens 24 h after expiry; idempotency 24 h; nonces 5 min; exports 24 h; backups 35 d | | Housekeeping jobs |
| Workforce accounts | 2 y after offboarding | `retention.enforce` |

**Never collected (NN07):** ethnicity, language, religion, politics, protest participation, precise location. No language preference is stored: Aymara audio is offered on every screen and the choice is not persisted. GPS is never requested (`Permissions-Policy: geolocation=()`). Gremio/market is the only location-like attribute, it is self-declared, and it is never a model input (the ceiling ignores it). Test `nn07-collect-the-minimum` scans every column name and every inventory purpose against a deny-list (`ethnic|etnia|idioma|language|lengua|relig|politic|protest|marcha|bloqueo_particip|gps|lat|lon`).

### 4.7 Spec 2.7 entities → tables

| Spec entity | Tables |
|---|---|
| Borrower | `borrowers` (+ `borrower_credentials`, `borrower_devices`, `borrower_passkeys`, `borrower_sessions`) |
| IdentityCheck | `identity_checks`, `kyc_images` (raw, auto-deleted), `duplicate_cases`, `review_items(queue='identity')` |
| DataItem | `data_items` + typed tables `obligations`, `essentials` (same tier/source/evidence columns); `qr_transactions` (evidence-level) |
| Document | `documents`, `objects` (WORM), `statement_parses` |
| Obligation | `obligations` |
| IncomeSummary | `income_summaries` (inputs hash + algorithm version) |
| Certificate | `certificates`, `certificate_verifications`, `share_codes` |
| Consent | `consent_ledger` (append-only, hash chain), `consent_state` (guarded projection), `consent_requests`, `consent_receipts`, `chain_checkpoints` |
| AccessEvent | `audit_log` rows with `category='data_access'` (tamper-evident); borrower view `borrower_access_log` |
| Lender / LenderUser | control: `lenders`, `lender_branches`, `lender_settings`, `workforce_users(kind='lender_user')`, `workforce_credentials`, `api_clients`, `api_client_certs`, `api_client_keys` |
| LoanOutcome | `applications`, `lender_decisions`, `loans`, `repayment_submissions` (signed), `repayment_reports` |
| CeilingResult | `ceiling_results` + `ceiling_params` |
| Complaint | `complaints`, `complaint_events`, `complaint_drafts` |

---

## 5. Cryptography and key management (ASVS L3 scope)

### 5.1 Key hierarchy (per plane; production = KMS key ring per plane, HSM-backed)

```
VAULT_DIR (default <root>/.vault-dev, mode 0700; boot refuses if inside src/ or config/, if mode is looser than 0700/0600,
           or if APP_ENV=production with a dev vault)
├── control/
│   ├── kek-v1.key                    256-bit root KEK (control plane)
│   ├── tokens-v1.key                 HMAC key for workforce invite/session token lookups, PoW challenges, CSRF pre-cookies
│   └── sign/audit-v1.ed25519.pem     control audit checkpoints
├── bo-b/
│   ├── kek-v1.key                    256-bit root KEK (BO-B) ─ wraps every BO-B DEK (kms_data_keys rows)
│   ├── pepper-pin-v1.key             argon2id secret input
│   ├── bi-ci-v1.key  bi-phone-v1.key  bi-nit-v1.key  bi-share-v1.key  bi-counterparty-v1.key  bi-applicant-v1.key  bi-device-v1.key
│   ├── otp-v1.key  codes-v1.key      HMAC keys for OTPs and low-entropy codes (recovery, support, share-code lookups)
│   └── sign/{consent-ledger,audit,receipts,webhooks,assertions}-v1.ed25519.pem
├── pki/                              dev-root-ca, server (SAN localhost,127.0.0.1), lender-client-ca, clients/bancoa-api-client.{key,crt},
│                                     test-rogue-ca, mock-bancoa-ca, perfilqr-to-bancoa.{key,crt}
├── pdf/dev-signer.p12 + dev-signer.pass   RSA-3072, CN "DEV Firma de prueba (no certificada)"
└── mock-bancoa/sign-v1.ed25519.pem  (the mock "Banco A" keys, a separate trust domain)
```

**DEKs** (rows in `kms_data_keys` of the same DB, wrapped by that plane's KEK with AES-256-GCM, AAD `kek-wrap|<plane>|<dek_id>|<purpose>`):

| DEK purpose | Protects |
|---|---|
| `field:identity` | `ci_enc`, `nit_enc`, `full_name_enc`, `ocr_*_enc` |
| `field:contact` | `phone_enc`, `to_enc`, `contact_phone_enc` |
| `field:financial` | `value_enc`, `amount_enc`, `summary_enc`, `details_enc`, `monthly_equivalent_enc`, `items_enc`, `total_enc`, ceiling `inputs_enc`/`outputs_enc`, certificate `snapshot_enc`, `result_enc` |
| `field:support` | complaint `description_enc`/`response_enc`, `note_enc` columns |
| `doc:<documentId>` | One per uploaded document (crypto-shred unit) |
| `kyc:<checkId>` | All raw images of one identity check |
| `cert:<certificateId>`, `export:<id>`, `backup:<id>`, `upload:<sessionId>` | Objects of that unit |
| `legal-hold` | `retained_identities` |

`LocalKms` holds KEK bytes inside a closure and exposes only `wrap(plane, dek, ctx)` and `unwrap(plane, wrapped, ctx)`. Unwrapped DEKs live in an in-memory LRU (256 entries, TTL 10 min) that is zeroed on eviction. **Production swap:** `CloudKms` implements the same interface (`GenerateDataKey`/`Decrypt` with encryption context = the AAD above).

### 5.2 Field-level encryption format

```
byte 0        : format version 0x01
bytes 1..16   : DEK id (UUID, 16 bytes)
bytes 17..28  : IV (96-bit, crypto.randomBytes)
bytes 29..n-17: AES-256-GCM ciphertext of UTF-8 plaintext (canonical JSON for structured values)
last 16 bytes : GCM tag
AAD = UTF-8("perfilqr:v1|" + planeId + "|" + table + "|" + column + "|" + rowId)
```

```ts
// src/core/crypto/envelope.ts
export interface FieldRef { table: string; column: string; rowId: string }
export type DecryptPurpose = 'owner_view'|'lender_view'|'review'|'support_unmask'|'breakglass'|'pipeline'
  |'export'|'notification_delivery'|'certificate_render'|'ceiling_compute'|'asfi_archive'|'dedupe';
export interface FieldCrypto {
  encrypt(ref: FieldRef, value: string | Record<string, unknown>): Promise<Buffer>;
  /** Staff purposes ('review'|'support_unmask'|'breakglass'|'asfi_archive') REQUIRE accessEventId (log first, then decrypt). */
  decrypt<T = string>(ref: FieldRef, ct: Buffer, opts: { purpose: DecryptPurpose; accessEventId?: string }): Promise<T>;
}
```

- The DEK for a column comes from the static map `columnKeyPurpose` in `envelope.ts`. The row id **must** be generated before encrypting (UUIDv7 in TS), so AAD binding is always possible.
- Moving a ciphertext to another row, column, table or plane fails the GCM tag check (tested in NN02/NN03).
- IV uniqueness: random 96-bit IVs. `field:*` DEKs rotate when `encrypt_count` passes 2^30 or after 1 year, whichever comes first.
- Objects use the same format with `table='objects'`, `column=bucket`, `rowId=key`. Chunked uploads use 1 MiB records, each with its own IV and AAD suffix `|chunk:<n>`.

### 5.3 Blind indexes

`bi(kind, value) = HMAC-SHA-256(key[kind][v], "perfilqr:bi:" + kind + "|" + normalize(kind, value))`. Full 32 bytes are kept: exact-match duplicate checks need no truncation, and the keys never leave the vault. Normalization:

| Kind | Normalization |
|---|---|
| `ci` | Uppercase, strip spaces/dots/hyphens. Drop a trailing expedition code `(LP\|CB\|SC\|OR\|PT\|CH\|TJ\|BE\|PD)`. Split number and complement: `"1234567-1E LP"` → `"1234567\|1E"` |
| `phone` | E.164. Bolivian mobiles: `+591` + 8 digits starting with 6 or 7 |
| `nit` | Digits only |
| `share` | Crockford base32 uppercase, hyphens removed, `O→0`, `I/L→1` |
| `counterparty` | Lowercase account number or QR alias, trimmed, with the institution code prefix |
| `device` | Raw random device-UID bytes |
| `applicant` | `lenderId + "\|" + borrowerId` → `applicant_id = "apl_" + base32(first 16 bytes)` |

Rotation: new rows are written with `v+1`. Lookups compute every active version until the re-index job (`npm run keys:rotate -- --bi ci`) finishes rewriting `*_bi` and `*_bi_v`.

### 5.4 PIN hashing (argon2id + pepper)

- `crypto.argon2('argon2id', { message: PIN (6 ASCII digits), nonce: 16 random bytes, parallelism: 1, tagLength: 32, memory: 65536 /* KiB = 64 MiB */, passes: 3, secret: pepper (32 B from vault), associatedData: borrowerId (16 B) })`. Measured on the dev Mac at about 80 ms. It runs **outside** DB transactions on the libuv pool.
- Stored as `$argon2id$v=19$m=65536,t=3,p=1,k=<pepperVersion>$<salt b64>$<hash b64>`. On successful login, a hash with outdated parameters or pepper version is rehashed.
- Why the pepper matters: a 6-digit PIN has only 10^6 values, so offline cracking of a stolen hash is trivial **unless** the pepper (vault/KMS, never in the DB) is also stolen. Online guessing is bounded by the lockout ladder (§6.1.6).
- Weak-PIN deny-list (rejected at set time): all-same digits, ascending or descending runs (`123456`, `654321`), `123123`, `121212`, `112233`, `000000`, `202020`, and the last 6 digits of the borrower's own phone. Spanish error: "Ese PIN es fácil de adivinar. Elige otro."

### 5.5 Tokens and codes

| Secret | Format | Storage | TTL |
|---|---|---|---|
| Borrower/workforce session | 32 random bytes, base64url | SHA-256 | idle/absolute per §6 |
| Device binding secret | `<deviceId>.<32 B b64url>` | SHA-256 of secret | 400 d (cookie) |
| API access token | `at.bo-b.<32 B b64url>` | SHA-256 | 300 s |
| Workforce invite | 32 B | SHA-256 | 72 h |
| OTP | 6 digits (`crypto.randomInt`) | HMAC(otp key, `challengeId\|code`) | 5 min, 5 attempts |
| Share code | 8 Crockford chars (40 bits), shown `K7M2-QX9P` | blind index `share` | 30 d, rotatable |
| Recovery code (in person) | 10 Crockford chars (50 bits) | HMAC(codes key) | 30 min |
| Support verification code | 6 digits | HMAC(codes key) | 10 min, single use |
| Receipt code | 8 Crockford chars, public | plaintext + Ed25519 receipt signature | permanent |
| Notification link id, certificate `public_id` | 22 base62 chars (~131 bits) | plaintext (unguessable, no data) | link 7 d; cert = validity |

All randomness comes from `node:crypto`. The static scan (`npm run scan:static`) fails on `Math.random` anywhere in `src/`.

### 5.6 Signing keys

| Key (kid) | Alg | Signs | Verified by |
|---|---|---|---|
| `bo-b:consent-ledger:v1` | Ed25519 | Daily consent-ledger checkpoints | `npm run audit:verify`, lenders (published) |
| `bo-b:audit:v1`, `control:audit:v1` | Ed25519 | Daily audit checkpoints | `audit:verify` |
| `bo-b:receipts:v1` | Ed25519 | Consent receipts (canonical JSON) | Borrower download, `/comprobantes/:code` |
| `bo-b:webhooks:v1` | Ed25519 | Outgoing webhooks (RFC 9421) | Banco A (mock receiver) |
| `bo-b:assertions:v1` | Ed25519 | Ley 393 authorization assertions sent to Banco A core | Mock Banco A core |
| `dev-pdf-signer` | RSA-3072 PKCS#7 (SHA-256), detached in PDF `/ByteRange` | Certificate PDFs | `/verificar` upload check, any PDF reader |
| Lender keys (`api_client_keys`) | Ed25519 | Lender API requests (RFC 9421), repayment CSVs | Our gateway |

Public keys are published as a JWKS (OKP, `crv: Ed25519`) at `https://localhost:9443/.well-known/jwks.json` and `https://localhost:8443/.well-known/jwks.json`. Retired keys stay published with `"status": "retired"` for 10 years so old checkpoints and receipts still verify.

### 5.7 Rotation (yearly and after any incident, 1.4 C)

`npm run keys:rotate -- --plane BO-B --what <kek|dek:<purpose>|bi:<kind>|sign:<purpose>|pepper>`:

- **KEK**: write `kek-v2.key` and rewrap every DEK row (cheap). `kek_version` is updated, and v1 is deleted after a verification pass.
- **DEK**: the new version becomes `active` and the old one `decrypt_only`. The background `crypto.reencrypt` job rewrites ciphertexts in batches of 500 rows per transaction.
- **Blind index**: dual-version lookups during reindex (§5.3).
- **Signing**: new kid. The old key stays verify-only.
- **Pepper**: `k=<v>` in the hash string. A PIN is rehashed under the new pepper at its next successful verification. Both peppers stay loaded until every hash has migrated.

`keys.ageCheck` raises `keys.rotation_due` at 365 days. `docs/incident-response-plan.md` lists rotate-all as a mandatory containment step.

### 5.8 TLS

- All listeners: `minVersion: 'TLSv1.2'` and `ecdhCurve: 'X25519:P-256:P-384'`. Ciphers: TLS 1.3 suites plus `ECDHE-(ECDSA|RSA)-(AES256-GCM-SHA384|CHACHA20-POLY1305|AES128-GCM-SHA256)`, `honorCipherOrder: true`. TLS 1.3 is negotiated whenever the client supports it (preferred).
- HSTS on every HTTPS response: `max-age=63072000; includeSubDomains; preload` (production). Dev on `localhost` uses `max-age=300`, so other local projects are not pinned. The header is always present.
- Lender API: client cert required and validated against `lender-client-ca` only (`rejectUnauthorized: true`). The app then maps `x5t#S256 = base64url(SHA-256(peerCertificate.raw))` to `api_client_certs` and checks `not_after`/`revoked_at`.
- Outbound to Banco A (mock): mTLS with `perfilqr-to-bancoa` and pinned `mock-bancoa-ca`.
- **NN02 TLS checks** (automated): a TLS 1.1 client is rejected on every listener, a default client negotiates `TLSv1.3`, a no-cert or rogue-CA client is rejected on `:9443`, and HSTS is present on all surfaces.
- At rest: field and object encryption are always on. The PGlite data directories rely on host full-disk encryption in dev (FileVault check in `npm run gates`, warning only). Production uses managed AES-256 storage encryption (documented control, infrastructure gate).

### 5.9 Secrets handling

- Secrets come only from `VAULT_DIR`; config files hold paths and parameters. `config.ts` refuses to boot if any config value matches a key-material pattern (`-----BEGIN`, 32+ char base64 or hex in a key named `*key*|*secret*|*pass*`). `npm run scan:secrets` scans the repo (excluding `.vault-dev/`, `var/`, `node_modules/`) for the same patterns and for `.p12`/`.pem` files.
- The redacting logger drops keys matching `/pin|otp|code|token|secret|password|cookie|authorization|ci|nit|phone|telefono|name|nombre|amount|monto|selfie|image/i` and masks long digit runs.
- The dev vault is created by `npm run setup` with a `README-DEV-ONLY.txt`. Boot logs a warning banner in synthetic mode. `dataMode=real` requires `VAULT_IMPL=cloud`, so a dev vault can never hold real-data keys.
