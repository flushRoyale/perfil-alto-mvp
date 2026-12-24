# Perfil Alto MVP - Technical Design

**Lens:** product & field operations — borrower and loan-officer journeys on low-end Android phones over 3G, without relaxing any security rule.
**Source of truth:** `MVP_Website_Spec_El_Alto_Pilot.md` v0.1 (12 Oct 2026). Every section below cites the spec section it implements (`§1.4 D`, `F4`, `NN-8` = non-negotiable #8).
**Working product name:** *Perfil Alto* ("tu perfil financiero verificado"). Dev domains are `localhost:<port>`; production placeholders use `*.perfilalto.example`. No real organization's branding is reproduced; Banco A appears only as the named pilot counterparty, as in the spec.

Keywords: **MUST** = required for the MVP build; **SHOULD** = expected unless a module agent documents why not; **MAY** = optional.

---

## 0. Design summary — the decisions that matter most

1. **Two kinds of database, physically separate.** A *control plane* (`control`: org users, lender API clients, launch gates, alerts) and one *data plane per country × profile* (`BO-B` only). Each plane is its own PGlite instance in its own directory, with its own root KEK, HMAC keys, signing keys, object-store root, audit hash chain and consent ledger. Borrower personal data lives **only** in `BO-B` (NN-3).
2. **Deny-by-default happens three times for lender reads.** (a) The API gateway / portal guard checks a consent-bound, certificate-bound token. (b) Every lender query runs as DB role `app_lender`, with RLS policies that call `lender_consent_covers(borrower, scope, tier)` against the consent projection. (c) RLS also requires that an access event was written **in the same transaction** (`access_logged()`). So a forgotten `WHERE`, or a forgotten audit call, returns zero rows instead of leaking (NN-1, NN-6).
3. **Consent is something only the borrower can create, and the database checks it.** The ledger append function grants `EXECUTE` only to `app_borrower`. It requires a completed, unused step-up challenge (PIN + OTP) whose action hash equals the hash of the consent draft. It refuses devices that are cooling off or marked as staff devices. In assisted mode the officer's tablet only **waits**; the borrower confirms on their own phone, by QR or a 6-digit request code (NN-8, F4).
4. **The ledger is append-only, and the database itself verifies the hash chain.** Each record's hash is `SHA-256(prev_hash ‖ SHA-256(JCS payload))`. The DB computes this on insert and rejects forks. Rows can never be updated or deleted, even by the superuser (triggers). Each day an Ed25519-signed checkpoint is written to write-once storage. `npm run audit:verify` re-checks everything independently.
5. **Tier integrity is a DB constraint.** Only `app_system` pipelines can write `verified` rows, and only from a source checked at origin (Banco A pull, KYC vendor). Uploads are capped at `self_reported` + `document_attached`, and only when the document passed scanning and forensics. Self-reports never override verified values (NN-9, §2.3).
6. **Crypto-shredding gives deletion that works with write-once storage.** The key hierarchy is plane KEK → per-borrower DEK → per-object DEK. Deleting an account destroys the borrower DEK, so write-once documents become unreadable. Only legally retained records survive: the consent ledger, audit events, and a separately keyed retained identity (F5, §1.4 L).
7. **3G-first web app.** It is server-rendered HTML (Hono JSX), uses no web fonts, ships one CSS file of ≤ 12 KB gzipped and an SVG sprite, and loads ≤ 2 small scripts per page. Page-weight budgets are enforced by tests. Every flow is resumable from server-side state. Uploads are chunked and resumable, and the client compresses images to ≤ 300 KB. The service worker caches only static assets and the offline page. Personal pages are sent `Cache-Control: no-store`, and logout sends `Clear-Site-Data` (F1, §2.6).
8. **Plain-Spanish consent you can understand.** Each consent screen lists data items with an icon and a tier label. Purpose and duration are one line each. "Puedes cancelar…" appears on every screen. There is an audio button (Web Speech API), plus an Aymara audio slot keyed to the consent-text version. An optional 3-question comprehension check produces **anonymous** evidence for the launch gate. Revoking takes at most 3 taps, entering the PIN does not count as a tap, and the PIN is the only factor (§1.4 D, F5).
9. **Affordability ceiling v0 is a transparent annual stressed cash flow.** The stress is "2× the worst past scenario". The worst scenario is the larger of the reference May–June 2026 blockade (≈ 1 month of net income lost) and the borrower's own observed blockade loss, combined with 2× the worst essentials-inflation episode. Shock months are left out of the base income, so the blockade is never held against the borrower (DS 5630 spirit), but it does calibrate the stress. The math uses integer centavos and is a pure, versioned, reproducible function. It produces Spanish reason codes ranked by counterfactual impact. It is never a score (§2.5).
10. **The lender records a decision in ≤ 2 minutes on one page.** That page shows tiers next to every value, the certificate, the ceiling, and a 3-button decision with pre-suggested reason codes. Decision time is measured and shown on the pilot dashboard (F6).
11. **Notifications can carry only safe content.** Templates accept only a typed set of parameter kinds: short link, lender display name, date, time, tracking number, and OTP (OTP template only). A runtime detector blocks amounts, CI numbers, phone numbers and long digit runs. Every message ends with the scam warning (NN-10).
12. **Launch gates are data plus code.** The 11 gates of §1.5 and the 12 non-negotiables are rows with evidence slots. `npm run gates` prints GO/NO-GO, and the server refuses to boot in `LAUNCH_MODE=pilot` unless every blocking gate is approved (§1.5: "Security gates block launch").
13. **Buildability.** The build is one foundation agent followed by **8 parallel module agents in a single wave**. Ownership is disjoint by directory. Modules plug in through pre-created manifests, route constants, scoped-data providers, review handlers, home cards, template registries and fakes, so no shared file is ever edited in Phase B.

---

## 1. Scope & assumptions

### 1.1 Implemented in code (MVP)

| Capability | Spec | Module |
|---|---|---|
| Borrower signup / login / OTP / 6-digit PIN / device binding / 24 h new-device cooling-off / step-up / passkeys (login) / lockout / bot guard / in-person + liveness recovery / logout leaving no personal data | §1.4 A, F1, NN-4 | foundation (primitives) + `onboarding` (flows) |
| KYC capture (CI front/back, selfie, passive → active liveness), vendor adapter, duplicate detection (CI, face, phone, device), review queue with two-reviewer rejection, 90-day raw-image deletion, NIT optional, legal-capacity (age ≥ 18) check | §1.4 B, F1, NN-7 | `onboarding` |
| Document pipeline: PDF/JPG/PNG only, magic-byte sniffing, size limits, malware heuristics, SHA-256 at upload, write-once storage, forensics, active-content stripping, isolated parsing, statement parser | §1.4 F, F2, NN-9 | `documents` |
| Profile: Banco A QR/account pull (Ley 393 Art. 472 authorization), income summary (median / best / worst / volatility), obligations incl. pasanaku, essentials with benchmarks, business costs, savings, corrections & flags, tiers everywhere, round-trip detection, self-report conflicts, tier downgrade | F2, §2.3, §1.4 K | `profile` |
| Consent ledger (hash chain, signed checkpoints), drafts, assisted handshake, consent-bound tokens, revoke, expiry, completion, receipts, webhooks, ASFI archive export, coercion signals, report abuse, comprehension check | §1.4 D, F4, F5, NN-1, NN-8 | `consent` |
| Income certificate (signed PDF, QR, share code, `/verificar`, verification log), affordability ceiling v0 | F3, §1.4 F, §2.5 | `outputs` |
| Lender API v0 handlers, OAuth token endpoint, portal (officer / risk manager / lender admin), decisions, repayment API + signed CSV, referrals, exports (off by default, watermarked), lender CLI, mock Banco A | §1.4 E, F6, F7, §2.8 | `lender` (gateway = foundation) |
| Staff console: review queues, support (masked / unmask with reason), complaints back office, break-glass, access reviews, SoD, offboarding, security-officer views, alert rules, incidents (72 h), legal requests, launch-gates UI, metrics | §1.4 G, H, N, F9, F10 | `console` |
| Home, Mis datos (access log, download JSON+PDF, delete, devices, phone change, PIN change), rebuild track (F8), complaints intake + tracking, public pages (§2.6), legal texts with history | F5, F8, F10, §2.6 | `selfservice` |
| Encryption (TLS 1.2+ / 1.3, AES-256-GCM field + object + backup), envelope KMS, blind indexes, Argon2id PIN, Ed25519 signing, RFC 9421 message signatures, mTLS, HSTS, CSP | §1.4 C, NN-2 | foundation |
| Tamper-evident audit log, borrower-visible access log, alert core, job scheduler, outbox patterns, write-once object store, backups + monthly restore test | §1.4 H, J, NN-6 | foundation |

### 1.2 Mocked behind adapters (local, deterministic, synthetic only)

| Adapter (interface in `src/contracts/adapters.ts`) | Mock implementation (path) | Exact mock behavior | Production replacement |
|---|---|---|---|
| `KycVendor` | `src/modules/onboarding/kyc/mockVendor.ts` | The scenario comes from form field `mock_scenario` (dev panel / tests); it is ignored unless `KYC_PROVIDER=mock` and `LAUNCH_MODE≠pilot`. Scenarios: `pass` (doc 0.96, liveness 0.97, face 0.95) → verified; `low_confidence` (face 0.72) → review; `fail_liveness` (spoof) → retry; `fail_document` (doc 0.41) → review; `duplicate_ci` (extracted CI = another persona) → duplicate review; `duplicate_face` (face cluster = persona's) → duplicate review; `high_risk` → requires active challenge, then pass; `vendor_timeout` → 3 timeouts, then review; `minor` (DOB ⇒ 17 years) → review `UNDERAGE`. Extracted identity is taken from synthetic registry `mock/identities.ts` via `mock_identity`. `faceClusterId = HMAC(mockSeed, identity.faceSeed)`. Media are never inspected (only size/type checked). | Vendor supporting the Bolivian CI and low-end phones (§3.4) |
| `BancoACore` (QR + account history pull) | `src/modules/profile/bancoa/mockCore.ts` | Matches by CI against synthetic customers. Returns 12 months of QR collections, transactions with `counterpartyRef`, loans and savings balance. Personas `juana` and `mario` are clients; `pedro` is a client with a round-trip pattern; any other CI → `not_a_client`. It requires the authorization proof (consent id, text hash, signed receipt) and verifies the receipt signature like the real bank would. | Banco A API (co-designed; mTLS) |
| `MessagingProvider` (WhatsApp, SMS, email) | `src/platform/notify/providers/mock*.ts` | Every message goes to the `notifications` outbox + `var/<plane>/outbox.jsonl`. Numbers ending in `9` have no WhatsApp → `rejected:no_whatsapp`, then automatic SMS fallback. Numbers ending in `8` fail transiently once. Delivery receipt is immediate. Inbound WhatsApp is simulated from devtools with a provider HMAC header. | Verified WhatsApp Business provider + SMS aggregator |
| `SignatureProvider` (PDF signing) | `src/modules/outputs/certificates/devP12Signer.ts` | Signs with the dev PKCS#12 `CN=Perfil Alto DEV — firma NO certificada`. The PDF carries a visible red banner "DOCUMENTO DE PRUEBA — FIRMA NO CERTIFICADA". `certified: false` appears in all metadata. | AGETIC or a private certifier (§3.4) |
| `MalwareScanner` | `src/modules/documents/scan/heuristicScanner.ts` | Flags: EICAR string anywhere → `infected`; PE/ELF/Mach-O headers or ZIP local-file headers inside a PDF/JPG/PNG → `infected`; PDF `/JavaScript`, `/Launch`, `/EmbeddedFile`, `/RichMedia`, `/XFA` → `suspicious`; encrypted PDF → `suspicious`; compressed-stream inflation ratio > 100× or object count > 20 000 → `suspicious`. | ClamAV / vendor AV in an isolated scanning service |
| `Kms` (envelope KMS + HMAC + signing) | `src/platform/kms/localKms.ts` | Root keys are files in `var/vault/<plane>/` (mode 0600; directory 0700; load refused if wider). Wrap/unwrap uses AES-256-GCM with AAD. HMAC-SHA256 keys and Ed25519 keys are versioned. | Cloud KMS with HSM-backed root keys; HMAC via KMS `GenerateMac` |
| `ObjectStore` (write-once + lifecycle) | `src/platform/objects/localObjectStore.ts` | Files live under `var/data/<plane>/objects/<bucket>/` with a sidecar `.meta.json` (sha256, retainUntil, legalHold, deleteAfter). `put` on an existing key fails. `delete` fails while locked. The file is chmod 0444 after write. The hash is verified on every read. | S3-compatible storage with Object Lock (compliance mode) |
| `SiemSink` | `src/platform/alerts/sinks.ts` | Appends JSONL to `var/siem/<plane>.jsonl` and to the `alerts` table. | Managed SIEM |
| `GeoIp` (org users only) | `src/platform/security/geoip.ts` | Static table: private/loopback → `BO/El Alto`. Test ranges `198.51.100.0/24` → `PE/Lima` and `203.0.113.0/24` → `ES/Madrid`, used for impossible-travel tests. | Commercial GeoIP DB (org-user logins only; never used for borrowers) |
| `PasanakuDataSource` (Sommos, future) | `src/modules/profile/pasanaku/noopSource.ts` | Always `not_connected`. | Partner API if the §3.4 Sommos decision is "partner" |
| `BotGuard` escalation (PoW) | `src/platform/security/botGuard.ts` | Off by default. When enabled, a hashcash challenge of difficulty 16 bits. | Same, or a privacy-preserving challenge |

### 1.3 Organizational-only (cannot be coded) — tracked as launch gates with evidence slots

| Item | Spec | Gate id | Supporting artifact produced in code/docs |
|---|---|---|---|
| ASFI sandbox no-objection letter / counsel sign-off | §1.5 | G01 | `docs/compliance/sandbox-dossier-outline.md`, `docs/compliance/asfi-mapping.md` |
| Independent pen test, 0 open critical/high | §1.5, NN-11 | G02 / NN11 | `security_findings` tracker, auto-check "0 open critical/high", `docs/security/pentest-scope.md` |
| Threat model + DPIA reviewed | §1.5 | G03 | `docs/security/threat-model.md`, `docs/privacy/dpia-draft.md` |
| Consent comprehension tested with merchants | §1.5 | G04 | `comprehension_checks` anonymous stats + `docs/field/consent-comprehension-protocol.md` |
| Banco A security + legal review, data clauses | §1.5 | G05 | `docs/lender/lender-integration-guide.md`, consent text drafts marked BORRADOR |
| Incident-response tabletop | §1.5, NN-12 | G06 / NN12 | `docs/security/incident-response-plan.md`, incident drill mode in console |
| Backup restore tested | §1.5, §1.4 J | G07 | `npm run backup:restore-test` writes evidence automatically |
| 100% MFA staff + lender users | §1.5, NN-4 | G08 | auto-check (passkey is the only org login) |
| Logging + alerts live and tested | §1.5 | G09 | `npm run alerts:drill` evidence |
| Vendor DPAs signed | §1.5, §1.4 O | G10 | `vendors` register + `docs/vendors/due-diligence-checklist.md` |
| All officer devices in MDM | §1.5, §1.4 M | G11 | `docs/field/officer-device-policy.md`; MDM report uploaded as evidence |
| Background checks, phishing training, fractional CISO, external audit, risk register, policies | §1.4 P | (non-gate; tracked in `ops_metric_entries`) | `docs/governance/*.md` |

### 1.4 Explicit non-goals (spec §2.2 right column, plus derived)

- Native iOS/Android apps. Paid marketing. Official SEGIP / Ciudadanía Digital checks (we only provide an adapter seam `IdentityAuthority` that stays unimplemented). Direct integrations with other banks/wallets (other banks' data arrives only as uploaded statements). Our own pasanaku app (Sommos seam only). Self-report bonds or insurance. Property titles / Profile A (`BO-A` exists only as a disabled config entry and a test-only plane). **No credit score is shown, sold, or even computed in the MVP.** The "internal shadow score" default from §3.4 is **not built**, and a static test forbids `score|rating|grade|probability` fields in any outward schema. No second lender (the data model supports N lenders; config enables exactly one). No Paraguay. No lending or payments by us — ever.
- Derived non-goals: no OCR of image statements (JPG/PNG are evidence attachments only); no GPS or geolocation of borrowers; no client-side storage of personal data; no SSO federation with Banco A's IdP (seam documented; passkeys are our MFA); no marketing messages (separate opt-in column exists, and no sender uses it).

### 1.5 Assumptions

| # | Assumption | Consequence in design |
|---|---|---|
| AS1 | The MVP runs on one machine; PGlite instances are single-connection | One Node process hosts all listeners + jobs; nested transactions on the same plane are a programming error (detected); slow I/O is never done inside a transaction |
| AS2 | The production swap is node-postgres + real Postgres with the same SQL | The `Db` adapter exposes only `withRole(role, claims, fn)`; no PGlite-specific SQL is used except at boot |
| AS3 | Synthetic data only (§1.4 I) | Seeds use `is_synthetic=true`; the real messaging adapters refuse synthetic numbers; pilot mode refuses seed data |
| AS4 | Timezone `America/La_Paz` (UTC−4, no DST); locale `es-BO` | All borrower-facing dates are `dd/mm/aaaa`, 24 h times; money `Bs 4.250` / `Bs 4.250,50` |
| AS5 | Low-end Android: Chrome/WebView ≥ 100, 1–2 GB RAM, 3G (≈ 400 kbps down / 150–300 kbps up, 300–600 ms RTT) | Budgets in §10.9; ≤ 128 KB upload chunks; client image compression |
| AS6 | WhatsApp needs data; SMS works in degraded networks | OTP and critical notices fall back to SMS automatically |
| AS7 | Banco A can sign requests with Ed25519 and present an X.509 client certificate | Lender CLI demonstrates this; RSA client certs accepted for mTLS |
| AS8 | Consent and authorization texts are drafts until counsel/Banco A approve | `legal_text_versions.approved_ref` null → usable in dev/staging only; pilot boot check fails |
| AS9 | ASFI complaint deadlines are configurable (default: acknowledge 1 business day, respond 5 business days, one extension of up to 5 business days with justification) | `complaints.*` settings + Bolivian holiday calendar file; marked "confirm with counsel" |
| AS10 | The 90-day biometric window and 10-year ledger/log retention are proposals (§3.4) | `src/platform/config/retention.ts` single source; legal hold overrides |
| AS11 | Browsers on `http://localhost` are secure contexts (camera, WebAuthn work) | `npm run dev` serves web apps over HTTP on localhost; `npm run dev:https` serves them with the dev CA for testing on a real phone on the LAN |
| AS12 | Ceiling parameters are synthetic placeholders until calibrated with Banco A's risk team | Parameter sets are versioned DB rows with an approval reference; pilot boot requires an approved set |

---

## 2. Repository layout and file-ownership map

### 2.1 Tree (repo root)

```
package.json  package-lock.json  tsconfig.json  vitest.config.ts  .gitignore  .npmrc  README.md      [foundation]
MVP_Website_Spec_El_Alto_Pilot.md                                                                  [existing, read-only]
docs/DESIGN.md  docs/workplan.json  docs/progress/**                                                 [design artifacts, read-only]
content/                         # data-like content, seeded into DBs at setup
  legal/<kind>/<version>.es.md   # front-matter: version, effective_from, change_summary, approved_ref
      consent-loan-evaluation/  consent-repayment-reporting/  consent-rebuild-referral/  auth-bancoa-pull/   [consent]
      terms/  privacy/  data-rights/                                                                            [selfservice]
  (audio slots are NOT here: they live in the owning module's static/audio/{es,ay}/<text-key>.<version>.opus, §10.12)
  reference/benchmarks.bo-b.2026-10.json  shock-periods.bo-b.json  holidays.bo.2026-2027.json       [foundation]
  reference/ceiling-params.bo-b-2026-10-01.json                                                    [outputs]
db/migrations/control/0001_roles.sql … 0010_*.sql                                                  [foundation]
db/migrations/bo-b/0001_roles.sql … 0030_*.sql                                                     [foundation]
src/
  main.ts                        # boot: config → vault → planes → migrations → registry → listeners → jobs  [foundation]
  platform/                      # cross-cutting runtime                                             [foundation]
    config/ clock/ kms/ crypto/ db/ ledger/ audit/ objects/ jobs/ events/ notify/ webhooks/
    http/ (app factory, listeners, middleware, api-gateway/) security/ (csp, csrf, rateLimit, botGuard, geoip, waf-lite)
    auth/borrower/ (sessions, devices, pin, otp, stepUp, staffMarker, shortLinks, pages/confirmar.tsx)
    auth/org/ (invites, webauthn, sessions, permissions, pages/)
    uploads/ reviews/ alerts/ gates/ settings/ legal/ reference/ lender-access/ ids/ validation/ logging/ i18n/ ui/ pwa/ devtools/
  contracts/                     # interfaces, events, vocab, routes, errors, adapters, fakes/      [foundation]
  modules/
    registry.ts                  # imports the 8 manifests                                         [foundation]
    onboarding/**   documents/**   profile/**   consent/**   outputs/**   lender/**   console/**   selfservice/**
static/                          # app.css, icons.svg, js/{poll,speak,webauthn,upload,swreg}.js, sw.js,
                                 # manifest.webmanifest, icons/{192,512}.png                          [foundation]
tools/
  setup.ts seed.ts gates.ts audit-verify.ts keys-rotate.ts backup.ts static-checks.ts
  secrets-scan.ts release-manifest.ts docs-inventory.ts alerts-drill.ts                           [foundation]
  lender-cli/**  mock-bancoa/**                                                                  [lender]
  statement-generator/**                                                                           [documents]
test/
  harness/**   foundation/**                                                                       [foundation]
  nonneg/**    e2e/**                                                                              [Phase C]
docs/                            # see §23; each file has exactly one owner
var/                             # gitignored runtime: vault/ data/ backups/ certs/ siem/ logs/ test-cache/
```

### 2.2 Ownership map (disjoint and complete)

| Owner | Paths (glob) |
|---|---|
| **foundation** | root config files; `src/main.ts`; `src/platform/**`; `src/contracts/**`; `src/modules/registry.ts`; **initial stub** of each `src/modules/<key>/index.ts` (ownership transfers to the module at Phase B start); `db/migrations/**`; `static/**`; `content/reference/{benchmarks,shock-periods,holidays}*`; `tools/{setup,seed,gates,audit-verify,keys-rotate,backup,static-checks,secrets-scan,release-manifest,docs-inventory,alerts-drill}.ts`; `test/harness/**`; `test/foundation/**`; `docs/CONVENTIONS.md`, `docs/architecture.md`, `docs/security/{key-management,threat-model,asvs-mapping}.md`, `docs/privacy/data-inventory.md` (generated) |
| **onboarding** | `src/modules/onboarding/**` |
| **documents** | `src/modules/documents/**`; `tools/statement-generator/**` |
| **profile** | `src/modules/profile/**` |
| **consent** | `src/modules/consent/**` (incl. `static/audio/{es,ay}/`); `content/legal/{consent-*,auth-bancoa-pull}/**`; `docs/consent/consent-ledger.md` |
| **outputs** | `src/modules/outputs/**`; `content/reference/ceiling-params.*`; `docs/ceiling/ceiling-v0.md` |
| **lender** | `src/modules/lender/**`; `tools/lender-cli/**`; `tools/mock-bancoa/**`; `docs/lender/**` (OpenAPI `lender-api-v0.yaml`, integration guide) |
| **console** | `src/modules/console/**`; `docs/security/{incident-response-plan,access-control-policy,pentest-scope}.md`; `docs/ops/{bcdr-blockade-runbook,orderly-exit-plan}.md`; `docs/compliance/**`; `docs/vendors/**`; `docs/governance/**`; `docs/launch-gates.md` |
| **selfservice** | `src/modules/selfservice/**`; `content/legal/{terms,privacy,data-rights}/**`; `docs/privacy/dpia-draft.md`; `docs/field/**` |
| **Phase C** | `test/nonneg/**`, `test/e2e/**`, `docs/test-report.md` |
| **Phase D** | `docs/security/review-phase-d.md` + fixes through the owning module's paths (re-opened per finding) |

Inside a module directory the layout is fixed (so reviewers know where to look):
```
src/modules/<key>/
  index.ts            # export const manifest: ModuleManifest
  services/           # implementations of the module's contracts
  routes/             # Hono route registrars per app kind (web.tsx, partner.tsx, console.tsx, api.ts)
  views/              # JSX pages/partials (use src/platform/ui components)
  copy.es.ts          # all Spanish UI strings of the module
  templates.ts        # notification templates (registered via manifest)
  jobs.ts  events.ts  review.tsx  providers.ts  seed.ts
  static/             # served at /static/m/<key>/<file> (hashed by foundation's static handler)
  migrations/<plane>/ # OPTIONAL escape hatch (see 2.3)
  cli/                # CLI entry points pre-created as stubs by the foundation (§22.3)
  <feature>/          # free-form feature folders, e.g. kyc/, scan/, worker/, parsers/, bancoa/, certificates/, ceiling/
  test/               # module tests (vitest)
```

### 2.3 How modules plug in without editing shared files

1. **Pre-created stubs and the registry.** Foundation writes `src/modules/registry.ts`, which imports `manifest` from all 8 `src/modules/<key>/index.ts`. It also writes each stub manifest (`{ key, title, specRefs, routes: {} }`). Module agents replace their own stub. The registry never changes in Phase B.
2. **`ModuleManifest`** (in `src/contracts/module.ts`, §20.1) carries everything a module contributes: route registrars per app kind, jobs, domain-event handlers, review-queue handlers, scoped-data providers, home cards, notification templates, alert rules, gate checks, seed hook and service implementations. Foundation mounts and validates them at boot. Duplicate route paths, duplicate template ids or duplicate job names are boot errors.
3. **Route constants.** Every user-facing path for every module is pre-declared in `src/contracts/routes.ts` (§9.1, §10.1, §15.2). Modules link to each other only through these constants, never through each other's code. The foundation nav (`src/platform/ui/nav.ts`) is pre-wired to them. A boot check warns about constants that no module serves. Phase C turns that warning into a failure.
4. **Schema in the foundation.** The complete DDL for both planes (§4) lives in `db/migrations/**`. **Escape hatch:** a module MAY add `src/modules/<key>/migrations/<plane>/NNNN_*.sql`. These run after all foundation migrations, ordered by `<key>` then `NNNN`, and are recorded as version `<key>:NNNN`. The runner lints them: only `CREATE TABLE <key>_*`, `CREATE INDEX … ON <key>_*`, `CREATE POLICY … ON <key>_*`, `GRANT … ON <key>_*` and `COMMENT ON` are allowed. They must enable + force RLS, and every column needs an inventory comment.
5. **Strings.** Shared vocabulary (tier labels, buttons, errors, scam warning, dates) is in `src/platform/i18n/es.ts`. Module copy is in `copy.es.ts`. No module edits another's copy.
6. **Static assets.** Each module has its own `static/` directory, served at `/static/m/<key>/…` with content-hash cache busting. Shared JS (`poll.js`, `speak.js`, `webauthn.js`, `upload.js`, `swreg.js`) is foundation-owned.
7. **Templates, jobs, alert rules, review queues.** These are registered by the manifest. The foundation dispatchers discover them at boot.
8. **Contracts + fakes.** `src/contracts/services.ts` declares every cross-module service interface. `src/contracts/fakes/*.ts` gives an in-memory fake for each. Module tests run with `createTestPlatform({ modules: ['<key>'], fakes: 'others' })`.
9. **npm dependencies are frozen after Phase A** (exact versions, §22.1). A module that truly needs a new dependency escalates to the orchestrator. It never edits `package.json` itself.
10. **Seeds.** `tools/seed.ts` (foundation) calls each manifest's `seed(ctx)` in registry order. Personas are declared once, in `src/contracts/personas.ts`, with ids, phones, PINs (dev only) and states, so all modules seed consistent data.

### 2.4 Conventions (excerpt of `docs/CONVENTIONS.md`)

- ESM + TypeScript 7 (`"allowImportingTsExtensions": true`, `"noEmit": true`, strict, `noUncheckedIndexedAccess`). Imports end in `.ts`/`.tsx`. Relative imports only (no path aliases).
- **DB access only via `plane.db.withRole(role, claims, async (tx) => …)`.** Nesting `withRole` on the same plane throws `NestedTransactionError` (AsyncLocalStorage guard) instead of deadlocking PGlite. Pass `tx` down. KMS, vendor and PDF work happens **outside** transactions. A **transaction watchdog** in `withRole` aborts any transaction open longer than 2 s in `dev`/test (logs it in `staging`/`pilot`), naming the call site, because one slow transaction stalls every request.
- **Static checks** (`tools/static-checks.ts`, run inside `npm test`) fail the build on any of these:
  - `new PGlite(` outside `src/platform/db/pglite.ts`;
  - `Math.random` anywhere in `src/` or `tools/`;
  - `db.unsafeAdmin(` outside the paths allowed in §4.2;
  - an import of `src/modules/<a>/…` from `src/modules/<b>/…`, or of `src/contracts/fakes/` from non-test code;
  - inline `<script>` or `style=` in JSX;
  - `planes.get(` with a string literal.
- **`.npmrc`** contains `save-exact=true`, `ignore-scripts=true`, `audit-level=high` and `fund=false`. `package-lock.json` is committed, and `npm ci` is the only install command after Phase A (§22.1).
- Money is `{ centavos: number }` (integer). Ratios are numbers. Never use floats for currency in canonical (hashed) payloads.
- Errors are domain `AppError(code, httpStatus, userMessageKey)`. User pages never show `error.message`. The API uses `application/problem+json` (§8.10).
- Logging: `log.info(event, { ids only })`. The logger redacts any key matching `/phone|ci|name|pin|otp|code|token|secret|amount|income|text/i`. Personal data is never logged. The audit log is not the app log.
- **Parallel agents:** never run on default ports or the default `var/`. Use `VAR_DIR=var/agents/<key>` and `PORT_OFFSET=<10×n>` for any manual run. PGlite directories cannot be opened twice. Tests always use in-memory DBs and port 0.
- Every page uses foundation `Layout*` components. No inline `<script>` and no `style=` attributes (CSP). JS files are at most 15 KB each, gzipped, and loaded via `<Script src>` (adds nonce).
- Every form uses `<Csrf/>`. GET handlers have no side effects.

---

## 3. Runtime topology

### 3.1 Processes and ports (dev defaults; `PORT_OFFSET` shifts all)

| Process | Listener | Bind | Protocol | Serves | Session cookie |
|---|---|---|---|---|---|
| `platform` (`npm run dev` → `tsx watch src/main.ts`) | `web` :3000 | 0.0.0.0 | HTTP on localhost (HTTPS + HSTS with `--https` / in staging and pilot) | public site `/…`, borrower app `/s/…`, short links `/r/…`, `/verificar…`, uploads, PWA | `__Host-pa_sid` (Lax), `__Host-pa_dev` (device), `__Host-pa_flow` (pre-auth) |
| | `partner` :3100 | 0.0.0.0 | same | lender portal `/p/…`, gremio promoter `/g/…`, org login `/entrar`, invites | `__Host-pp_sid` (Strict) |
| | `console` :3200 | **127.0.0.1 only** (network isolation; prod: VPN + MDM) | same | staff console `/c/…` | `__Host-cs_sid` (Strict) |
| | `api` :8443 | 0.0.0.0 | **HTTPS + mTLS always** (TLS ≥ 1.2, 1.3 preferred) | `/oauth/token`, `/v0/…`, `/.well-known/jwks.json` | none (tokens) |
| | `devtools` :3900 | 127.0.0.1, **only when `LAUNCH_MODE=dev`** (boot refuses otherwise) | HTTP | outbox viewer, clock control, personas, KYC cheat sheet, webhook log, run-job buttons | none |
| `mock-bancoa` (`npm run mock:bancoa`) | :3300 | 127.0.0.1 | HTTPS + mTLS (requires our webhook client cert) | `POST /webhooks/perfilalto` (verifies RFC 9421 + JWKS); logs to `var/mock-bancoa/events.jsonl` | n/a |
| `lender-cli` (`npm run lender -- <cmd>`) | client | — | HTTPS + mTLS + RFC 9421 | demonstrates every §2.8 call + negative tests | n/a |

PGlite permits one process per data directory. So all listeners, the job scheduler and the document worker pool share one process. Workers (`worker_threads`) **never** touch the DB: they receive bytes and return results.

### 3.2 Request paths

```
 Borrower phone ──HTTP(S)──► web:3000 ─┐                                   ┌─► control PGlite (var/data/control/pg)
 Officer tablet ──HTTP(S)──► partner:3100 ─┤  Hono app per listener           │      roles ctl_*; org users, api clients,
 Staff (VPN) ────HTTP──────► console:3200 ─┤  middleware chain (§19)          │      gates, alerts, control audit chain
 Banco A systems ─mTLS───► api:8443 ──────┤  → module routes                 │
                                         └─► services ──withRole──────────────┼─► BO-B PGlite (var/data/bo-b/pg)
                                              │   (claims per tx)              │      roles app_*; ALL borrower data,
                                              │                                │      consent ledger, BO-B audit chain
                                              ├─► LocalKms(control) / LocalKms(BO-B)  (var/vault/<plane>/)
                                              ├─► ObjectStore(BO-B)  var/data/bo-b/objects/<bucket>/
                                              ├─► worker_threads (scan, forensics, parse) — bytes in, JSON out
                                              └─► outboxes ─► MessagingProvider mock │ Webhook dispatcher ─mTLS─► mock-bancoa:3300
```

### 3.3 Data planes — realizing "separate databases and keys per country and per profile" (NN-3)

`config.planes` (validated at boot):
```ts
planes: [
  { id: 'BO-B', country: 'BO', profile: 'B', enabled: true,  region: 'dev-local',
    dbDir: '$VAR/data/bo-b/pg', objectsDir: '$VAR/data/bo-b/objects', vaultDir: '$VAR/vault/bo-b' },
  { id: 'BO-A', country: 'BO', profile: 'A', enabled: false }, // later (property titles) — never instantiated
  { id: 'PY-B', country: 'PY', profile: 'B', enabled: false }, // later — never instantiated
],
control: { dbDir: '$VAR/data/control/pg', vaultDir: '$VAR/vault/control', objectsDir: '$VAR/data/control/objects' }
```
- **Separation mechanics:** one PGlite instance per plane. No cross-DB foreign keys: BO-B stores control-plane ids (`*_user_id`, `lender_id`) as plain uuids, with reference copies in `grantees` / `grantee_branches`. Each plane has its own `LocalKms` (root KEK `kek.v<N>`, HMAC keys for `ci`, `phone`, `device`, `counterparty`, `codes`, `ip`, pepper for PIN, Ed25519 `ledger`/`webhook`). Each has its own object root and its own audit chain + consent ledger + checkpoints. Ciphertext AAD includes the plane id. Key ids are prefixed with the plane (`bo-b/kek/1`).
- **Routing:** the plane is derived from deployment config, never from user input. The `web` listener is bound to exactly one plane (`WEB_PLANE=BO-B`). API clients and grantees carry `plane`. Consent tokens are looked up in the plane recorded on the API client. Staff console screens pick a plane from config (MVP: only `BO-B`).
- **Boot validation:** two enabled planes may not share `dbDir`, `objectsDir`, `vaultDir` or KEK fingerprint. A disabled plane has no directories and no keys. `PlaneRegistry.get('BO-A')` throws `PlaneDisabledError`.
- **Test (`test/nonneg/nn03-separate-databases-and-keys.test.ts`, plus `test/foundation/planes.test.ts`):** starts a test-only `BO-A` and asserts the following. Borrower rows written in `BO-B` are absent in `BO-A`. A `BO-B` ciphertext fails to decrypt under `BO-A`'s KMS (and under `BO-B` if the AAD plane is changed). Blind indexes of the same CI differ across planes. Audit chains are independent. Config with a shared vault directory fails validation. A static scan shows no module code calls `planes.get(` with a literal other than via `ctx.plane`. Also asserted:
  - the KEK, PIN pepper, HMAC and Ed25519 key fingerprints are all distinct between planes;
  - introspecting the `control` schema finds no borrower personal column (no `*_enc` column; borrower ids appear only as opaque uuids in `alerts.subject`, `emergency_access_grants.borrower_ids` and `legal_requests.borrower_ids`);
  - BO-B has no org-credential tables (`webauthn_credentials`, `org_sessions`);
  - no plane data directory or vault lies inside `src/`.

### 3.4 Storage buckets (per plane; all objects AES-256-GCM encrypted with a per-object DEK)

| Bucket | Mode | Retention / lifecycle | Contents | DEK wrapped by |
|---|---|---|---|---|
| `documents` | **write-once** (object lock, compliance) | retain-until = upload + 10 y (config); crypto-shredded on account deletion | original uploaded statements/attachments, exact bytes | borrower DEK |
| `display` | mutable, regenerable | deleted with document / account | sanitized PDF copies, metadata-stripped images | borrower DEK |
| `kyc-raw` | lifecycle-delete | `deleteAfter` = check created + 90 d (legal hold extends) | CI front/back, selfie, liveness frames | per-image DEK wrapped by borrower DEK (destroyed at purge) |
| `certificates` | **write-once** | retain-until = issue + 10 y; shredded on deletion | signed certificate PDFs | borrower DEK |
| `audit-archive` | **write-once** | 10 y | daily JSONL segments of audit chain + consent ledger, checkpoints | plane system DEK `archive` |
| `exports` | **write-once** | 10 y | ASFI written-authorization archives, legal-request exports | system DEK `exports` |
| `repayment-files` | **write-once** | 10 y | signed repayment CSVs + detached JWS, byte-exact as received (§9.9), key `<lender>/<sha256>` | per-object DEK wrapped by system DEK `archive` |
| `uploads-staging` | lifecycle-delete | 24 h | encrypted chunks of in-progress resumable uploads | per-upload DEK |
| `evidence` (control) | **write-once** | 10 y | launch-gate evidence, restore-test reports. **No personal data**: an upload is rejected if the content scan finds CI-, phone- or name-list-like patterns | control system DEK |
| `backups` (outside planes: `var/backups/<plane>/`) | append-only files | 35 d rolling | `dumpDataDir` snapshots, encrypted | backup KEK (separate vault key) |

**Where each per-object DEK is kept** (wrapped, so not secret): in the owning row when it has a column (`documents.dek_wrapped` for originals, `identity_images.image_dek_wrapped`, `upload_sessions.upload_dek_wrapped`); otherwise in the object's sidecar `meta.dekWrapped` (`display`, `certificates`, `repayment-files`, `audit-archive`, `exports`, `evidence`). Either way the DEK is wrapped by the owner key, so shredding the borrower DEK makes the object unreadable.

### 3.5 Background jobs (in-process scheduler; every run keyed in `job_runs(job, run_key)` UNIQUE)

| Job | Owner | Schedule | Idempotency / safety |
|---|---|---|---|
| `events.dispatch` | foundation | every 1 s + after-commit kick | per-consumer cursor `event_consumers.last_seq`; handlers are idempotent by `event_id` |
| `notify.dispatch` | foundation | every 2 s + kick | row `status`; `dedupe_key` UNIQUE; max 6 attempts, backoff 10 s→1 h; WhatsApp→SMS fallback |
| `webhooks.dispatch` | foundation | every 5 s + kick | `webhook_outbox` row + attempt counter; backoff 1 m, 5 m, 15 m, 1 h, 6 h, 24 h, 24 h, 24 h; then alert A14 |
| `ledger.checkpoint` | foundation | daily 00:05 La Paz (+ catch-up at boot) | `ledger_checkpoints(ledger, period_date)` UNIQUE |
| `audit.archive` | foundation | daily 00:15 | WORM key `audit-archive/<plane>/<ledger>/<date>.jsonl` (put fails if it exists → no-op); runs only for dates that already have a checkpoint, and the segment's SHA-256 must equal that checkpoint's `segment_sha256` (else A13) |
| `cleanup.ephemeral` | foundation | hourly | deletes expired OTPs (> 24 h), auth flows, challenges, nonces (> 15 min), staging uploads (> 24 h), sessions ended > 30 d |
| `backup.snapshot` | foundation | every 15 min (RPO 15 min) | run_key = 15-min slot |
| `backup.restore_test` | foundation | monthly day 1, 04:00 + manual | run_key = month; writes gate G07 evidence |
| `keys.rotation_check` | foundation | daily | raises A22 when KEK age > 365 d |
| `consent.expire` | consent | every 1 min | appends `expired` only for `status='active' AND expires_at<=now` (the trigger refuses a second end event) |
| `consent.integrity_audit` | consent | hourly | verifies "no data_access after end" (alert A12) and chain head vs checkpoint |
| `consent.profile_updated_debounce` | consent | every 5 min | one `profile.updated` per consent per 15-min window (`dedupe_key`) |
| `consent.requests_expire` | consent | every 1 min | pending requests past 15 min → `expired` |
| `consent.archive_export` | consent | kicked by the approved `consent.archive_export` change (`onApplied`) | per change-request id; writes the WORM folder once (§7.14) |
| `documents.process` | documents | every 3 s (queue) | per `(document_id, step)`; worker results stored before status flip; re-run safe |
| `onboarding.kyc_purge_raw` | onboarding | daily 03:00 | per image `deleted_at IS NULL AND delete_after<=now AND NOT legal_hold`; destroys image DEK then object |
| `onboarding.kyc_vendor_retry` | onboarding | every 1 min | per check attempt with `next_retry_at`; max 3 |
| `profile.summary_recompute` | profile | on `income.changed` event + nightly 01:30 | per `(borrower, inputs_hash)`; no-op if unchanged |
| `profile.bancoa_refresh` | profile | daily 02:00 | per `(authorization consent, month)`; only while the inbound consent is active |
| `profile.round_trip_scan` | profile | nightly 01:00 + on new transactions | per `(borrower, scan_date)` |
| `outputs.certificate_expire` | outputs | hourly | status flip of expired certificates (verification also checks dates directly) |
| `outputs.ceiling_recompute` | outputs | on `profile.changed` (debounced 2 min) | per `(borrower, inputs_hash)` |
| `lender.reporting_coverage` | lender | days 5 and 10 of each month, 09:00 | per `(lender, period, day)`; banner + email if coverage < 95 % |
| `console.alert_rules` | console | every 1 min | cursor per rule over audit seqs (`alert_rule_state`); alerts deduped by `dedupe_key` |
| `console.emergency_expire` | console | every 1 min | flips grants past `expires_at`; removes BO-B mirror rows |
| `console.complaint_deadlines` | console | hourly | raises A26 at 80 % of the SLA and at breach; per `(complaint, threshold)` |
| `console.access_review_due` | console | daily | per quarter; alert A24 if not completed 15 days after quarter start |
| `console.metrics_rollup` | console | nightly 02:30 + kick | per `(metric, period)`; writes aggregate `ops_metric_entries` rows only (§15.11) |
| `selfservice.deletion_execute` | selfservice | every 15 min | per request `scheduled_for<=now AND status='scheduled'`; a multi-step state machine, each step idempotent |
| `selfservice.rebuild_checkins` | selfservice | daily 09:00 | per `(plan, month)` |

### 3.6 Boot sequence and launch modes

`src/main.ts`:
1. Load and validate config. `LAUNCH_MODE` ∈ `dev | staging | pilot`.
2. Open the vault (permission check) → build KMS per plane.
3. Open PGlite per plane → run migrations (checksum-verified; a modified applied migration ⇒ abort).
4. Load reference content (legal texts, benchmarks, shock periods, holidays) idempotently.
5. Build services (registry manifests + fakes fallback **only** in test).
6. Validate manifests (routes, templates, jobs, providers).
7. **Gate check:** in `pilot`, call `gates.evaluate()`; any blocking gate not `approved` ⇒ print the NO-GO table and `process.exit(78)`. In `pilot`, additionally refuse: the mock providers, `devtools`, the dev P12 signer, unapproved legal texts, unapproved ceiling params, `is_synthetic` rows.
8. Start listeners → start the scheduler → catch-up runs.

### 3.7 Connectivity tolerance at runtime (field lens)

- All borrower flows are **server-side state machines** (`borrowers.onboarding_step`, `consent_drafts`, `upload_sessions`, obligation drafts). Any page can be reloaded, the phone can lose signal, and the user resumes exactly where they were after PIN login.
- Uploads are chunked (128 KB) and resumable (§10.8). OTPs fall back to SMS after 30 s or on provider rejection. In *contingency mode* (`ops.mode=contingency`, enabled by platform admin + security officer during blockades), OTP validity rises from 5 to 10 min, the resend interval from 60 to 120 s, and a banner explains delays. Legal deadlines (complaints) are **not** changed.
- No step requires a network round-trip to a third party while the user waits, except the KYC vendor call (async, polled, with a "te avisaremos" exit) and the Banco A pull (async job, notification when done).
- **Adapter timeouts and circuit breakers** (`src/platform/http/outbound.ts`, wrapping every adapter in §1.2):
  - Timeouts: KYC 20 s, Banco A core 10 s, messaging 5 s, signer 10 s, webhook delivery 10 s.
  - A breaker per adapter opens after 5 consecutive failures and stays open for 60 s, then lets one half-open probe through.
  - While a breaker is open, the step is queued (job retry) and the borrower sees: "El servicio está lento. Guardamos tu avance y te avisaremos."
  - Breaker state changes are audit events (category `system`) and count toward the A15 alert (§16).

---

## 4. Data model

### 4.1 Conventions

- Primary keys are `uuid`, generated in the app as **UUIDv7** (time-ordered; `src/platform/ids/uuidv7.ts`). Human-facing ids are separate columns: tracking no. `RC-2026-000123`, application ref `PA-2026-000123`, certificate `CRT-` + 10 Crockford base32 characters, share code `XXXX-XXXX`, applicant id `apl_` + 26 characters.
- Enums are `text` + `CHECK` (easy to evolve). Times are `timestamptz`. Money is integer **centavos** inside encrypted JSON.
- Markers below: `ENC(b)` = AES-256-GCM under the **borrower DEK**. `ENC(s:<purpose>)` = under the plane **system DEK** for that purpose. `BIDX(<key>)` = HMAC-SHA256 blind index. `HMAC` = keyed hash, not reversible. Ciphertext format and AAD: §5.3.
- **Data-inventory tags are mandatory.** Every column carries `COMMENT ON COLUMN … IS 'purpose=<why>;retention=<rule>;class=<pii|financial|biometric|auth|ops|ref>;enc=<b|s|none>;lender_scope=<scope|none>'`. `npm run docs:inventory` generates `docs/privacy/data-inventory.md` from them. A foundation test fails if any column lacks tags or if any column/comment contains a forbidden-attribute word (`FORBIDDEN_ATTRIBUTE_WORD`, §20.6). Matching is word by word: names and comments are split on non-letters and camelCase after removing accents, so `template_id`, `latest`, `trace` and `grace` are not false hits while `política` or `ubicación` are caught (NN-7).
- No foreign keys across planes. Control-plane ids appear in BO-B as plain `uuid` columns ending in `_user_id` / `lender_id`. BO-B keeps reference copies (`grantees`, `grantee_branches`) that are synced by `tools/seed.ts` and by the `lenders.manage` console action.

### 4.2 Database roles and per-transaction claims

All app connections log in as the bootstrap superuser (PGlite) or a login role `app_login` (production). Each transaction then runs `SET LOCAL ROLE <role>`, followed by **one** `SELECT set_config('app.<claim>', $n, true), …`. The superuser bypasses RLS, so `withRole` is the only API for running queries. Migrations and the test harness use `db.unsafeAdmin()`, and a static check allows that call only in `src/platform/db/**`, `tools/**` and `test/harness/**`.

| Plane | Role | Used by | Claims set |
|---|---|---|---|
| BO-B | `app_auth` | borrower pre-auth flows (signup, login, OTP, PIN, device, recovery) — `src/platform/auth/borrower/**`, `src/modules/onboarding/**` | `request_id`, `now`, `flow_id?` |
| BO-B | `app_borrower` | every logged-in borrower request | `borrower_id`, `session_id`, `device_id`, `actor_type='borrower'`, `request_id`, `now`, `step_up_id?` |
| BO-B | `app_lender` | portal + API reads/writes | `lender_id`, `actor_type ∈ {lender_user, api_client}`, `actor_id`, `consent_id?`, `request_id`, `now`, `access_event_id` (set by `recordDataAccess`) |
| BO-B | `app_staff` | console | `staff_id`, `staff_roles` (csv), `review_item_id?`, `support_case_id?`, `emergency_grant_id?`, `request_id`, `now`, `access_event_id` |
| BO-B | `app_public` | `/verificar`, public complaint form + tracking, promoter ticket status | `request_id`, `now`, `promoter_user_id?` |
| BO-B | `app_system` | jobs, pipelines, event handlers | `job`, `request_id`, `now` |
| control | `ctl_public` | org login / invite pre-auth | `request_id`, `now` |
| control | `ctl_org` | logged-in lender users, promoters and staff | `org_user_id`, `org_id`, `org_kind`, `roles`, `request_id`, `now` |
| control | `ctl_gateway` | API client identification, nonces, rate limits | `api_client_id?`, `request_id`, `now` |
| control | `ctl_system` | jobs, gates, alerts | `job`, `request_id`, `now` |

SQL helpers (both planes, `0002_helpers.sql`). These are `STABLE` functions with `search_path` pinned to `public`:
```sql
app_claim(name text) RETURNS text          -- nullif(current_setting('app.'||name, true), '')
app_uuid(name text)  RETURNS uuid           -- app_claim(name)::uuid
app_now()            RETURNS timestamptz    -- coalesce(app_claim('now')::timestamptz, now())   (pilot: claim forbidden)
app_borrower_id()    RETURNS uuid           -- app_uuid('borrower_id')
app_lender_id()      RETURNS uuid
app_staff_id()       RETURNS uuid
-- SECURITY DEFINER (owner), EXECUTE granted only where listed in 4.6:
access_logged(p_borrower uuid) RETURNS boolean -- EXISTS(SELECT 1 FROM audit_events WHERE event_id = app_uuid('access_event_id')
                                            --   AND txid = txid_current() AND subject_borrower_id = p_borrower): the event must name THIS borrower
                                            -- (DEFINER because app_lender/app_staff have no SELECT on audit_events; EXECUTE: app_lender, app_staff)
lender_consent_covers(p_borrower uuid, p_type text, p_tier text) RETURNS boolean
lender_consent_active(p_borrower uuid) RETURNS boolean
staff_can_access(p_borrower uuid) RETURNS boolean
reporting_authorized(p_loan uuid) RETURNS boolean   -- §8.14 conditions 1–2 for the caller's lender
-- IMMUTABLE, no table access:
review_queues_for(p_roles text) RETURNS text[]     -- verification_reviewer → all six queues (§15.5); otherwise '{}'
```
`lender_consent_covers` returns true iff a `consent_state` row satisfies all of the following:
- `consent_id = app_uuid('consent_id')` AND `borrower_id = p_borrower` AND `lender_id = app_lender_id()`
- AND `direction='outbound'` AND `status='active'` AND `expires_at > app_now()`
- AND `(p_type||':'||p_tier) = ANY(scope_tokens)`

The tier argument is the row's own `tier` column, so a consent covering `income:verified` does **not** expose `self_reported` income rows. `staff_can_access` returns true iff **one** of:
- (a) claim `review_item_id` names a `review_items` row with `assigned_to = app_staff_id()`, `borrower_id = p_borrower` and `status IN ('assigned','awaiting_second')`;
- (b) claim `support_case_id` names an open, unexpired `support_cases` row of this staff member for `p_borrower`;
- (c) claim `emergency_grant_id` names an `emergency_access_mirror` row for this staff member, with `p_borrower = ANY(borrower_ids)` and `app_now()` between `activated_at` and `expires_at`.

### 4.3 Control-plane DB (`control`)

```sql
-- organizations & people ------------------------------------------------------------------------
orgs (id uuid PK, kind text CHECK (kind IN ('platform','lender','gremio')), code text UNIQUE, display_name text NOT NULL,
      legal_name text, plane text NULL, status text CHECK (status IN ('active','suspended','offboarded')),
      settings jsonb NOT NULL DEFAULT '{}',  -- lender: {exports_enabled:false, officer_scope:'branch', reporting_enabled:true}
      created_at, updated_at)
lender_branches (id uuid PK, org_id uuid FK orgs, code text, name text, city text, status text, created_at, UNIQUE(org_id, code))
org_users (id uuid PK, org_id uuid FK orgs, email text NOT NULL, email_lower text UNIQUE, full_name text NOT NULL,
      roles text[] NOT NULL,                -- CHECK roles <@ catalog (§6.6, §15.1); SoD trigger sod_check()
      branch_id uuid FK lender_branches NULL, status text CHECK (status IN ('invited','active','suspended','offboarded')),
      security_owner boolean NOT NULL DEFAULT false, mfa_enrolled_at timestamptz, background_check_ref text,
      officer_code text UNIQUE NULL,        -- 6-char attribution code shown as QR on the officer's tablet (no PII)
      last_login_at, created_by uuid, created_at, offboard_requested_at timestamptz /*HR/lender-admin request time*/,
      offboarded_at, offboarded_by uuid, offboard_reason text)
webauthn_credentials (id uuid PK, org_user_id uuid FK, credential_id bytea UNIQUE, public_key bytea, sign_count bigint,
      transports text[], aaguid text, device_type text, backed_up boolean, label text, created_at, last_used_at, revoked_at)
webauthn_challenges (id uuid PK, purpose text CHECK (purpose IN ('register','authenticate')), org_user_id uuid NULL,
      invite_id uuid NULL, app text CHECK (app IN ('partner','console')), challenge bytea, expires_at, used_at, created_at)
org_invites (id uuid PK, org_id uuid FK, email text, roles text[], branch_id uuid, token_hash bytea UNIQUE,
      expires_at timestamptz,               -- +72 h
      created_by uuid, created_at, accepted_at, accepted_user_id uuid, revoked_at)
org_sessions (id uuid PK, org_user_id uuid FK, app text CHECK (app IN ('partner','console')), token_hash bytea UNIQUE,
      created_at, last_seen_at, idle_expires_at, absolute_expires_at, ip_hmac bytea, ua_family text, geo_country text,
      fresh_assertion_at timestamptz NOT NULL /*last UV passkey assertion; requireFreshAssertion() checks it*/,
      emergency_grant_id uuid NULL, revoked_at, revoke_reason text)
org_notifications (id uuid PK, to_email text, template_id text, params jsonb, rendered_text text, status text, created_at, sent_at)

-- lender API clients ----------------------------------------------------------------------------
api_clients (id uuid PK, org_id uuid FK orgs, client_id text UNIQUE, plane text NOT NULL, status text,
      allowed_cidrs text[] NOT NULL,        -- e.g. {'127.0.0.1/32','::1/128'}
      webhook_url text, webhook_enabled boolean DEFAULT false,
      rate_limit_read_rpm int DEFAULT 120, rate_limit_write_rpm int DEFAULT 60, token_ttl_s int DEFAULT 300 CHECK (token_ttl_s BETWEEN 60 AND 600),
      created_at, updated_at)
api_client_certs (id uuid PK, api_client_id uuid FK, x5t_s256 text UNIQUE, subject_dn text, issuer_dn text, serial_hex text,
      not_before, not_after, status text CHECK (status IN ('pending','active','revoked')), requested_by uuid, approved_by uuid,
      created_at, revoked_at, CHECK (approved_by IS NULL OR approved_by <> requested_by))
api_client_keys (id uuid PK, api_client_id uuid FK, kid text UNIQUE, alg text CHECK (alg = 'ed25519'), public_key_pem text,
      usage text CHECK (usage IN ('request_signing','report_signing')), status text, created_at, revoked_at)
api_nonces (api_client_id uuid, nonce text, seen_at timestamptz, PRIMARY KEY (api_client_id, nonce))   -- purge > 15 min
rate_limit_buckets (bucket_key text PK, tokens double precision, capacity int, refill_per_sec double precision, updated_at)

-- governance ------------------------------------------------------------------------------------
settings_change_requests (id uuid PK, kind text CHECK (kind IN ('lender.exports_enabled','lender.officer_scope','api_client.cert_register',
      'api_client.cidrs','api_client.webhook','api_client.key_register','org_user.role_grant','ceiling.params_activate','ops.mode',
      'shock_period.add','alert.threshold','benchmark.activate','consent.archive_export')),
      target_ref text, payload jsonb, requested_by uuid, requested_at, approved_by uuid, approved_at, rejected_by uuid,
      status text CHECK (status IN ('pending','approved','rejected','applied','expired')), applied_at,
      CHECK (approved_by IS NULL OR approved_by <> requested_by))
runtime_settings (key text PK, value jsonb, version int, updated_at, change_request_id uuid)
launch_gates (id text PK,                   -- 'G01'..'G11', 'NN01'..'NN12'
      title_es text, title_en text, spec_ref text, kind text CHECK (kind IN ('organizational','technical','hybrid')),
      blocking boolean DEFAULT true, status text CHECK (status IN ('open','in_progress','evidence_submitted','approved')),
      auto_check text NULL, last_auto_result jsonb, last_auto_at timestamptz, owner_user_id uuid,
      approved_by uuid, approved_at, updated_at)
launch_gate_evidence (id uuid PK, gate_id text FK launch_gates, kind text CHECK (kind IN ('document','report','test_run',
      'signed_letter','screenshot','link')), title text, object_key text NULL, sha256 bytea, added_by uuid, added_at, note text)  -- append-only
access_reviews (id uuid PK, quarter text UNIQUE, status text CHECK (status IN ('open','completed')), started_by uuid, started_at,
      completed_by uuid, cosigned_by uuid, completed_at, CHECK (cosigned_by IS NULL OR cosigned_by <> completed_by))
access_review_items (id uuid PK, review_id uuid FK, subject_kind text CHECK (subject_kind IN ('org_user','api_client')),
      subject_id uuid, roles_snapshot text[], last_login_at, mfa_ok boolean, usage_stats jsonb,
      decision text CHECK (decision IN ('keep','revoke','modify')), decided_by uuid, decided_at, note text,
      CHECK (decided_by IS NULL OR decided_by <> subject_id))                 -- nobody reviews their own access
emergency_access_grants (id uuid PK, requester_id uuid, approver_id uuid, plane text, borrower_ids uuid[] NOT NULL,
      reason_code text CHECK (reason_code IN ('incident','investigation','legal_order')), reason_text text, ticket_ref text,
      CHECK (cardinality(borrower_ids) BETWEEN 1 AND 25),
      status text CHECK (status IN ('requested','approved','denied','active','expired','revoked')),
      requested_at, decided_at, activated_at, expires_at, revoked_at,
      post_review_by uuid, post_review_at timestamptz, post_review_note text,   -- security officer reviews every grant after use (§15.4)
      CHECK (approver_id IS NULL OR approver_id <> requester_id),
      CHECK (post_review_by IS NULL OR post_review_by NOT IN (requester_id, approver_id)),
      CHECK (char_length(reason_text) BETWEEN 20 AND 500),
      CHECK (expires_at IS NULL OR expires_at <= activated_at + interval '2 hours'))
legal_requests (id uuid PK, received_at, authority text, order_ref text, legal_basis text, scope_desc text, borrower_ids uuid[],
      counsel_review_ref text, decision text CHECK (decision IN ('pending','comply','partial','reject')), decided_by uuid,
      decided_at, executed_at, export_object_key text, borrower_notification text CHECK (borrower_notification IN
      ('pending','sent','deferred_by_order','not_applicable')), notes text)
incidents (id uuid PK, code text UNIQUE, title text, severity text CHECK (severity IN ('SEV1','SEV2','SEV3','SEV4')),
      status text CHECK (status IN ('detected','contained','eradicated','recovered','closed')), is_drill boolean DEFAULT false,
      detected_at, declared_by uuid, personal_data_affected boolean, affected_selector jsonb, affected_count int,
      regulator_due_at, users_due_at,       -- detected_at + 72 h
      regulator_notified_at, users_notified_at, summary text, closed_at)
incident_events (id uuid PK, incident_id uuid FK, at, actor uuid, kind text, note text)   -- append-only
security_findings (id uuid PK, source text CHECK (source IN ('pentest','dast','sast','dependency','secrets','bug_bounty','internal')),
      severity text CHECK (severity IN ('critical','high','medium','low')), title text, status text CHECK (status IN
      ('open','fixed','risk_accepted','false_positive')), found_at, due_at, fixed_at, retest_passed_at, ref text)
vendors (id uuid PK, name text, kind text CHECK (kind IN ('kyc','cloud','whatsapp','sms','signature','other')), certifications text[],
      data_location text, subprocessors text, data_shared text, dpa_signed_at, breach_clause boolean, last_review_at, next_review_due, evidence_ids uuid[])
ops_metric_entries (id uuid PK, metric text, period text, value jsonb, entered_by uuid, entered_at, evidence_id uuid)
alerts (id uuid PK, rule_code text, severity text CHECK (severity IN ('info','low','medium','high','critical')), plane text,
      dedupe_key text, subject jsonb,       -- ids only
      first_seen_at, last_seen_at, count int, status text CHECK (status IN ('open','acknowledged','closed')),
      acknowledged_by uuid, closed_by uuid, closed_at, note text)
CREATE UNIQUE INDEX alerts_open_dedupe ON alerts (rule_code, dedupe_key) WHERE status <> 'closed';  -- many closed rows per key allowed
alert_rule_state (rule_code text PK, cursor jsonb, updated_at)
-- infra (same definitions as BO-B §4.4.0): schema_migrations, audit_events, ledger_heads, ledger_checkpoints, job_runs,
--   system_keys (control system DEKs, e.g. purpose 'archive' for evidence objects)
```

### 4.4 BO-B data-plane DB (`bo_b`)

#### 4.4.0 Infrastructure

```sql
schema_migrations (version text PK, name text, sha256 bytea, applied_at timestamptz)
ledger_heads (ledger text PK CHECK (ledger IN ('audit','consent')), last_seq bigint NOT NULL DEFAULT 0,
      head_hash bytea NOT NULL DEFAULT '\x00…00'::bytea /*32 zero bytes*/, updated_at)
ledger_checkpoints (ledger text, period_date date, last_seq bigint, head_hash bytea, record_count bigint,
      prev_checkpoint_hash bytea, payload_canonical bytea, signature bytea, key_id text, object_key text, created_at,
      PRIMARY KEY (ledger, period_date))                                    -- append-only
audit_events (
  seq bigint PRIMARY KEY, event_id uuid UNIQUE NOT NULL, occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(), txid bigint NOT NULL DEFAULT txid_current(),
  category text NOT NULL CHECK (category IN ('auth','consent','data_access','data_inflow','admin','config','security',
           'document','kyc','lender','support','complaint','notification','system')),
  action text NOT NULL,                     -- taxonomy §18.1
  outcome text NOT NULL CHECK (outcome IN ('success','denied','failure')),
  actor_type text NOT NULL CHECK (actor_type IN ('borrower','lender_user','api_client','staff','promoter','public','system')),
  actor_id uuid, actor_org_id uuid, actor_label text,   -- e.g. 'Banco A · Ana P. · Agencia 16 de Julio' (never borrower PII)
  subject_borrower_id uuid, consent_id uuid, purpose_code text, data_scopes text[] NOT NULL DEFAULT '{}',
  resource_type text, resource_id text, reason_code text, reason_text_enc bytea,   -- ENC(s:audit)
  request_id text, ip_hmac bytea, ua_family text,
  visible_to_borrower boolean NOT NULL DEFAULT false, visibility_hold_until timestamptz,
  details jsonb NOT NULL DEFAULT '{}',      -- ids/codes/counts only (AuditService validates keys)
  payload_canonical bytea NOT NULL, prev_hash bytea NOT NULL, record_hash bytea NOT NULL,
  CHECK (category <> 'data_access' OR actor_type NOT IN ('lender_user','api_client') OR consent_id IS NOT NULL));
CREATE INDEX ON audit_events (subject_borrower_id, seq) WHERE visible_to_borrower;
CREATE INDEX ON audit_events (category, occurred_at);
CREATE VIEW borrower_access_log WITH (security_invoker = true) AS
  SELECT seq, event_id, occurred_at, actor_type, actor_label, action, data_scopes, purpose_code, consent_id, resource_type
  FROM audit_events WHERE visible_to_borrower AND (visibility_hold_until IS NULL OR visibility_hold_until <= app_now());
job_runs (job text, run_key text, status text CHECK (status IN ('running','succeeded','failed')), attempt int,
      started_at, finished_at, error_code text, stats jsonb, PRIMARY KEY (job, run_key))
domain_events (seq bigserial PK, event_id uuid UNIQUE, name text, payload jsonb, occurred_at, txid bigint DEFAULT txid_current())
event_consumers (handler text PK, last_seq bigint NOT NULL DEFAULT 0, updated_at)
rate_limit_buckets (bucket_key text PK, tokens double precision, capacity int, refill_per_sec double precision, updated_at)
idempotency_keys (api_client_id uuid, idem_key text, method text, path text, request_hash bytea, status_code int,
      response_body_enc bytea /*ENC(s:idem)*/, created_at, expires_at, PRIMARY KEY (api_client_id, idem_key))
system_keys (id uuid PK, purpose text CHECK (purpose IN ('otp','notify','audit','idem','archive','exports','retention','support','staging')),
      version int, wrapped_dek bytea, kek_version int, status text CHECK (status IN ('active','retired')), created_at, retired_at,
      UNIQUE (purpose, version))
borrower_keys (borrower_id uuid, version int, wrapped_dek bytea NULL, kek_version int, created_at, destroyed_at timestamptz,
      PRIMARY KEY (borrower_id, version), CHECK ((wrapped_dek IS NULL) = (destroyed_at IS NOT NULL)))
```

#### 4.4.1 Reference data (immutable rows; new versions are new rows)

```sql
grantees (lender_id uuid PK /*= control orgs.id*/, code text UNIQUE, display_name text, status text,
      default_request jsonb NOT NULL,       -- {required:['identity:verified','income:verified','obligations:self_reported','essentials:self_reported','ceiling:derived'],
                                            --  optional:['income:self_reported','business:self_reported','obligations:verified','certificate:signed']}
      webhook_enabled boolean, created_at, updated_at)
grantee_branches (id uuid PK /*= control lender_branches.id*/, lender_id uuid FK grantees, code text, name text, city text, status text)
gremios (id uuid PK, code text UNIQUE, name text, market_name text, status text)          -- synthetic names in dev
signup_days (id uuid PK, gremio_id uuid FK, day date, venue_label text, status text CHECK (status IN ('planned','active','closed')),
      staff_user_ids uuid[], velocity_multiplier smallint DEFAULT 4, created_by uuid, created_at)
shock_periods (id uuid PK, code text UNIQUE, name_es text, kind text CHECK (kind IN ('blockade','inflation','other')), region text,
      start_date date, end_date date, params jsonb,   -- blockade-2026-05: {durationDays:55, incomeLossDepth:0.55}
      source_label text, approved_ref text, created_at)
benchmarks (id uuid PK, version text, category text CHECK (category IN ('food','transport','utilities','school_per_student','rent','health')),
      hh_min smallint, hh_max smallint, p10_centavos int, p50_centavos int, p90_centavos int,
      source_label text, effective_from date, UNIQUE (version, category, hh_min))
ceiling_param_sets (version text PK, model_version text, params jsonb, rationale_md text, approved_ref text NULL, effective_from timestamptz, created_at)
legal_text_versions (id uuid PK, kind text CHECK (kind IN ('terms','privacy','data_rights','consent_loan_evaluation',
      'consent_repayment_reporting','consent_rebuild_referral','auth_bancoa_pull')), version text, locale text DEFAULT 'es-BO',
      title text, summary_json jsonb, body_md text, body_sha256 bytea, audio_es_ref text, audio_ay_ref text,
      effective_from timestamptz, change_summary text, approved_ref text NULL, created_at, UNIQUE (kind, version))
```

#### 4.4.2 Borrower account & authentication

```sql
borrowers (id uuid PK,
  status text NOT NULL CHECK (status IN ('onboarding','active','under_review','restricted','locked','deletion_pending','deleted')),
  is_synthetic boolean NOT NULL DEFAULT false,
  phone_enc bytea NOT NULL,                 -- ENC(b) E.164
  phone_bidx bytea NOT NULL, phone_bidx_version smallint NOT NULL DEFAULT 1,      -- BIDX(phone)
  onboarding_step text NOT NULL DEFAULT 'pin' CHECK (onboarding_step IN ('pin','ci_front','ci_back','selfie','liveness',
           'kyc_wait','kyc_result','basic_info','done')),
  kyc_status text NOT NULL DEFAULT 'not_started' CHECK (kyc_status IN ('not_started','pending','verified','review','retry','rejected')),
  kyc_verified_at timestamptz, consent_hold_until timestamptz,      -- 24 h after phone change / recovery
  data_quality_flag text NOT NULL DEFAULT 'none' CHECK (data_quality_flag IN ('none','false_information_confirmed')),
  data_quality_flag_until timestamptz,
  acquisition_channel text CHECK (acquisition_channel IN ('officer','gremio_day','whatsapp_link','poster_qr','direct')),
  acquisition_ref text,                     -- officer_code or promoter ticket id; never PII
  marketing_opt_in boolean NOT NULL DEFAULT false,      -- separate opt-in (§1.4 L); no sender reads it in the MVP
  created_at, updated_at, deleted_at);
CREATE UNIQUE INDEX borrowers_phone_live ON borrowers (phone_bidx) WHERE status <> 'deleted';
borrower_identity (borrower_id uuid PK FK borrowers,       -- lender scope identity:verified
  full_name_enc bytea NOT NULL, ci_enc bytea NOT NULL /*{number, complement, expedition}*/, ci_bidx bytea NOT NULL,
  dob_enc bytea, is_adult boolean NOT NULL, nit_enc bytea NULL /*self-reported, optional*/,
  tier text NOT NULL DEFAULT 'verified' CHECK (tier = 'verified'), source text NOT NULL DEFAULT 'kyc_vendor' CHECK (source = 'kyc_vendor'),
  identity_check_id uuid NOT NULL, verified_at timestamptz NOT NULL);
CREATE INDEX ON borrower_identity (ci_bidx);
borrower_business (borrower_id uuid PK FK borrowers,       -- lender scope business:self_reported
  business_type text NOT NULL CHECK (business_type IN ('abarrotes','comida_preparada','ropa_textiles','verduras_frutas',
           'carne_pollo','servicios','artesania','otro')),
  business_desc_enc bytea, gremio_id uuid FK gremios NULL, market_label_enc bytea, years_operating smallint CHECK (years_operating BETWEEN 0 AND 80),
  tier text NOT NULL DEFAULT 'self_reported' CHECK (tier = 'self_reported'), updated_at);
borrower_credentials (borrower_id uuid PK FK borrowers, pin_hash text NOT NULL /*PHC argon2id*/, pin_pepper_version smallint NOT NULL,
  pin_set_at timestamptz NOT NULL, failed_count smallint NOT NULL DEFAULT 0, lock_level smallint NOT NULL DEFAULT 0 CHECK (lock_level BETWEEN 0 AND 3),
  locked_until timestamptz, last_failed_at timestamptz, requires_recovery boolean NOT NULL DEFAULT false);
borrower_devices (id uuid PK, borrower_id uuid NOT NULL FK, device_hash bytea NOT NULL /*HMAC(device key, cookie secret)*/,
  status text NOT NULL CHECK (status IN ('cooling_off','trusted','revoked')), first_device boolean NOT NULL,
  bound_at timestamptz NOT NULL, consent_capable_at timestamptz NOT NULL,  -- bound_at if first device, else bound_at + 24 h
  label text, ua_family text, staff_marked boolean NOT NULL DEFAULT false, last_seen_at, revoked_at, revoke_reason text,
  UNIQUE (borrower_id, device_hash),
  CHECK (first_device OR consent_capable_at >= bound_at + interval '24 hours'));   -- 24 h cooling-off floor in the DB (NN-4)
CREATE INDEX ON borrower_devices (device_hash);
CREATE UNIQUE INDEX borrower_devices_one_first ON borrower_devices (borrower_id) WHERE first_device;  -- only the signup device skips cooling-off
device_events (id bigserial PK, device_hash bytea NOT NULL, borrower_id uuid, event text CHECK (event IN ('signup_started',
  'otp_sent','login','login_failed','bound','consent_granted','consent_blocked','recovery')), ip_hmac bytea, occurred_at timestamptz);  -- 90 d
borrower_passkeys (id uuid PK, borrower_id uuid FK, device_id uuid FK borrower_devices, credential_id bytea UNIQUE, public_key bytea,
  sign_count bigint, aaguid text, backed_up boolean, created_at, last_used_at, revoked_at)
borrower_webauthn_challenges (id uuid PK, borrower_id uuid, device_id uuid, purpose text, challenge bytea, expires_at, used_at)
borrower_sessions (id uuid PK, borrower_id uuid FK, device_id uuid FK, token_hash bytea UNIQUE,
  auth_method text CHECK (auth_method IN ('pin','passkey','otp+pin')), created_at, last_seen_at, idle_expires_at,
  absolute_expires_at, ua_family text, revoked_at, revoke_reason text)
auth_flows (id uuid PK, kind text CHECK (kind IN ('signup','login_new_device','recovery','phone_change')), flow_token_hash bytea UNIQUE,
  phone_bidx bytea, phone_enc bytea /*ENC(s:otp)*/, device_hash bytea, borrower_id uuid NULL,
  state text CHECK (state IN ('phone','otp_sent','otp_ok','pin','done','abandoned')), otp_challenge_id uuid,
  acquisition jsonb /*{channel, ref}*/, created_at, expires_at /*+2 h*/, completed_at, ip_hmac bytea)
otp_challenges (id uuid PK, purpose text CHECK (purpose IN ('signup','login_new_device','step_up','phone_change','recovery')),
  phone_bidx bytea NOT NULL, phone_enc bytea NOT NULL /*ENC(s:otp); purged at 24 h*/, channel text CHECK (channel IN ('whatsapp','sms')),
  code_hmac bytea NOT NULL, borrower_id uuid, flow_id uuid, step_up_id uuid, attempts smallint DEFAULT 0, max_attempts smallint DEFAULT 5,
  sends smallint DEFAULT 1, last_sent_at, expires_at, consumed_at, created_at, ip_hmac bytea);
CREATE INDEX ON otp_challenges (phone_bidx, created_at);
step_up_challenges (id uuid PK, borrower_id uuid FK, session_id uuid FK borrower_sessions, device_id uuid FK borrower_devices,
  action text CHECK (action IN ('consent.grant','pull.authorize','phone.change','certificate.download','data.export',
           'account.delete','pin.change','passkey.register')),
  action_hash bytea NOT NULL,              -- SHA-256(JCS({action, params}))
  summary_es text NOT NULL, return_to text NOT NULL CHECK (return_to LIKE '/s/%'),
  status text CHECK (status IN ('pending','pin_ok','completed','failed','expired')), pin_verified_at, otp_challenge_id uuid,
  created_at, expires_at /*+10 min*/, completed_at, used_at,
  CHECK (expires_at <= created_at + interval '10 minutes'),
  CHECK (status <> 'completed' OR (pin_verified_at IS NOT NULL AND otp_challenge_id IS NOT NULL AND completed_at IS NOT NULL)),
  CHECK (used_at IS NULL OR status = 'completed'))         -- a proof can be consumed only after PIN + OTP
pin_proofs (id uuid PK, borrower_id uuid FK, device_id uuid FK borrower_devices, session_id uuid FK borrower_sessions,
  purpose text CHECK (purpose IN ('consent.revoke','step_up','pin.change','deletion.cancel')), created_at, expires_at /*+2 min*/, used_at,
  CHECK (expires_at <= created_at + interval '2 minutes'))
  -- written by PinService (role app_auth) after a correct PIN; consumed exactly once by the protected action
recovery_cases (id uuid PK, borrower_id uuid FK, method text CHECK (method IN ('in_person_branch','in_person_gremio','liveness_repeat')),
  status text CHECK (status IN ('started','attested','liveness_passed','completed','failed','expired')), request_code_hmac bytea,
  attested_by_user_id uuid, attested_org_id uuid, attested_at, ci_bidx_match boolean, identity_check_id uuid, new_device_id uuid,
  created_at, expires_at, completed_at)
phone_changes (id uuid PK, borrower_id uuid FK, new_phone_enc bytea, new_phone_bidx bytea, step_up_id uuid, otp_challenge_id uuid,
  status text CHECK (status IN ('pending','completed','cancelled')), created_at, completed_at)
staff_device_markers (id uuid PK, marker_hash bytea UNIQUE, org_user_id uuid, created_at, expires_at /*+30 d*/, revoked_at)
short_links (code text PK /*8 Crockford chars*/, borrower_id uuid NULL, target_path text NOT NULL
  CHECK (target_path ~ '^/(s|reclamos)/[A-Za-z0-9/_-]*$'), created_at, expires_at /*+30 d*/, last_used_at, use_count int DEFAULT 0)
notifications (id uuid PK, borrower_id uuid NULL, to_phone_enc bytea NOT NULL /*ENC(s:notify)*/, to_phone_bidx bytea,
  channel text CHECK (channel IN ('whatsapp','sms')), template_id text NOT NULL, template_version int NOT NULL,
  params jsonb NOT NULL /*typed safe params only*/, rendered_text text NOT NULL /*passed guard §17.3*/
    CHECK (char_length(rendered_text) <= 640 AND rendered_text !~ '[0-9]{7,}' AND rendered_text !~* 'bs\.?[[:space:]]*[0-9]'),  -- DB backstop of the NN-10 guard
  short_link_code text,
  status text CHECK (status IN ('queued','sent','delivered','failed','blocked_by_guard')), attempts smallint DEFAULT 0, next_attempt_at,
  provider text, provider_ref text, fallback_of uuid, dedupe_key text UNIQUE, created_at, sent_at, delivered_at)
promoter_tickets (id uuid PK, ticket_no text NOT NULL, gremio_id uuid FK, signup_day_id uuid FK NULL, promoter_user_id uuid NOT NULL,
  borrower_id uuid NULL, status_cached text CHECK (status_cached IN ('issued','started','identity_pending','completed','expired')),
  created_at, linked_at, UNIQUE (gremio_id, ticket_no))
```

#### 4.4.3 Identity verification

```sql
identity_checks (id uuid PK, borrower_id uuid FK, attempt_no smallint, purpose text CHECK (purpose IN ('onboarding','recovery')),
  vendor text, vendor_ref text, liveness_mode text CHECK (liveness_mode IN ('passive','active')),
  risk_level text CHECK (risk_level IN ('low','high')), risk_reasons text[],
  doc_result text CHECK (doc_result IN ('authentic','suspicious','unreadable')), doc_score numeric(4,3),
  liveness_result text CHECK (liveness_result IN ('pass','fail','inconclusive')), liveness_score numeric(4,3),
  face_result text CHECK (face_result IN ('match','no_match','inconclusive')), face_score numeric(4,3),
  face_cluster_bidx bytea, extracted_enc bytea /*ENC(b) {fullName, ci, dob, expiry}*/, extracted_ci_bidx bytea,
  duplicate_signals jsonb NOT NULL DEFAULT '[]',   -- [{kind:'ci'|'face'|'phone'|'device', other_borrower_id}]
  auto_outcome text CHECK (auto_outcome IN ('verified','review','retry')),
  final_decision text CHECK (final_decision IN ('verified','rejected','retry')), decision_reason_code text,
  decided_by text CHECK (decided_by IN ('auto','review')), review_item_id uuid,
  status text CHECK (status IN ('created','media_uploaded','submitted','vendor_pending','decided')),
  vendor_attempts smallint DEFAULT 0, next_retry_at, created_at, decided_at,
  media_delete_after timestamptz NOT NULL, media_deleted_at timestamptz)
identity_images (id uuid PK, identity_check_id uuid FK, borrower_id uuid, kind text CHECK (kind IN ('ci_front','ci_back','selfie','liveness_frame')),
  object_key text, sha256 bytea, size_bytes int, content_type text, image_dek_wrapped bytea NULL /*destroyed at purge*/,
  created_at, delete_after timestamptz, legal_hold boolean DEFAULT false, deleted_at)
duplicate_cases (id uuid PK, kind text CHECK (kind IN ('ci','face','phone','device','document')), borrower_ids uuid[] NOT NULL,
  identity_check_id uuid, document_id uuid, status text CHECK (status IN ('open','confirmed_duplicate','not_duplicate')),
  review_item_id uuid, created_at, resolved_at)
```

#### 4.4.4 Documents

```sql
upload_sessions (id uuid PK, borrower_id uuid FK, purpose text CHECK (purpose IN ('kyc_ci_front','kyc_ci_back','kyc_selfie',
  'kyc_liveness_frame','document')), declared_size int, declared_type text, received_bytes int DEFAULT 0, chunk_count int DEFAULT 0,
  staging_prefix text, upload_dek_wrapped bytea, status text CHECK (status IN ('open','complete','consumed','expired')),
  sha256 bytea, sniffed_type text, created_at, expires_at /*+24 h*/, completed_at, consumed_at)
documents (id uuid PK, borrower_id uuid FK,
  kind text CHECK (kind IN ('bank_statement','wallet_statement','obligation_evidence','other')),
  declared_issuer text, detected_issuer text /*template id*/,
  content_type text CHECK (content_type IN ('application/pdf','image/jpeg','image/png')), size_bytes int CHECK (size_bytes > 0),
  sha256 bytea NOT NULL, object_key text NOT NULL, dek_wrapped bytea NOT NULL, display_object_key text,
  scan_status text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending','clean','infected','suspicious','error')), scan_signatures text[],
  forensics_status text NOT NULL DEFAULT 'pending' CHECK (forensics_status IN ('pending','pass','warn','fail','warn_accepted','rejected')),
  parse_status text NOT NULL DEFAULT 'pending' CHECK (parse_status IN ('pending','parsed','not_applicable','unsupported','failed','timeout')),
  period_start date, period_end date, account_ref_hmac bytea,
  status text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing','usable','unusable','superseded','shredded')),
  unusable_reason text, review_item_id uuid, uploaded_at timestamptz NOT NULL, processed_at,
  UNIQUE (borrower_id, sha256));
CREATE INDEX ON documents (sha256);                  -- cross-borrower duplicate document detection (F12)
document_forensics (id uuid PK, document_id uuid FK, check_code text CHECK (check_code ~ '^F(0[1-9]|1[0-4])$'),
  result text CHECK (result IN ('pass','warn','fail','n/a')), detail jsonb /*counts, producer family*/, detail_enc bytea /*author names etc.*/,
  created_at, UNIQUE (document_id, check_code))       -- append-only
statement_parses (id uuid PK, document_id uuid UNIQUE FK, parser_id text, parser_version text,
  status text CHECK (status IN ('parsed','unsupported','failed','timeout')), period_start date, period_end date,
  totals_enc bytea /*printed totals, balances*/, result_enc bytea /*ENC(b) parsed months + transactions + holder name, §11.9*/,
  tx_count int, qr_credit_count int, consistency jsonb, duration_ms int, created_at)
income_transactions (id uuid PK, borrower_id uuid FK, source text CHECK (source IN ('bancoa_pull','statement_upload')), source_ref uuid,
  tx_date date, amount_enc bytea /*ENC(b) centavos*/, direction text CHECK (direction IN ('in','out')),
  channel text CHECK (channel IN ('qr','transfer','cash','card','other')), counterparty_hmac bytea /*BIDX(counterparty)*/,
  own_account_hmac bytea, created_at);           -- retention: 24 months rolling
CREATE INDEX ON income_transactions (borrower_id, tx_date); CREATE INDEX ON income_transactions (counterparty_hmac);
```

#### 4.4.5 Profile

```sql
data_items (id uuid PK, borrower_id uuid FK,
  item_type text NOT NULL CHECK (item_type IN ('income.qr_month','income.other_month','savings.balance','business.costs_month')),
  period text CHECK (period ~ '^\d{4}-\d{2}$'), value_enc bytea NOT NULL /*ENC(b) {centavos, count?}*/,
  tier text NOT NULL CHECK (tier IN ('verified','self_reported','third_party')),
  evidence text CHECK (evidence IN ('document_attached')),
  source text NOT NULL CHECK (source IN ('bancoa_pull','statement_upload','self_report','benchmark','computed')),
  source_ref uuid, source_document_id uuid FK documents, evidence_hash bytea, verified_at timestamptz,
  shock_period_code text, flags text[] NOT NULL DEFAULT '{}'
    CHECK (flags <@ ARRAY['conflict_verified','round_trip_suspect','benchmark_low','borrower_flagged','downgraded']::text[]),
  round_trip_excluded_enc bytea, status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','disputed','deleted')),
  supersedes_id uuid FK data_items, created_by text NOT NULL CHECK (created_by IN ('system','borrower')), created_at,
  -- tier integrity (NN-9, §2.3) --------------------------------------------------------------------
  CHECK (tier <> 'verified' OR (source = 'bancoa_pull' AND verified_at IS NOT NULL AND evidence_hash IS NOT NULL AND source_ref IS NOT NULL)),
  CHECK (evidence IS NULL OR (source = 'statement_upload' AND source_document_id IS NOT NULL AND evidence_hash IS NOT NULL)),
  CHECK (source <> 'statement_upload' OR tier = 'self_reported'),
  CHECK (source <> 'self_report' OR (tier = 'self_reported' AND evidence IS NULL)),
  CHECK (source <> 'benchmark' OR tier = 'third_party'));
-- trigger data_items_doc_gate (attached to data_items AND obligations): evidence='document_attached' ⇒
--   documents.scan_status='clean' AND forensics_status IN ('pass','warn_accepted') AND documents.borrower_id = NEW.borrower_id
obligations (id uuid PK, borrower_id uuid FK,
  kind text NOT NULL CHECK (kind IN ('pasanaku','supplier_credit','family_loan','informal_lender','bank_loan','other')),
  formality text GENERATED ALWAYS AS (CASE WHEN kind = 'bank_loan' THEN 'formal' ELSE 'informal' END) STORED,
  frequency text NOT NULL CHECK (frequency IN ('daily','weekly','biweekly','monthly','irregular')),
  details_enc bytea NOT NULL /*ENC(b) per-kind JSON §10.4*/, monthly_equiv_enc bytea NOT NULL /*ENC(b) centavos, server-computed*/,
  tier text NOT NULL CHECK (tier IN ('verified','self_reported')), evidence text CHECK (evidence IN ('document_attached')),
  source text NOT NULL CHECK (source IN ('self_report','bancoa_pull')), source_ref uuid, source_document_id uuid FK documents,
  evidence_hash bytea, verified_at timestamptz, flags text[] NOT NULL DEFAULT '{}',
  status text NOT NULL CHECK (status IN ('draft','active','closed','superseded','deleted')), supersedes_id uuid,
  created_by text NOT NULL CHECK (created_by IN ('system','borrower')), created_at, closed_at,
  CHECK (tier <> 'verified' OR (source = 'bancoa_pull' AND verified_at IS NOT NULL AND evidence_hash IS NOT NULL)),
  CHECK (source <> 'self_report' OR tier = 'self_reported'),
  CHECK (evidence IS NULL OR source_document_id IS NOT NULL))
essentials (id uuid PK, borrower_id uuid FK, household_size smallint NOT NULL CHECK (household_size BETWEEN 1 AND 20),
  students smallint NOT NULL DEFAULT 0, housing_mode text NOT NULL CHECK (housing_mode IN ('rent','anticretico','own','family')),
  anticretico_ends_on date, amounts_enc bytea NOT NULL /*ENC(b) {rent, food, school, transport, utilities, health} centavos*/,
  benchmark_check jsonb NOT NULL /*{version, food:'ok'|'below_p10'|'above_p90', …} — no amounts*/,
  tier text NOT NULL DEFAULT 'self_reported' CHECK (tier = 'self_reported'),
  status text NOT NULL CHECK (status IN ('current','superseded')), created_at);
CREATE UNIQUE INDEX ON essentials (borrower_id) WHERE status = 'current';
income_summaries (id uuid PK, borrower_id uuid FK, algo_version text, window_start text, window_end text, months_used smallint,
  months_excluded_shock text[], tier_mix text CHECK (tier_mix IN ('verified','mixed','self_reported_doc')),
  stats_enc bytea /*ENC(b) {median, mean, best:{month,c}, worst:{month,c}, cv, months:[{month,c,tier,evidence,shock}]}*/,
  input_item_ids uuid[], inputs_hash bytea, status text CHECK (status IN ('current','superseded')), computed_at);
CREATE UNIQUE INDEX ON income_summaries (borrower_id) WHERE status = 'current';
bancoa_pulls (id uuid PK, borrower_id uuid FK, authorization_consent_id uuid NOT NULL,
  status text CHECK (status IN ('requested','fetching','succeeded','failed','not_a_client')), requested_at, completed_at,
  months_covered smallint, response_hash bytea, response_enc bytea /*kept 30 d then nulled*/, error_code text, attempt smallint)
data_corrections (id uuid PK, borrower_id uuid FK, target_table text CHECK (target_table IN ('data_items','obligations','essentials',
  'borrower_identity','borrower_business')), target_id uuid, kind text CHECK (kind IN ('correct','flag_error')),
  proposed_enc bytea, note_enc bytea, status text CHECK (status IN ('applied','pending_review','accepted','rejected')),
  review_item_id uuid, created_at, resolved_at)
fraud_flags (id uuid PK, borrower_id uuid FK, code text CHECK (code IN ('round_trip_qr','self_report_conflict','device_velocity',
  'consent_device_velocity','signup_velocity','duplicate_identity','duplicate_document','coercion_report','doc_forgery_suspect',
  'rushed_consent','officer_pattern')), severity text CHECK (severity IN ('low','medium','high')), evidence jsonb /*ids, counts, hmacs*/,
  status text CHECK (status IN ('open','confirmed','dismissed')), review_item_id uuid,
  effect text CHECK (effect IN ('none','consent_block','tier_downgrade','income_exclusion')), created_at, resolved_at)
```

#### 4.4.6 Consent

```sql
consent_drafts (id uuid PK, borrower_id uuid FK, lender_id uuid FK grantees, branch_id uuid, request_id uuid NULL,
  purpose_code text CHECK (purpose_code IN ('loan_evaluation','bancoa_data_pull')), application_ref text NOT NULL,
  items jsonb NOT NULL,      -- [{scope:'income:verified', required:true, selected:true, available:true}]
  extras jsonb NOT NULL,     -- {repayment_reporting:false, rebuild_referral:false}
  duration_days smallint NOT NULL DEFAULT 30, one_application boolean NOT NULL DEFAULT true,
  text_versions jsonb NOT NULL,  -- {consent_loan_evaluation:'1.0.0', …} with sha256 each
  draft_hash bytea NOT NULL, rendered_at timestamptz, audio_played boolean NOT NULL DEFAULT false /*any language; which one is never stored per person (NN-7)*/,
  status text CHECK (status IN ('open','step_up','granted','declined','expired')), created_at, expires_at /*+30 min*/)
consent_requests (id uuid PK, lender_id uuid FK grantees, branch_id uuid, requested_by_user_id uuid NOT NULL,
  mode text CHECK (mode IN ('assisted','remote')), application_ref text NOT NULL, purpose_code text NOT NULL DEFAULT 'loan_evaluation',
  requested_items jsonb NOT NULL, target_borrower_id uuid NULL /*never sent to the portal*/,
  request_code_hmac bytea NOT NULL /*6 digits*/, qr_nonce_hmac bytea NOT NULL,
  status text CHECK (status IN ('pending','claimed','granted','declined','expired','cancelled')),
  claimed_by_borrower_id uuid, claimed_device_id uuid, claimed_at, claimer_hint text /*'J. M. · ***01'*/,
  draft_id uuid, consent_id uuid, code_attempts smallint DEFAULT 0, created_at, expires_at /*+15 min*/, resolved_at)
consent_ledger (seq bigint PRIMARY KEY, record_id uuid UNIQUE NOT NULL, consent_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('granted','revoked','expired','completed')),
  direction text NOT NULL CHECK (direction IN ('outbound','inbound')),
  borrower_id uuid NOT NULL, lender_id uuid NOT NULL, parent_consent_id uuid NULL,
  purpose_code text NOT NULL CHECK (purpose_code IN ('loan_evaluation','repayment_reporting','rebuild_referral','bancoa_data_pull')),
  purpose_text_es text NOT NULL, application_ref text, scope_tokens text[] NOT NULL,
  duration_days smallint, one_application boolean, expires_at timestamptz,
  text_version text NOT NULL, text_sha256 bytea NOT NULL, confirmation jsonb NOT NULL /*§7.2*/,
  actor_type text NOT NULL CHECK (actor_type IN ('borrower','lender_user','api_client','system')), reason_code text,
  occurred_at timestamptz NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
  payload_canonical bytea NOT NULL, prev_hash bytea NOT NULL, record_hash bytea NOT NULL);
CREATE INDEX ON consent_ledger (consent_id); CREATE INDEX ON consent_ledger (borrower_id, seq);
consent_state (consent_id uuid PK, borrower_id uuid, lender_id uuid, direction text, parent_consent_id uuid, purpose_code text,
  application_ref text, scope_tokens text[], text_version text,
  status text CHECK (status IN ('active','revoked','expired','completed')), granted_at, expires_at, ended_at, end_reason text,
  granted_seq bigint, last_seq bigint);          -- projection maintained ONLY by trigger consent_project() (§4.7)
CREATE INDEX ON consent_state (lender_id, status); CREATE INDEX ON consent_state (borrower_id, status);
consent_receipts (id uuid PK, receipt_code text UNIQUE, consent_id uuid, ledger_seq bigint, event_type text, borrower_id uuid,
  payload_canonical bytea, signature bytea /*Ed25519*/, key_id text, notification_id uuid, created_at)    -- append-only
share_codes (id uuid PK, borrower_id uuid FK, purpose text CHECK (purpose IN ('lender_lookup','certificate_verify')),
  certificate_id uuid NULL, code_hmac bytea NOT NULL, code_last2 text, code_enc bytea /*ENC(b): lets the borrower see the code again*/,
  status text CHECK (status IN ('active','revoked','expired')),
  created_at, expires_at, revoked_at, uses int DEFAULT 0, bad_attempts int DEFAULT 0, locked_until timestamptz,
  UNIQUE (purpose, code_hmac))
lender_applicant_ids (lender_id uuid, borrower_id uuid, applicant_id text UNIQUE, created_at, PRIMARY KEY (lender_id, borrower_id))
lender_access_tokens (id uuid PK, token_hash bytea UNIQUE, token_type text CHECK (token_type IN ('consent','reporting')),
  api_client_id uuid, lender_id uuid, consent_id uuid, scope_tokens text[], purpose_code text, application_ref text,
  cnf_x5t_s256 text NOT NULL, issued_at, expires_at, revoked_at, CHECK (token_type <> 'consent' OR consent_id IS NOT NULL),
  CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '600 seconds'))   -- TTL ceiling in the DB (§8.2)
comprehension_checks (id uuid PK, text_version text, q_with_whom boolean, q_how_long boolean, q_how_cancel boolean,
  audio_used boolean, audio_ay_used boolean, mode text CHECK (mode IN ('self','assisted')), created_on date)   -- anonymous: no borrower id, day only
webhook_outbox (id uuid PK, lender_id uuid, event_id uuid UNIQUE, event_type text CHECK (event_type IN ('consent.granted',
  'consent.revoked','consent.expired','profile.updated')), consent_id uuid NOT NULL, consent_seq int NOT NULL /*per-consent order, §8.4*/,
  payload jsonb /*ids/codes only*/, dedupe_key text UNIQUE,
  status text CHECK (status IN ('pending','delivered','failed','dead')), attempts smallint DEFAULT 0, next_attempt_at,
  last_status_code int, last_error text, created_at, delivered_at)
```

#### 4.4.7 Outputs

```sql
certificates (id uuid PK, public_id text UNIQUE, borrower_id uuid FK, version int,
  issue_reason text CHECK (issue_reason IN ('borrower_request','consent_grant','rebuild')),
  snapshot_enc bytea NOT NULL, snapshot_hash bytea NOT NULL, pdf_object_key text NOT NULL, pdf_sha256 bytea NOT NULL,
  signer text CHECK (signer IN ('dev_p12','agetic','private_certifier')), certified boolean NOT NULL, signer_cert_fingerprint text,
  public_summary jsonb NOT NULL /*{holder_initials:'J. M. Q.', ci_last3:'012'} — the only holder data /verificar may show, §13.6*/,
  issued_at, expires_at /*issued_at + 30 d*/, status text CHECK (status IN ('active','expired','revoked','superseded','shredded')),
  revoked_at, superseded_by uuid, UNIQUE (borrower_id, version))
certificate_verifications (id uuid PK, certificate_id uuid, at timestamptz,
  result text CHECK (result IN ('authentic','expired','revoked','superseded','bad_code','locked')),
  channel text CHECK (channel IN ('web','json')), file_hash_checked boolean, file_hash_match boolean, ip_hmac bytea, ua_family text)  -- append-only
ceiling_results (id uuid PK, borrower_id uuid FK, model_version text, params_version text FK ceiling_param_sets,
  inputs_hash bytea NOT NULL, inputs_enc bytea NOT NULL, outputs_enc bytea NOT NULL, reason_codes text[] NOT NULL,
  computed_for text CHECK (computed_for IN ('borrower_view','lender_request','certificate','rebuild','recompute')),
  status text CHECK (status IN ('current','superseded')), computed_at)
```

#### 4.4.8 Lender interaction

```sql
loan_applications (id uuid PK, lender_id uuid FK grantees, branch_id uuid, application_ref text, borrower_id uuid FK, consent_id uuid NOT NULL,
  origin text CHECK (origin IN ('borrower_initiated','assisted','remote')),
  status text CHECK (status IN ('open','approved','rejected','needs_info','withdrawn')), assigned_user_id uuid,
  opened_at, first_viewed_at, decided_at, UNIQUE (lender_id, application_ref))
lender_decisions (id uuid PK, application_id uuid FK, decision text CHECK (decision IN ('approved','rejected','needs_info')),
  reason_code text NOT NULL, note_enc bytea, loan_ref text, amount_enc bytea, term_months smallint, installment_enc bytea,
  ceiling_result_id uuid, decided_by_type text CHECK (decided_by_type IN ('lender_user','api_client')), decided_by_id uuid,
  channel text CHECK (channel IN ('portal','api')), view_to_decision_ms int, idempotency_key text, created_at)     -- append-only
loans (id uuid PK, lender_id uuid, loan_ref text, borrower_id uuid FK, application_id uuid FK, reporting_consent_id uuid NULL,
  amount_enc bytea, term_months smallint, disbursed_on date, status text CHECK (status IN ('active','paid_off','written_off','closed')),
  created_at, UNIQUE (lender_id, loan_ref))
repayment_submissions (id uuid PK, lender_id uuid, channel text CHECK (channel IN ('api','csv')), period text, file_sha256 bytea,
  file_object_key text /*WORM repayment-files; CSV channel*/,
  signature_kid text, signature_valid boolean NOT NULL, submitted_by_type text, submitted_by_id uuid, row_count int,
  accepted_count int, rejected_count int, rejections jsonb, idempotency_key text, received_at)                     -- append-only
repayment_reports (id uuid PK, loan_id uuid FK, lender_id uuid, period text CHECK (period ~ '^\d{4}-\d{2}$'),
  status text CHECK (status IN ('on_time','late','missed','reprogrammed_ds5630','paid_off')),
  days_late smallint, shock_period_code text, submission_id uuid FK, created_at,
  CHECK (status <> 'late' OR days_late > 0))                                                                     -- append-only
referrals (id uuid PK, lender_id uuid, application_id uuid FK, borrower_id uuid FK, referral_consent_id uuid NOT NULL,
  reason_codes text[] NOT NULL, status text CHECK (status IN ('active','declined','completed','expired')),
  created_by_type text, created_by_id uuid, created_at, plan_id uuid)
pilot_baselines (id uuid PK, lender_id uuid, as_of date, approval_rate_bp int, default_rate_bp int, late30_rate_bp int,
  source_note text, entered_by_user_id uuid, created_at)
portal_exports (id uuid PK, lender_id uuid, user_id uuid, kind text CHECK (kind IN ('pilot_applications_csv')), row_count int,
  watermark_id text, sha256 bytea, created_at)
```

#### 4.4.9 Review, support, emergency mirror

```sql
review_items (id uuid PK, queue text CHECK (queue IN ('identity','document','fraud','duplicate','correction','recovery')),
  subject_type text, subject_id uuid, borrower_id uuid NOT NULL, priority smallint DEFAULT 3, reason_codes text[] NOT NULL,
  status text CHECK (status IN ('open','assigned','awaiting_second','resolved')), assigned_to uuid, assigned_at,
  first_reviewer_id uuid, first_decision text, first_decided_at, first_note_enc bytea,
  second_reviewer_id uuid, second_decision text, second_decided_at, second_note_enc bytea,
  outcome text, sla_due_at, created_at, resolved_at,
  CHECK (second_reviewer_id IS NULL OR second_reviewer_id <> first_reviewer_id));
CREATE INDEX ON review_items (queue, status, priority, created_at);
CREATE UNIQUE INDEX review_one_open ON review_items (queue, subject_type, subject_id) WHERE status <> 'resolved';  -- no duplicate open items
review_actions (id uuid PK, review_item_id uuid FK, staff_id uuid, action text CHECK (action IN ('take','release','decide_first',
  'decide_second','escalate')), decision text, note_enc bytea, at timestamptz)                                   -- append-only
emergency_access_mirror (grant_id uuid PK, staff_id uuid, borrower_ids uuid[], activated_at, expires_at)
support_codes (id uuid PK, borrower_id uuid FK, code_hmac bytea UNIQUE, expires_at /*+10 min*/, used_at, created_at)
support_cases (id uuid PK, borrower_id uuid FK, staff_id uuid, opened_via text CHECK (opened_via IN ('support_code','complaint')),
  complaint_id uuid, status text CHECK (status IN ('open','closed')), opened_at, expires_at /*+8 h*/, closed_at)
```

#### 4.4.10 Self-service (rebuild, complaints, rights)

```sql
rebuild_plans (id uuid PK, borrower_id uuid FK, referral_id uuid NULL, origin text CHECK (origin IN ('referral','self')),
  duration_months smallint CHECK (duration_months IN (3,6)), focus_reasons text[], baseline_ceiling_id uuid,
  status text CHECK (status IN ('active','completed','abandoned')), started_at, target_review_on date, completed_at)
rebuild_tasks (id uuid PK, plan_id uuid FK, code text CHECK (code IN ('keep_qr_collection','monthly_checkin','update_obligations',
  'reduce_informal_debt','connect_bancoa','upload_statements','build_savings','check_essentials')),
  due_month text, status text CHECK (status IN ('pending','done','missed','not_applicable')), completed_at)
rebuild_checkins (id uuid PK, plan_id uuid FK, month text, notification_id uuid, answers jsonb /*booleans only*/, completed_at,
  UNIQUE (plan_id, month))
complaints (id uuid PK, tracking_no text UNIQUE, check_code_hmac bytea, borrower_id uuid NULL,
  channel text CHECK (channel IN ('web_public','web_app','whatsapp','in_person','phone')),
  category text CHECK (category IN ('consent_abuse','data_error','access_problem','fraud_scam','lender_conduct','privacy','service','other')),
  description_enc bytea /*ENC(s:support)*/, contact_phone_enc bytea, linked_consent_id uuid,
  status text CHECK (status IN ('pending_confirmation','received','in_progress','responded','closed','escalated')),
  priority smallint, received_at, ack_due_at, response_due_at, extended_until, extension_reason text,
  acknowledged_at, responded_at, closed_at, assigned_to uuid, resolution_enc bytea)
complaint_events (id uuid PK, complaint_id uuid FK, at, kind text CHECK (kind IN ('created','confirmed','acknowledged','note',
  'responded','extended','closed','escalated')), visible_to_borrower boolean, text_enc bytea, actor_type text, actor_id uuid)   -- append-only
whatsapp_inbound (id uuid PK, from_phone_bidx bytea, from_phone_enc bytea, text_enc bytea /*ENC(s:support)*/, received_at,
  provider_ref text, ticket_status text CHECK (ticket_status IN ('pending_login','confirmed','expired')), complaint_id uuid,
  expires_at /*+72 h*/)
data_exports (id uuid PK, borrower_id uuid FK, step_up_id uuid, token_hashes bytea[], created_at, expires_at /*+10 min*/, downloaded jsonb)
deletion_requests (id uuid PK, borrower_id uuid FK, step_up_id uuid, requested_at, scheduled_for /*+72 h*/,
  status text CHECK (status IN ('scheduled','cancelled','executing','done')), steps_done text[], executed_at, retained_summary jsonb)
retained_identities (borrower_id uuid PK, name_enc bytea /*ENC(s:retention)*/, ci_enc bytea /*ENC(s:retention)*/,
  kyc_summary jsonb /*{vendor, vendor_ref, verified_at}*/, retained_reason text NOT NULL DEFAULT 'asfi_written_authorization_archive',
  retain_until date, created_at)
```

### 4.5 Immutability and append-only enforcement

| Mechanism | Applies to |
|---|---|
| **No `UPDATE`/`DELETE`/`TRUNCATE` grant to any app role** | all append-only tables below |
| `BEFORE UPDATE OR DELETE … FOR EACH ROW EXECUTE FUNCTION forbid_mutation()` and `BEFORE TRUNCATE … FOR EACH STATEMENT …` (raise even for the owner/superuser) | `audit_events`, `consent_ledger`, `ledger_checkpoints`, `consent_receipts`, `document_forensics`, `lender_decisions`, `repayment_submissions`, `repayment_reports`, `review_actions`, `complaint_events`, `certificate_verifications`, `legal_text_versions`, `ceiling_param_sets`, `shock_periods`, `benchmarks`; control: `audit_events`, `ledger_checkpoints`, `launch_gate_evidence`, `incident_events` |
| Insert **only** through `SECURITY DEFINER` functions (no `INSERT` grant) + chain trigger `chain_link_check(<ledger>)` | `audit_events` (`audit_append`), `consent_ledger` (`consent_append_*`), `ledger_checkpoints` (`checkpoint_append`) |
| Column guard trigger `guard_columns(<mutable cols>)`: any other column changing ⇒ raise; status columns validated against an allowed-transition table | `documents` (mutable: `scan_*`, `forensics_status`, `parse_status`, `status`, `display_object_key`, `detected_issuer`, `period_*`, `account_ref_hmac`, `processed_at`, `review_item_id`, `unusable_reason`), `data_items` (`status`, `flags`, `round_trip_excluded_enc`), `obligations` (`status`, `flags`, `closed_at`; every column while `status='draft'`, for the resumable wizard), `identity_images` (`image_dek_wrapped`→NULL, `deleted_at`, `legal_hold`), `certificates` (`status`, `revoked_at`, `superseded_by`; `public_summary` only to `'{}'` together with `status='shredded'`), `consent_state` (only via `consent_project()`), `identity_checks` (decision columns only, while `status <> 'decided'`; `media_deleted_at` from NULL to a value at any time, set by `onboarding.kyc_purge_raw`) |
| Projection maintained by trigger only | `consent_state` (no write grants at all) |
| Object store: `put` refuses existing keys; `delete` refuses while `retainUntil > now` or `legalHold`; file chmod 0444; SHA-256 checked on every read | buckets `documents`, `certificates`, `audit-archive`, `exports`, `repayment-files`, `evidence` |

Value changes are expressed as **new rows** (`supersedes_id`) plus a status flip of the old row. History is never lost, and every value in use links to its evidence.

### 4.6 Grants and RLS policy matrix

Every table in both planes has `ENABLE` + `FORCE ROW LEVEL SECURITY`. No policy means no access. Notation:
- `own` = `borrower_id = app_borrower_id()`
- `lend(t)` = `lender_consent_covers(borrower_id, '<t>', tier) AND access_logged(borrower_id)`
- `lend*` = `lender_consent_active(borrower_id) AND access_logged(borrower_id)`
- `stf` = `staff_can_access(borrower_id) AND access_logged(borrower_id)` (a multi-borrower emergency or legal-order read calls `recordDataAccess` per borrower, which resets the `access_event_id` claim)
- `sys` = `true`
- `fn` = reachable only through the named SECURITY DEFINER function
- **Predicate column.** `own`, `stf`, `lend` and `lender_id = app_lender_id()` apply to the row's own `borrower_id` / `lender_id` (`id` on `borrowers`). A table without that column takes it from its parent through an `EXISTS (SELECT 1 FROM <parent> p WHERE p.id = <fk> AND <predicate on p>)`, generated from `policyMatrix.ts → parentOf`: `document_forensics`, `statement_parses` → `documents(document_id)`; `review_actions` → `review_items(review_item_id)`; `lender_decisions` → `loan_applications(application_id)` (both `lender_id` and `borrower_id`); `repayment_reports` → `loans(loan_id)` (borrower side); `complaint_events` → `complaints(complaint_id)`; `rebuild_tasks`, `rebuild_checkins` → `rebuild_plans(plan_id)`; `certificate_verifications` → `certificates(certificate_id)`. `duplicate_cases` uses `EXISTS (SELECT 1 FROM unnest(borrower_ids) b WHERE staff_can_access(b))`; `whatsapp_inbound` `own` = `from_phone_bidx` equals the caller's `borrowers.phone_bidx`.
- **U/D imply S.** PostgreSQL applies SELECT privileges and policies to `UPDATE`/`DELETE … WHERE`, so the generator adds the matching SELECT grant and policy to every U or D cell.

Grants: S select, I insert, U update, D delete.

| Table (BO-B) | app_auth | app_borrower | app_lender | app_staff | app_public | app_system |
|---|---|---|---|---|---|---|
| `borrowers` | S,I,U(status, onboarding_step) — no RLS predicate (pre-auth by `phone_bidx`) | S own; U(onboarding_step, updated_at) own | — | S `stf` (masked in app) | — | S,U sys |
| `borrower_identity` | — | S own; U(nit_enc) own (the optional NIT, self-reported, §12.7) | S `lend('identity')`, columns exclude `nit_enc` (never shared in v0) | S `stf` | — | S,I,U sys |
| `borrower_business` | — | S,I,U own | S `lend('business')` | S `stf` | — | S,U sys |
| `borrower_credentials` | S,I,U | — (PIN checks go through `app_auth` inside borrower requests via `PinService`) | — | — | — | S,U sys (recovery) |
| `borrower_devices`, `device_events`, `borrower_passkeys`, `borrower_sessions` | S,I,U (on `borrower_devices`, U never covers `device_hash`, `first_device`, `bound_at` or `consent_capable_at`) | S own; U(revoked_at, revoke_reason) own | — | S `stf` (devices only) | — | S,U,D sys |
| `auth_flows`, `otp_challenges`, `borrower_webauthn_challenges` | S,I,U | S,I,U own (step-up OTP) | — | — | — | S,D sys |
| `step_up_challenges` | S,U(status, pin_verified_at) | S,I own; U(status, otp_challenge_id, completed_at, used_at) own. Only `app_auth` (`PinService`) can write `pin_verified_at`, so the completed-proof CHECK shows the PIN step really ran | — | — | — | S,D sys |
| `pin_proofs` | S,I | S,U(used_at) own | — | — | — | S,D sys |
| `recovery_cases`, `phone_changes` | S,I,U | S,I own | I,S (attest via `recovery_attest()`) `fn` | S,U `fn` | — | S,U sys |
| `borrower_keys` | S (signup creates) ,I | S own | S `lend*` | S `stf` | — | S,U sys (shred) |
| `system_keys` | S | S | S | S | S | S,I,U |
| `identity_checks` | — | S own (result columns via view `my_identity_status`) | — | S,U(decision cols) `stf` | — | S,I,U sys |
| `identity_images` | — | I own (via upload consume) | **— (never)** | S `stf` | — | S,U sys |
| `duplicate_cases` | — | — | — | S,U `stf` | — | S,I,U sys |
| `upload_sessions` | — | S,I,U own | — | — | — | S,U,D sys |
| `documents` | — | S own; I own **WITH CHECK** `scan_status='pending' AND forensics_status='pending' AND parse_status='pending' AND status='processing'` | — (lenders never see documents in v0) | S `stf` | — | S,U sys |
| `document_forensics`, `statement_parses` | — | S own | — | S `stf` | — | S,I sys |
| `income_transactions` | — | — (never shown raw) | — | S `stf` | — | S,I,D sys |
| `data_items` | — | S own; I own **WITH CHECK** `created_by='borrower' AND source='self_report' AND tier='self_reported' AND evidence IS NULL`; U(status) own WHERE `created_by='borrower'` | S `lend(split_part(item_type,'.',1))` | S `stf` | — | S,I,U sys |
| `obligations` | — | S own; I,U own **WITH CHECK** `source='self_report' AND tier='self_reported'` | S `lend('obligations')` | S `stf` | — | S,I,U sys |
| `essentials` | — | S,I,U own (tier fixed by CHECK) | S `lend('essentials')` | S `stf` | — | S,U sys |
| `income_summaries` | — | S own | S `lend('income')` with tier rule: row visible iff every month's tier is covered (column `tier_mix` mapped: `verified`→`income:verified`; `self_reported_doc`→`income:self_reported`; `mixed`→ requires both) | S `stf` | — | S,I,U sys |
| `bancoa_pulls` | — | S own | — | S `stf` | — | S,I,U sys |
| `data_corrections` | — | S,I own | — | S,U `stf` | — | S,U sys |
| `fraud_flags` | — | — | — | S,U `stf` | — | S,I,U sys |
| `consent_drafts` | — | S,I,U own | — | — | — | S,U sys |
| `consent_requests` | — | S,U(claim cols) via `consent_request_claim()` `fn` | S,I,U WHERE `lender_id = app_lender_id()` (column grants exclude `target_borrower_id`, `claimed_by_borrower_id`); targeting goes through `consent_request_target(p_request_id, p_target jsonb)` `fn` (`{phone_bidx}`, `{share_code_hmac}` or the borrower id returned by `share_code_resolve()`): for a live borrower it sets `target_borrower_id`, and the `consent.request_created` handler (`app_system`, consent) then sends `CONSENT_REQUEST`; it returns nothing either way, so the officer never learns whether a phone has an account | — | — | S,U sys |
| `consent_ledger` | — | S own; append via `consent_append_grant()` / `consent_append_revoke()` `fn` | S WHERE `lender_id = app_lender_id()` (columns: consent_id, event_type, purpose, scopes, times); append via `consent_append_completed()` `fn` | S `stf` | — | S; append via `consent_append_system()` `fn` |
| `consent_state` | — | S own | S WHERE `lender_id = app_lender_id()` | S `stf` | — | S |
| `consent_receipts` | — | S own | — | — | — | S,I |
| `share_codes` | — | S,I,U own | resolve via `share_code_resolve()` `fn` | — | resolve via `public_verify_certificate()` `fn` | S,I,U (auto-issued certificates, §13.4) |
| `lender_applicant_ids` | — | — | S WHERE `lender_id = app_lender_id()` | — | — | S,I |
| `lender_access_tokens` | — | — | — (gateway uses `token_lookup()` `fn`, `token_issue()` `fn`) | — | — | S,U |
| `certificates` | — | S own; U(status, revoked_at) own **WITH CHECK** `status='revoked'` ("Anular constancia", §13.5) | S `lend('certificate')` (tier `signed`) | S `stf` | `fn` | S,I,U |
| `certificate_verifications` | — | S own (via join on certificate) | — | — | I via `fn` | S |
| `ceiling_results` | — | S own | S `lend('ceiling')` (tier `derived`) | S `stf` | — | S,I,U |
| `loan_applications` | — | S own (status columns only via view `my_applications`) | S; U(status, first_viewed_at, decided_at, assigned_user_id) WHERE `lender_id = app_lender_id()` | S `stf` | — | S,I,U (rows are inserted by the `consent.granted` handler, §24.2 lender) |
| `lender_decisions` (append-only) | — | S own (via view `my_applications`) | S,I through its application (`lender_id = app_lender_id()`); insert requires `lender_consent_active(borrower_id)` in WITH CHECK | S `stf` | — | S |
| `loans`, `referrals` | — | S own (via view `my_applications`) | S,I WHERE `lender_id = app_lender_id()` | S `stf` | — | S,U |
| `repayment_submissions`, `repayment_reports` | — | S own (reports via view `my_repayments`) | S,I WHERE `lender_id = app_lender_id()`; report insert WITH CHECK `reporting_authorized(loan_id)` | — | — | S |
| `review_items` | — | — | — | S,U WHERE `assigned_to = app_staff_id()` OR (`status='open'` AND `queue` ∈ reviewer's queues, columns limited to id/queue/priority/created_at for `take`) | — | S,I,U |
| `review_actions` (append-only) | — | — | — | S WHERE `staff_id = app_staff_id()`; I **WITH CHECK** `staff_id = app_staff_id()` AND the parent item is assigned to the caller | — | S,I |
| `support_codes` | — | I own | — | — (redeemed only through `support_code_redeem(p_code_hmac)` `fn`: requires `support_agent` in `staff_roles`, marks the code used and inserts the `support_cases` row; an unknown, used or expired code returns nothing) | — | S,D |
| `support_cases` | — | — | — | S,U WHERE `staff_id = app_staff_id()` | — | S,D |
| `emergency_access_mirror` | — | — | — | S WHERE `staff_id = app_staff_id()` | — | S,I,D |
| `audit_events` (+ view `borrower_access_log`) | — | S own via view (`subject_borrower_id = app_borrower_id() AND visible_to_borrower`) | — | S only if `'security_officer' = ANY(staff_roles)` | — | S |
| `notifications`, `short_links` | — | S own | — | — | — | S,I,U |
| `complaints` | — | S,I own; U(status→'received') own via `complaint_confirm()` | — | S,U WHERE assigned or role `support_agent`/`compliance_officer` (masked) | I via `complaint_public_create()`; S via `complaint_public_track()` `fn` | S,U |
| `complaint_events` (append-only) | — | S own (rows with `visible_to_borrower`); I own (through the complaint) | — | S,I through the complaint (assigned or role `support_agent`/`compliance_officer`) | I and S only inside the two public `fn`s | S,I |
| `whatsapp_inbound` | — | S own (phone match); confirmed via `complaint_confirm()` | — | S (role `support_agent`/`compliance_officer`) | — | S,I,U (insert under `selfservice.whatsapp_inbound`) |
| `rebuild_*` | — | S,U own | — | — | — | S,I,U |
| `data_exports`, `deletion_requests` | — | S,I,U own | — | — | — | S,U |
| `retained_identities` | — | — | — | S only `'compliance_officer'` + `access_logged(borrower_id)` | — | I |
| reference tables (`grantees`, `grantee_branches`, `gremios`, `signup_days`, `benchmarks`, `shock_periods`, `ceiling_param_sets`, `legal_text_versions`) | S | S | S | S | S | S (+I by seed; I,U on `grantees`, `grantee_branches`, `gremios` for the reference sync, `console.reference_sync`; `signup_days` I,U under `console.signup_days`; the four versioned tables are append-only) |
| `promoter_tickets` | — | U(link) own via `ticket_link()` `fn` | — | — | `promoter_ticket_list(promoter)` `fn` (returns ticket_no, status, date only) | S,I,U |
| `comprehension_checks` | — | I only (anonymous row; no SELECT) | — | — | — | S (aggregates for the metrics page) |
| `pilot_baselines`, `portal_exports` | — | — | S,I WHERE `lender_id = app_lender_id()` | — | — | S |
| `staff_device_markers` | S (lookup by `marker_hash`) | — | — | — | — | S,I,U (written at org login, §6.1) |
| `domain_events`, `webhook_outbox`, `rate_limit_buckets`, `idempotency_keys` | `fn` | `fn` | `fn` | `fn` | `fn` | S,I,U (+D on `rate_limit_buckets`, `idempotency_keys`) |
| `job_runs`, `event_consumers`, `schema_migrations` | — | — | — | S only for `system.view` roles (`engineer`, `security_officer`, `platform_admin`; no personal data) | — | S,I,U |
| `ledger_heads`, `ledger_checkpoints` (append-only) | — | — | — | — | — | S; written only inside `chain_link_check` / `audit_append` / `consent_append_*` / `checkpoint_append()` (`fn`) |

**Deletion executor grants.** For `selfservice.deletion_execute` and the modules' `erase` hooks (§10.13.3, §20.1), `app_system` additionally holds **D** on `borrower_identity`, `borrower_business`, `identity_checks`, `identity_images`, `data_items`, `obligations`, `essentials`, `income_summaries`, `bancoa_pulls`, `data_corrections`, `ceiling_results`, `consent_drafts`, `share_codes`, `rebuild_plans`, `rebuild_tasks`, `rebuild_checkins`, `data_exports`, `notifications`, `short_links`, `recovery_cases` and `phone_changes`. These cells are part of `policyMatrix.ts` like every other grant; no append-only table is among them.

**Outbox and infrastructure writes from request roles.** Request transactions (borrower revoke, lender decision, public complaint…) write their side effects in the **same** transaction, but never through table grants. They call these `SECURITY DEFINER` functions, which validate the row against the transaction's claims:

| Function | Writes | EXECUTE | Checks |
|---|---|---|---|
| `event_emit(p_name, p_payload)` | `domain_events` | all BO-B app roles | name matches `^[a-z_]+(\.[a-z_]+)+$`; payload ≤ 4 KiB |
| `notify_enqueue(p jsonb)` | `notifications` (+ `short_links`) | `app_auth`, `app_borrower`, `app_lender`, `app_staff`, `app_public`, `app_system` | `borrower_id` = `app_borrower_id()` for `app_borrower`; `target_path` CHECK; text guard backstop CHECK on `rendered_text` (§17.3) |
| `webhook_enqueue(p jsonb)` | `webhook_outbox` | `app_borrower`, `app_lender`, `app_system` | `event_type` ∈ the 4 types; `lender_id` and `consent_id` must match a `consent_state` row (of `app_borrower_id()` for borrowers) |
| `receipt_append(p jsonb)` | `consent_receipts` | `app_borrower`, `app_lender`, `app_system` | `ledger_seq` names a ledger row of the same consent (and, for `app_borrower`, of `app_borrower_id()`); the Ed25519 signature is produced by the app beforehand |
| `rate_take(p_key, p_capacity, p_refill_per_sec, p_cost)` | `rate_limit_buckets` | all BO-B app roles | returns `(allowed boolean, retry_after_s int)`; key prefix must match the role (`auth:`, `brw:`, `lnd:`, `stf:`, `pub:`) |
| `idem_lookup()` / `idem_store()` | `idempotency_keys` | `app_lender` | `api_client_id = app_uuid('actor_id')` |

Control plane (same generator, `db/migrations/control/0004_grants.sql`). Notation: `role(x)` = `x = ANY(string_to_array(app_claim('roles'), ','))`; `myorg` = `app_uuid('org_id')`; `me` = `app_uuid('org_user_id')`. Foundation services that act for an org user (`OrgAuthService`, `SettingsService`, `GatesService`, `AlertService`, WebAuthn login) check the permission in code and then write as `ctl_system`. Module code (console pages, lender-admin pages) runs as `ctl_org` with exactly these cells; the console also enforces the permission matrix (§15.1):

| Table (control) | `ctl_org` | Other roles |
|---|---|---|
| `orgs`, `lender_branches` | S own org (`id`/`org_id = myorg`) or any platform role; I,U (never `orgs.settings`) `role(platform_admin)` | `orgs.settings` only via `SettingsService.onApplied` (`ctl_system`) |
| `org_users` | S own row; `org_id = myorg` for `lender_admin`; all for `platform_admin`, `security_officer`, `compliance_officer` | writes: `OrgAuthService` (`ctl_system`) |
| `org_invites`, `org_sessions`, `webauthn_credentials`, `webauthn_challenges`, `org_notifications` | S own rows (`lender_admin`: invites and sessions of `myorg`) | writes: `OrgAuthService`, login, `enqueueOrg` (`ctl_system`); `ctl_public`: invite and challenge lookup via `fn` only |
| `api_clients`, `api_client_certs`, `api_client_keys` | S `role(platform_admin)`, `role(security_officer)`; S `org_id = myorg` for `lender_admin` (read-only page) | `ctl_gateway` S; writes only via `SettingsService.onApplied` |
| `settings_change_requests`, `runtime_settings` | S (requester, or a role allowed to approve that kind) | writes: `SettingsService` |
| `launch_gates`, `launch_gate_evidence` | S any platform role | writes: `GatesService` |
| `access_reviews` | S, U(status, completed_by, cosigned_by, completed_at) `role(security_officer)`, `role(compliance_officer)` | opened by `console.access_review_due` (`ctl_system`) |
| `access_review_items` | S,U(decision, decided_by, decided_at, note): `role(security_officer)` for API clients and platform/gremio users; `role(lender_admin)` for users whose `org_users.org_id = myorg` | created with the review |
| `emergency_access_grants` | S own (`requester_id = me`) or `role(security_officer)`; I `role(engineer)`/`role(security_officer)` WITH CHECK `requester_id = me AND status = 'requested'`; U(status, approver_id, decided_at, post_review_by, post_review_at, post_review_note) `role(security_officer)`; U(status, activated_at, expires_at, revoked_at) for the requester (activate/revoke own) | expiry by `console.emergency_expire` |
| `legal_requests`, `vendors` | S,I,U `role(compliance_officer)`; S `role(security_officer)` | — |
| `incidents`, `security_findings` / `incident_events` | S,I,U / S,I `role(security_officer)`; S `role(compliance_officer)` | — |
| `ops_metric_entries` | S (`metrics.view` roles); I `role(compliance_officer)`, `role(security_officer)` | — |
| `alerts` | S `role(security_officer)`, `role(compliance_officer)`; S for `lender_admin`/`risk_manager` when `subject->>'lender_id' = myorg` and `rule_code` is a portal-banner code (§16.7; those rules put `lender_id` in `subject`); U(status, acknowledged_by, closed_by, closed_at, note) `role(security_officer)` | raised by `AlertService` (`ctl_system`) |
| `audit_events` | S `role(security_officer)`; append via `audit_append()` (`fn`, every control role) | — |
| `api_nonces`, `rate_limit_buckets` | — | `ctl_gateway`: I,D `api_nonces`; S,I,U `rate_limit_buckets` |
| `alert_rule_state`, `job_runs`, `ledger_heads`, `ledger_checkpoints`, `schema_migrations`, `system_keys` | — | `ctl_system` (append-only tables never U/D) |

**One source for the matrix, plus a matrix test.** The matrix above is data in `src/platform/db/policyMatrix.ts`: table × role → privileges, column lists and predicate tag. `npm run db:gen-policies` (`tsx src/platform/db/genPolicies.ts`, Phase A only) generates the grant and policy migrations from it (`control/0004_grants.sql`, `bo-b/0028_grants.sql`, `bo-b/0029_policies.sql`; file list in §24.1). So the matrix and the SQL cannot drift, and the migration checksums pin the result. `test/foundation/policy-matrix.test.ts` checks five things:
1. For every table × role × privilege, `has_table_privilege` / `has_column_privilege` equals the matrix. Both directions: nothing missing, nothing extra. Module escape-hatch tables (`<key>_*`, §2.3 item 4) are not in `policyMatrix.ts`; item 5 checks them, and they must still pass items 2 and 3.
2. `relrowsecurity AND relforcerowsecurity` is set on every table of both planes.
3. No app role holds `UPDATE`, `DELETE` or `TRUNCATE` on any §4.5 append-only table, and `TRUNCATE` is revoked from app roles everywhere.
4. One behavioral probe per predicate tag. A lender holding consent A reads 0 rows of consent B's borrower. A reviewer without an assignment reads 0 rows. A borrower reads 0 rows of another borrower. A `lend` read without `access_logged()` reads 0 rows.
5. Module escape-hatch migrations pass the lint of §2.3 item 4.

### 4.7 Key SQL functions and triggers (normative sketches)

```sql
-- generic chain link check; TG_ARGV[0] = ledger name. SECURITY DEFINER so app roles never touch ledger_heads.
CREATE FUNCTION chain_link_check() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE h ledger_heads%ROWTYPE;
BEGIN
  SELECT * INTO h FROM ledger_heads WHERE ledger = TG_ARGV[0] FOR UPDATE;
  IF NEW.seq <> h.last_seq + 1 THEN RAISE EXCEPTION 'ledger %: bad seq', TG_ARGV[0] USING ERRCODE = 'P0001'; END IF;
  IF NEW.prev_hash <> h.head_hash THEN RAISE EXCEPTION 'ledger %: fork', TG_ARGV[0] USING ERRCODE = 'P0001'; END IF;
  IF NEW.record_hash <> sha256(NEW.prev_hash || sha256(NEW.payload_canonical)) THEN
    RAISE EXCEPTION 'ledger %: bad hash', TG_ARGV[0] USING ERRCODE = 'P0001'; END IF;
  UPDATE ledger_heads SET last_seq = NEW.seq, head_hash = NEW.record_hash, updated_at = now() WHERE ledger = TG_ARGV[0];
  RETURN NEW;
END $$;

-- audit append (EXECUTE to every app role). The app sends the event as jsonb AND its JCS bytes; the DB checks they agree.
CREATE FUNCTION audit_append(p_event jsonb, p_payload bytea) RETURNS TABLE (o_seq bigint, o_hash bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_seq bigint; v_prev bytea; v_hash bytea;
BEGIN
  IF convert_from(p_payload, 'UTF8')::jsonb <> p_event THEN RAISE EXCEPTION 'audit: payload/event mismatch'; END IF;
  SELECT last_seq + 1, head_hash INTO v_seq, v_prev FROM ledger_heads WHERE ledger = 'audit' FOR UPDATE;
  v_hash := sha256(v_prev || sha256(p_payload));
  INSERT INTO audit_events (seq, event_id, occurred_at, category, action, outcome, actor_type, actor_id, actor_org_id, actor_label,
     subject_borrower_id, consent_id, purpose_code, data_scopes, resource_type, resource_id, reason_code, request_id, ip_hmac,
     ua_family, visible_to_borrower, details, payload_canonical, prev_hash, record_hash)
  SELECT v_seq, (p_event->>'event_id')::uuid, (p_event->>'occurred_at')::timestamptz, … , p_payload, v_prev, v_hash;
  RETURN QUERY SELECT v_seq, v_hash;
END $$;

-- consent grant: EXECUTE granted ONLY to app_borrower (NN-8)
CREATE FUNCTION consent_append_grant(p_record jsonb, p_payload bytea) RETURNS TABLE (o_seq bigint, o_hash bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE su step_up_challenges%ROWTYPE; dev borrower_devices%ROWTYPE;
BEGIN
  IF app_claim('actor_type') IS DISTINCT FROM 'borrower' THEN RAISE EXCEPTION 'consent: only the borrower can grant'; END IF;
  IF (p_record->>'borrower_id')::uuid IS DISTINCT FROM app_borrower_id() THEN RAISE EXCEPTION 'consent: borrower mismatch'; END IF;
  SELECT * INTO su FROM step_up_challenges WHERE id = app_uuid('step_up_id') FOR UPDATE;
  IF su.id IS NULL OR su.borrower_id <> app_borrower_id() OR su.status <> 'completed'
     OR su.action <> CASE WHEN p_record->'purpose'->>'code' = 'bancoa_data_pull' THEN 'pull.authorize' ELSE 'consent.grant' END
     OR su.expires_at <= app_now() OR su.device_id <> app_uuid('device_id')
     OR encode(su.action_hash,'hex') <> p_record->>'draft_hash' THEN RAISE EXCEPTION 'consent: step-up invalid'; END IF;
  SELECT * INTO dev FROM borrower_devices WHERE id = app_uuid('device_id');
  -- consent capability is time-based; 'cooling_off' is only a display state (§6.1)
  IF dev.id IS NULL OR dev.borrower_id <> app_borrower_id() OR dev.status = 'revoked' OR dev.consent_capable_at > app_now() OR dev.staff_marked
     THEN RAISE EXCEPTION 'consent: device not allowed'; END IF;
  IF EXISTS (SELECT 1 FROM borrowers b WHERE b.id = app_borrower_id() AND (b.consent_hold_until > app_now() OR b.status <> 'active'))
     THEN RAISE EXCEPTION 'consent: account on hold'; END IF;
  -- CS1 (§7.17) needs other borrowers' rows, so it is checked here, not in app code (app_borrower sees only its own rows)
  IF EXISTS (SELECT 1 FROM device_events e WHERE e.device_hash = dev.device_hash AND e.event = 'consent_granted'
             AND e.borrower_id <> app_borrower_id() AND e.occurred_at > app_now() - interval '30 days')
     THEN RAISE EXCEPTION 'consent: device velocity'; END IF;
  INSERT INTO device_events (device_hash, borrower_id, event, occurred_at) VALUES (dev.device_hash, app_borrower_id(), 'consent_granted', app_now());
  -- one step-up per confirmation screen: the parent consumes it; a child (repayment_reporting / rebuild_referral) is accepted
  -- only in the same transaction, under the same step-up, after its parent's 'granted' record
  IF p_record->>'parent_consent_id' IS NULL THEN
    IF su.used_at IS NOT NULL THEN RAISE EXCEPTION 'consent: step-up already used'; END IF;
    UPDATE step_up_challenges SET used_at = app_now() WHERE id = su.id;
  ELSIF NOT EXISTS (SELECT 1 FROM consent_ledger l WHERE l.consent_id = (p_record->>'parent_consent_id')::uuid
        AND l.event_type = 'granted' AND l.borrower_id = app_borrower_id() AND l.recorded_at = now()   -- now() = tx start
        AND l.confirmation->>'step_up_id' = su.id::text) THEN RAISE EXCEPTION 'consent: child without parent'; END IF;
  RETURN QUERY SELECT * FROM consent_insert_internal(p_record, p_payload, 'granted');   -- seq/prev/hash like audit_append
END $$;
-- consent_append_revoke: app_borrower; requires claim pin_proof_id naming an unused, unexpired pin_proofs row of this
--   borrower+device with purpose 'consent.revoke' (marks it used) — PIN only, no OTP, no cooling-off restriction.
--   Exception (CS5 "Reportar abuso", §7.17): reason_code = 'abuse_report' needs only the valid session (no PIN), in the
--   same transaction as the abuse complaint — a safety action is never harder than a risky one.
-- consent_append_completed: app_lender; lender_id = app_lender_id(). A loan_evaluation consent needs a final (approved|rejected)
--   lender_decisions row on its application (reason 'final_decision'); a rebuild_referral child needs a referrals row created
--   in this transaction (reason 'referral_created').
-- consent_append_system: app_system; ('expired','expiry'), ('revoked', abuse_report|account_deletion|device_compromise), and for
--   children ('completed','loan_closed') and ('expired','no_loan') (§7.5).

-- projection (AFTER INSERT ON consent_ledger) — the only writer of consent_state
CREATE FUNCTION consent_project() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.event_type = 'granted' THEN
    INSERT INTO consent_state VALUES (NEW.consent_id, NEW.borrower_id, NEW.lender_id, NEW.direction, NEW.parent_consent_id,
      NEW.purpose_code, NEW.application_ref, NEW.scope_tokens, NEW.text_version, 'active', NEW.occurred_at, NEW.expires_at,
      NULL, NULL, NEW.seq, NEW.seq);
  ELSE
    UPDATE consent_state SET status = CASE NEW.event_type WHEN 'revoked' THEN 'revoked' WHEN 'expired' THEN 'expired' ELSE 'completed' END,
      ended_at = NEW.occurred_at, end_reason = NEW.reason_code, last_seq = NEW.seq
      WHERE consent_id = NEW.consent_id AND status = 'active';
    IF NOT FOUND THEN RAISE EXCEPTION 'consent % is not active', NEW.consent_id; END IF;
    UPDATE lender_access_tokens SET revoked_at = NEW.occurred_at WHERE consent_id = NEW.consent_id AND revoked_at IS NULL;
    -- children (repayment_reporting / rebuild_referral extras) are NOT ended by the parent's completion,
    -- but ARE ended by revocation/abuse/deletion of the parent:
    IF NEW.event_type = 'revoked' THEN
      PERFORM consent_end_children(NEW.consent_id, NEW.reason_code, NEW.occurred_at);
    END IF;
  END IF;
  RETURN NEW;
END $$;
```
Other triggers:
- `sod_check()` on control `org_users`: rejects role sets that violate §15.1 SoD.
- `review_two_person()` on `review_items`: adverse outcomes require two distinct reviewers with equal decisions.
- `data_items_doc_gate()`.
- `guard_columns()`.
- `forbid_mutation()`.
- `share_code_attempt()`: increments `bad_attempts`; ≥ 10 within 1 h ⇒ `locked_until = now + 1 h`.

### 4.8 Retention schedule (single source: `src/platform/config/retention.ts`; all values are §3.4 open decisions)

| Data | Default | Mechanism |
|---|---|---|
| Raw KYC images (CI, selfie, frames) | 90 days after the check (extended by legal hold / open complaint) | `onboarding.kyc_purge_raw`: destroy image DEK, delete object, set `deleted_at` |
| KYC result + vendor ref | life of account; then 10 y inside `retained_identities.kyc_summary` | deletion executor |
| Uploaded documents (WORM) | life of account (lock 10 y physically) | crypto-shred via borrower DEK on deletion |
| Income transactions | 24 months rolling | nightly purge |
| Data items, obligations, essentials, summaries, ceilings, certificates | life of account | deletion executor |
| Consent ledger, receipts, audit events, checkpoints | 10 years (ASFI bureau reference) | WORM archive; DB purge procedure needs two-person approval (post-MVP) |
| OTP challenges / auth flows | 24 h | `cleanup.ephemeral` |
| Sessions / challenges | 30 days after end | `cleanup.ephemeral` |
| Device events, IP HMACs | 90 days (IP HMAC key rotates daily → unlinkable after rotation) | nightly purge |
| Notifications (non-sensitive text) | 90 days (receipts are kept with the ledger) | nightly purge |
| Complaints | 5 years after closure; description shredded on account deletion | deletion executor + purge |
| Banco A raw pull response | 30 days (disputes), then `response_enc = NULL` | nightly |
| Backups | 35 days rolling; restore re-applies the deletion list (`deletion_requests` done) | backup job + restore procedure |

### 4.9 Spec §2.7 entity → table mapping

| Spec entity | Tables |
|---|---|
| Borrower | `borrowers` (+ `borrower_identity` for CI blind index + encrypted CI and name, `borrower_business` for gremio) |
| IdentityCheck | `identity_checks` (+ `identity_images` separate, auto-deleted) |
| DataItem | `data_items` (+ structured `obligations`, `essentials` carrying the same tier columns) |
| Document | `documents` (+ `document_forensics`, `statement_parses`) |
| Obligation | `obligations` |
| IncomeSummary | `income_summaries` (inputs hash + item ids ⇒ reproducible) |
| Certificate | `certificates` (+ `certificate_verifications`, `share_codes`) |
| Consent | `consent_ledger` (append-only, `prev_hash`) + `consent_state` projection |
| AccessEvent | `audit_events` (category `data_access`, view `borrower_access_log`) |
| Lender / LenderUser | control `orgs`, `org_users`, `webauthn_credentials` (MFA), `api_clients`, `api_client_certs` (mTLS) |
| LoanOutcome | `loan_applications`, `lender_decisions`, `loans`, `repayment_submissions`, `repayment_reports` |
| CeilingResult | `ceiling_results` |
| Complaint | `complaints`, `complaint_events` |

---

## 5. Cryptography & key management (§1.4 C, NN-2; ASVS L3 V6/V9)

### 5.1 Key hierarchy (per plane; nothing is shared between planes)

```
var/vault/                          (outside src/, gitignored; dir 0700, files 0600 — LocalKms refuses wider perms)
├── bo-b/
│   ├── kek.v1.key                  32 B  root KEK ("HSM-backed" in prod) — wraps borrower DEKs + system DEKs
│   ├── hmac.ci.v1.key              32 B  blind index: CI
│   ├── hmac.phone.v1.key           32 B  blind index: phone
│   ├── hmac.device.v1.key          32 B  device-binding secrets
│   ├── hmac.counterparty.v1.key    32 B  QR counterparties / own accounts (round-trip detection)
│   ├── hmac.codes.v1.key           32 B  OTP, share codes, request codes, support codes, tracking check codes
│   ├── hmac.ip.root.v1.key         32 B  HKDF root → daily IP key (unlinkable after rotation)
│   ├── hmac.session.v1.key         32 B  CSRF synchronizer tokens, form-render tokens, staff-device marker signatures (web listener)
│   ├── pepper.pin.v1.key           32 B  Argon2id secret
│   ├── ed25519.ledger.v1.pem/.pub        checkpoints + consent receipts
│   ├── ed25519.webhook.v1.pem/.pub       webhook signatures (published JWKS, kid "bo-b-wh-1")
│   └── pdf-signer.p12 + .pass            DEV ONLY "Perfil Alto DEV — firma NO certificada"
├── control/  kek.v1.key, hmac.codes.v1.key, hmac.ip.root.v1.key, ed25519.ledger.v1.pem, hmac.session.v1.key
└── backup/   backup-kek.v1.key     separate key for encrypted DB snapshots
var/certs/    dev-ca.{crt,key}, server-localhost.{crt,key}, client-bancoa-pilot.{crt,key}, client-perfilalto-webhooks.{crt,key},
              server-mock-bancoa.{crt,key}; test-only: rogue-ca + client-rogue, client-bancoa-expired
```

Envelope layers:
- **KEK** (vault) wraps **borrower DEK** (`borrower_keys`, 1 per borrower) and **system DEKs** (`system_keys`, 1 per purpose and version).
- The borrower DEK encrypts that borrower's fields directly. It also wraps that borrower's **per-object DEKs** (documents, images, certificates, display copies).
- Wrapping is AES-256-GCM. AAD is `"wrap|<plane>|<kind>|<owner-id>|<version>"`.
- **Crypto-shredding:** destroying a borrower DEK (`wrapped_dek := NULL`) makes every field and object of that borrower unreadable, including WORM copies. Destroying an image DEK makes one image unreadable.
- **Crypto-enforced deny-by-default:** to decrypt, the app must read `borrower_keys` **under the current role**. RLS grants that read to `app_lender` only for consented borrowers (`lend*`) and to `app_staff` only for assigned borrowers (`stf`).

### 5.2 KMS interface (`src/contracts/adapters.ts`)

```ts
export type KeyPurpose = 'borrower' | 'otp' | 'notify' | 'audit' | 'idem' | 'archive' | 'exports' | 'retention' | 'support' | 'staging' | 'object' | 'upload';
export type HmacKeyName = 'ci' | 'phone' | 'device' | 'counterparty' | 'codes' | 'ip' | 'session';
export type SigningKeyName = 'ledger' | 'webhook';
export interface Kms {
  readonly plane: PlaneId | 'control';
  generateDataKey(purpose: KeyPurpose, ctx: WrapContext): Promise<{ plaintext: Buffer; wrapped: Buffer; kekVersion: number }>;
  unwrap(wrapped: Buffer, ctx: WrapContext, kekVersion: number): Promise<Buffer>;
  rewrap(wrapped: Buffer, ctx: WrapContext, fromKekVersion: number): Promise<{ wrapped: Buffer; kekVersion: number }>;
  hmac(key: HmacKeyName, data: Uint8Array, opts?: { version?: number; day?: string }): Buffer;   // sync: keys cached in memory
  sign(key: SigningKeyName, data: Uint8Array): { signature: Buffer; keyId: string };
  verify(keyId: string, data: Uint8Array, signature: Uint8Array): boolean;
  publicJwks(): { keys: Array<{ kty: 'OKP'; crv: 'Ed25519'; x: string; kid: string; use: 'sig' }> };
  pinPepper(version?: number): { version: number; secret: Buffer };
}
export interface WrapContext { kind: 'borrower' | 'system' | 'object'; ownerId: string; version: number }
```

### 5.3 Ciphertext format (fields and objects), AAD binding

```
offset size  field
0      1     format = 0x01
1      1     alg    = 0x01 (AES-256-GCM)
2      16    key ref: borrower_id (ENC(b)) | system_keys.id (ENC(s:…)) | object id (objects)
18     2     key version (uint16 BE)
20     12    IV (random, crypto.randomBytes)
32     n+16  ciphertext ‖ GCM tag
AAD (fields)  = UTF-8 "pa1|<plane>|<table>|<column>|<row id>"
AAD (objects) = UTF-8 "pa1obj|<plane>|<bucket>|<object key>|<sha256 of plaintext, hex>"
```
- The row binding defeats ciphertext cut-and-paste between rows or columns. The key ref + version enable shredding and rotation without guessing.
- API: `crypto.seal(tx, { table, column, rowId, owner: { borrowerId } | { system: 'otp' } }, value: unknown)` → `Buffer` (JSON-serializes non-bytes), and `crypto.open(tx, ref, buf)` → value.
- Unwrapped DEKs are cached in an LRU (TTL 60 s, max 500 entries). Buffers are zero-filled on eviction. The cache key includes the plane and the DB role that fetched the wrapped key, so a lender-role cache entry is never reused by another role.
- Field plaintext max is 64 KiB. Objects max 8 MiB, encrypted in one GCM operation.

### 5.4 Blind indexes

`bidx = HMAC-SHA256(key[kind][version], normalize(value))` (32 bytes, full length). Normalization:
- **CI:** NFKC → uppercase → strip spaces, dots and hyphens → drop a trailing department code (`LP|SC|CB|OR|PT|TJ|CH|BE|PD`) → keep number + complement. `"1234567-1B LP"` → `"12345671B"`.
- **Phone:** must match `^\+591[67]\d{7}$` after removing spaces. Stored as E.164.
- **Device:** the raw 32-byte cookie secret.
- **Counterparty:** `issuer + ':' + (account id digits | normalized payer name)`.
- **IP:** `/24` (v4) or `/48` (v6) prefix, with the day key `HKDF(ip.root, 'ip|'+YYYY-MM-DD)`. It is used only for same-day velocity checks and is unlinkable across days.

Rotation adds `<col>_bidx_v2` columns. A re-index job decrypts and recomputes. Lookups query both versions until the cut-over. This is documented in `docs/security/key-management.md`, and its expected frequency is "rare, after incident".

### 5.5 PIN hashing (ASVS V2.4 L3)

- **Algorithm:** `crypto.argon2('argon2id', { message: utf8(pin), nonce: random16, parallelism: 1, tagLength: 32, memory: 65536 /*KiB = 64 MiB*/, passes: 3, secret: pepper(v), associatedData: borrowerId /*16 raw bytes*/ })`. This was measured at ≈ 26 ms on the dev machine. The `associatedData` binds the hash to its row, so a hash copied onto another borrower's credentials never verifies.
- **Never inside a transaction.** PGlite serializes transactions, so `PinService.verify` takes three steps:
  1. tx 1 **charges the attempt first**: `failed_count + 1`, refused while `locked_until > now`, and reads the hash.
  2. Argon2 runs on the libuv pool.
  3. tx 2 resets the counter and writes the `pin_proofs` row on success, or applies the lockout ladder on failure.

  Parallel guesses therefore can never exceed the ladder.
- **Stored form:** `$argon2id$v=19$m=65536,t=3,p=1$<salt b64>$<hash b64>` plus `pin_pepper_version`. The pepper never touches the DB.
- **Test profile:** `PIN_ARGON2_PROFILE=test` (m=8192, t=1) is allowed only when `LAUNCH_MODE≠pilot`.
- **PIN policy:** exactly 6 digits, entered on a numeric keypad. Rejected: all the same digit; ascending or descending runs (`123456`, `987654`); repeated pairs or triples (`121212`, `123123`); the last 6 digits of the phone; a 50-entry common-PIN list. Error copy: "Ese PIN es muy fácil de adivinar. Elige otro."
- Comparison uses `timingSafeEqual`. On login, the hash is recomputed with current params/pepper if they differ.

### 5.6 Signing keys

| Key | Alg | Use | Distribution |
|---|---|---|---|
| `ledger` (per plane) | Ed25519 | daily checkpoints of `audit` and `consent` ledgers; consent receipts | `.pub` in vault + `GET /.well-known/perfilalto-ledger-keys.json` on `web` |
| `webhook` (per plane) | Ed25519 | RFC 9421 signatures on webhooks | `GET /.well-known/jwks.json` on `api` (mTLS) + out of band to Banco A |
| `pdf-signer` | RSA-2048 PKCS#12 (dev self-signed) via `SignatureProvider` | certificate PDFs (PAdES-style embedded PKCS#7 via `@signpdf`) | certified signer in prod (§3.4) |
| lender `request_signing` / `report_signing` | Ed25519 (lender-held) | RFC 9421 request signatures; detached JWS (RFC 7797) on CSV reports | public keys registered in `api_client_keys` |
| TLS server/client | RSA-2048 (dev CA via node-forge) | listeners, webhook mTLS | `var/certs/` |

### 5.7 Tokens and codes

| Secret | Entropy | Stored as | TTL |
|---|---|---|---|
| Borrower/org session token | 256 bit | SHA-256 | idle/absolute §6 |
| Device secret (cookie) | 256 bit | HMAC(device) | 400 d cookie |
| Lender access token `cat_`/`rat_` | 256 bit | SHA-256 | 300 s (≤ consent expiry) |
| OTP | 6 digits | `codeHmac('otp:' + challengeId, code)` | 5 min (10 in contingency) |
| Assisted request code | 6 digits | `codeHmac('req', code)` | 15 min, 5 attempts per request, 10 per borrower per hour |
| Share code | 40 bit (8 Crockford, shown `XXXX-XXXX`) | `codeHmac('share:' + purpose, code)` | certificate life / 30 d |
| Support code | 6 digits | `codeHmac('support', code)` | 10 min, single use |
| Complaint check code | 4 Crockford chars | `codeHmac('complaint:' + trackingNo, code)` | life of complaint |
| Short link | 8 Crockford chars | plaintext (pointer to a login-protected page) | 30 d |

`codeHmac(purpose, code)` (`FieldCrypto`, §20.2) = `HMAC-SHA256(codes key, UTF-8(purpose + ':' + normalize(code)))`, where `normalize` uppercases, removes spaces and hyphens and maps `O→0`, `I/L→1`. It is the only way any module hashes a code, so the consent module (which issues share codes), outputs (`/verificar`) and lender (`/p/buscar`) always compute the same HMAC.

Randomness is always `crypto.randomBytes` / `crypto.randomInt`. Crockford alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`. Input is case-insensitive, with `O→0`, `I/L→1`.

### 5.8 Canonical serialization (JCS subset, `src/platform/crypto/jcs.ts`)

- RFC 8785 restricted to: objects (keys sorted by UTF-16 code units), arrays, strings (JCS escaping), **integers in the safe range**, booleans and `null`.
- Floats throw `NonCanonicalNumberError`, so money is centavos and ratios are strings like `"0.0474"`.
- Dates are RFC 3339 UTC with milliseconds (`2026-10-12T14:32:05.123Z`). Bytes are base64url strings.
- Used for: ledger payloads, audit payloads, step-up action hashes, consent draft hashes, receipts, checkpoints, ceiling inputs hash, certificate snapshot hash, webhook bodies.
- The test vectors include RFC 8785 examples restricted to the subset.

### 5.9 Rotation

| Key | Cadence | Procedure (`npm run keys:rotate -- --plane <p> --key <k>`) |
|---|---|---|
| KEK | yearly + after any incident | write `kek.v2.key` → job rewraps all `borrower_keys`/`system_keys` rows (no data re-encryption) → old KEK kept read-only 35 d (backup window) then destroyed; A22 alert if age > 365 d |
| System DEKs | yearly | new version for new writes; lazy re-encrypt job |
| Borrower DEK | on borrower-scoped incident | re-encrypt that borrower's rows/objects, destroy old version |
| HMAC/bidx keys | after incident only | dual-column re-index (§5.4) |
| PIN pepper | yearly | new version for new hashes; rehash on next login; old pepper retained until all hashes migrated or 12 months |
| Ed25519 ledger/webhook | yearly | new `kid`; old public keys stay published |
| TLS certs | 90 d prod, 1 y dev | lender client cert change via `settings_change_requests` (two-person) |

### 5.10 TLS configuration

- **`api` listener:** `https.createServer({ minVersion: 'TLSv1.2', ciphers: 'TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384', honorCipherOrder: true, requestCert: true, rejectUnauthorized: true, ca: [lenderCaBundle] })`. TLS 1.3 is negotiated by default (verified by spike). TLS 1.1, missing client certs and rogue-CA certs are rejected.
- **Web listeners in `staging`/`pilot`:** same `minVersion`. HTTP :80 only redirects. `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload` on every HTTPS response.
- **Dev:** plain HTTP on localhost. `npm run dev:https` serves all listeners with `server-localhost` for testing on a real phone (install `dev-ca.crt` on the phone; documented). In that mode HSTS is `max-age=300` without `includeSubDomains`/`preload`, so the developer's browser never pins `localhost` for other projects. The header is still always present on HTTPS responses.
- **Outbound webhooks:** client cert `client-perfilalto-webhooks`, verify the server against the configured lender CA, `minVersion: 'TLSv1.2'`, `servername` set.
- **Tests** (`test/foundation/tls.test.ts` and NN-2): protocol negotiated = `TLSv1.3`; a `maxVersion: 'TLSv1.1'` client fails; the HSTS header is present on HTTPS web responses.

### 5.11 Secrets handling

- No secret is in code, config files or env vars, except `VAULT_DIR` and `LAUNCH_MODE`. Dev passphrases live in the vault.
- **Boot refuses** (`src/platform/config/load.ts`, exit 78) when any of these holds:
  - a config or env value matches a key-material pattern (`-----BEGIN`, or ≥ 32-char base64/hex under a key named `*key*|*secret*|*pass*|*token*`);
  - `VAULT_DIR` lies inside `src/`, `content/`, `db/`, `static/`, `docs/` or `test/`;
  - vault permissions are wider than 0700/0600;
  - `LAUNCH_MODE=pilot` with `LocalKms`. A dev vault can never hold real-data keys; pilot needs the cloud KMS implementation of `Kms`.
- `npm run setup` writes `var/vault/README-DEV-ONLY.txt`, and every boot outside `pilot` logs a "SYNTHETIC DATA ONLY" banner.
- `tools/secrets-scan.ts` runs in `npm test` via `test/foundation/secrets-scan.test.ts`. It scans the repo minus `var/` and `node_modules/` for PEM headers, `PRIVATE KEY`, 32/64-byte base64 or hex literals assigned to identifiers matching `/key|secret|pepper|token/i`, and P12 magic bytes.
- Keys are loaded at boot into Buffers. They are never logged, never rendered by devtools, and `process.on('exit')` zero-fills them. Ops docs require `ulimit -c 0`.
- At rest:
  - PGlite files rely on OS full-disk encryption in dev (documented). Production uses managed Postgres with AES-256 at rest **plus** the field-level encryption above.
  - Every object is encrypted per object.
  - Backups are encrypted with the backup KEK (AES-256-GCM per file, AAD = plane + timestamp).

---

## 6. Authentication & sessions for every actor (§1.4 A, NN-4; ASVS L3 V2/V3)

### 6.1 Borrowers

**Factors:**
- Possession: the device-binding secret, plus the phone number for OTP.
- Knowledge: the 6-digit PIN.
- Optional inherence: a passkey with user verification.

**Flows** (pages owned by `onboarding`, primitives by foundation `src/platform/auth/borrower/`):

| Flow | Steps | Result |
|---|---|---|
| Signup | `/crear`: phone (+ optional promoter ticket / officer code) → bot guard → OTP (WhatsApp; SMS fallback after 30 s or on rejection) → `/crear/pin`: PIN + confirm | `borrowers` (status `onboarding`), credentials, borrower DEK, **first device `trusted` with `consent_capable_at = bound_at`**, session; continue at `onboarding_step` |
| Login, known device | `/entrar` shows "Entrar como ***01" (masked last two digits of each borrower bound to this device cookie) → PIN pad (or "Entrar con huella" if a passkey is registered on this device) | session (`auth_method='pin'|'passkey'`) |
| Login, new device | phone → OTP → PIN → device `cooling_off`, `consent_capable_at = now + 24 h` → `NEW_DEVICE_ALERT` to the phone + banner in other sessions ("¿No fuiste tú? Toca aquí") | session; consent and step-up blocked until `consent_capable_at` |
| Step-up | `requireStepUp(action, params)` → `/s/confirmar/:id` (foundation page): PIN, then OTP on the same screen → single-use proof bound to `SHA-256(JCS({action, params}))`, valid 10 min, same session+device | actions: `consent.grant`, `pull.authorize`, `phone.change`, `certificate.download`, `data.export`, `account.delete`, `pin.change`, `passkey.register` |
| Revoke | PIN only → `pin_proofs` (2 min, single use) → `consent_append_revoke` | allowed also on cooling-off devices (safety action) |
| "Pausar todo" when locked | if the account is PIN-locked (no session possible): OTP to the account phone (`otp_challenges.purpose='recovery'`) → `ConsentService.pauseAll` revokes all outbound consents via `consent_append_system` (`reason_code='device_compromise'`; the webhook still says `borrower_request`) | the safety action is never harder than the risky one (§1.4 A) |
| Recovery | (a) **In person:** officer (`/p/recuperacion`) or field agent (`/c/recuperacion`) checks the CI physically, types the CI number (blind-index match required) and the borrower's 6-digit recovery code shown on the borrower's new phone → borrower completes: OTP to the account phone **or** new phone + passive liveness 1:1 match against the enrolled face (vendor ref) + new PIN. (b) **Liveness only:** new CI front capture + **active** liveness; the extracted CI blind index must equal the account's, and the vendor face cluster must match | all old devices, sessions and passkeys revoked; new device `cooling_off` 24 h; `consent_hold_until = now + 24 h`; notifications to old and new numbers. **Never** via WhatsApp/support: no console route can reset a PIN (test asserts) |
| Phone change | step-up (PIN + OTP to the **current** phone) → OTP to the new phone → swap `phone_enc`/`phone_bidx` | `PHONE_CHANGED_OLD` to the old number, `consent_hold_until = now + 24 h`; lost old phone ⇒ recovery |
| Logout | `POST /salir` | session revoked; `Set-Cookie: __Host-pa_sid=; Max-Age=0`; `Clear-Site-Data: "cache", "storage"`; page "Cerraste sesión. En este teléfono no queda ningún dato tuyo." + optional **"Olvidar este teléfono"** (clears `__Host-pa_dev` and revokes the binding; for shared family phones) |

**Lockout** (per account, so distributed guessing does not help):

| Consecutive wrong PINs | Effect |
|---|---|
| 5 | lock 15 min (`lock_level` 1) |
| +3 | lock 1 h (level 2) |
| +3 | lock 24 h (level 3) + `ACCOUNT_LOCKED` |
| +3 | `requires_recovery = true` (in person or liveness) |

Also: 10 attempts per 15 min per device and 30 per IP-day-prefix, regardless of account. A successful login resets the counter and level. OTP limits: 5 attempts per challenge; 6 sends per phone per hour and 15 per day; 10 per device per hour; 30 per IP-day-prefix per hour; a global breaker at 500 per hour raises A09.

**Bot protection on signup** (`BotGuard`):
- Hidden honeypot field `sitio_web`.
- Signed form-render token (HMAC, ≥ 3 s and ≤ 2 h old).
- Bolivian mobile numbers only; this also defeats international SMS-pumping fraud.
- Per-device and per-IP-prefix velocity (A08), with ×4 thresholds while a `signup_days` row is `active` and the request carries a promoter ticket.
- Optional proof-of-work escalation (off by default).
- No third-party CAPTCHA: it adds weight, privacy risk and failures on low-end phones.

**Device binding mechanism:**
- On the first visit the server sets `__Host-pa_dev`: 32 random bytes, `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=34560000`. It is opaque and not personal data.
- `borrower_devices.device_hash = HMAC(device key, secret)`.
- A session is valid only with a matching device row (status `trusted` or `cooling_off`). Consent capability depends only on `consent_capable_at` (DB CHECK + `consent_append_grant`); `requireBorrower` flips a `cooling_off` row to `trusted` on the first request after that time, for display only. A cookie copied to another phone still needs the PIN. The session also records the UA family, and a UA-family change mid-session kills the session and raises A05-b.
- One device may be **consent-capable** for only one borrower. A second borrower binding the same device gets `cooling_off` + review item `fraud/consent_device_velocity` (shared family phone case). The reviewer can approve after an in-person check.

**Staff-device marker (NN-8, field lens):** after any successful partner/console login, the response redirects once through `GET <web-origin>/_marcar-equipo?t=<HMAC token, 60 s, single use>`. That sets `__Host-pa_staffdev` (signed, 30 d) on the **borrower origin**. Any borrower session on a device carrying the marker gets `staff_marked=true`. Consent and step-up are then refused, with the copy: "Este equipo es de un funcionario. Para tu seguridad, confirma desde tu propio teléfono."

**Passkeys** (where the phone supports them):
- Registration needs a step-up on a trusted device. Options: `{ authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' }, attestation: 'none' }`.
- The passkey is bound to the device row, and revoked with it.
- It is used **only for login on that device**. Consent, revoke and step-up always require the PIN (NN-8: "with their PIN").

**Borrower session cookie:** `__Host-pa_sid`: 256-bit token, `HttpOnly; Secure; SameSite=Lax; Path=/`. Idle 15 min, absolute 12 h. Rotated at login. Revoked on logout, PIN change, phone change, device revoke or recovery. `Lax` is deliberate: WhatsApp links must land on our pages with the device recognized. State changes are protected by CSRF tokens (§6.5).

### 6.2 Lender users, gremio promoters and staff (org users)

- **Enrollment by invitation only:**
  1. `lender_admin` invites users of their own org. `platform_admin` invites staff, promoters and lender admins (two-person approval for `platform_admin`, `security_officer` and `lender_admin` roles via `settings_change_requests`; alert A03).
  2. The invite email goes through `org_notifications`. The link `/invitacion/<token>` lasts 72 h and is single-use.
  3. The user confirms their name, accepts the acceptable-use policy, and registers a passkey: `residentKey:'required'`, `userVerification:'required'`, `attestation:'none'`, algorithms ES256 / EdDSA / RS256. A second passkey is strongly prompted.
  4. `mfa_enrolled_at` is set. The account becomes `active` only when a credential exists.
- **Login:** `/entrar` → "Entrar con llave de acceso" (discoverable credential, no username), verified with `@simplewebauthn/server`: `expectedOrigin` = the listener origin, `expectedRPID` = host, UV required. **No password or SMS path exists for org users**, so MFA coverage is 100% by construction (gate G08 auto-check: active users without an unrevoked credential = 0).
- **Sessions:**

  | App | Idle | Absolute | Cookie |
  |---|---|---|---|
  | partner | 15 min | 8 h | `__Host-pp_sid` (Strict) |
  | console | 10 min | 8 h | `__Host-cs_sid` (Strict) |
  | emergency (break-glass) | — | = grant expiry (≤ 2 h) | — |

  **Fresh assertion (≤ 5 min)** is required for: unmask, any second approval, export, break-glass approve/activate, settings changes, offboarding, and launch-gate approval.
- **Named accounts only:** unique email; promoters are individual accounts; the access review (§15.6) checks for shared use (concurrent sessions from different geos raise A06).
- **Same-day offboarding:** `orgAuth.offboard(userId, reason)` revokes all sessions, credentials and pending invites in one control-plane transaction, then the staff-device markers in one BO-B transaction (retried until done, §15.7); it sets the status and writes the audit event. `offboard_requested_at` (HR request) vs `offboarded_at` is reported; > 24 h raises A27.
- **SSO seam:** an `OrgIdentityProvider` interface for future Banco A OIDC federation. Federated users are accepted only if `amr` proves phishing-resistant MFA (`hwk`, or `swk` + `user verification`); otherwise rejected.

### 6.3 Lender API clients

- **Mutual TLS** with `tls_client_auth` (RFC 8705): the cert must chain to the lender CA, be within validity, and its `x5t#S256` (base64url SHA-256 of DER) must be an `active` row in `api_client_certs` for `client_id`.
- **OAuth 2.0 client credentials** at `/oauth/token`. Tokens are opaque, sender-constrained (`cnf.x5t#S256`), consent-bound (`authorization_details`, RFC 9396 style) and live 300 s, capped by consent expiry. There are no client secrets; FAPI 2.0 accepts mTLS client auth.
- **RFC 9421 request signatures** (Ed25519, registered keys), IP allowlist, per-client rate limits (§8).

### 6.4 Guards (foundation, `src/platform/auth/guards.ts`)

```ts
requireBorrower(): MiddlewareHandler<AppEnv>                      // sets c.var.borrower: BorrowerCtx; 302 → /entrar?next=<path>
requireConsentCapableDevice(): MiddlewareHandler<AppEnv>          // status≠revoked && consent_capable_at<=now && !staff_marked && !consent_hold
requireStepUp(action: StepUpAction, params: (c) => Promise<Record<string, unknown>>, summaryEs: (c) => Promise<string>): MiddlewareHandler<AppEnv>
                                                                  // no valid proof → redirect to /s/confirmar/:id; proof → c.var.stepUp
requireOrgUser(opts: { app: 'partner' | 'console'; anyRole?: OrgRole[]; permission?: Permission }): MiddlewareHandler<AppEnv>
requireFreshAssertion(maxAgeSec = 300): MiddlewareHandler<AppEnv> // re-prompts passkey
requireApiClient(): MiddlewareHandler<AppEnv>                     // mTLS + IP allowlist + signature; sets c.var.apiClient
```

### 6.5 CSRF strategy and cookie flags

| Origin | Cookies | CSRF defense |
|---|---|---|
| `web` | `__Host-pa_sid` (Lax), `__Host-pa_dev` (Lax, 400 d), `__Host-pa_flow` (Lax, 2 h, pre-auth), `__Host-pa_staffdev` (Lax, 30 d, signed) | (1) Synchronizer token = `HMAC(session.hmac key, sessionId‖'csrf')` (or flow id pre-auth) in hidden `_csrf` / header `X-CSRF-Token`, verified on every POST/PUT/PATCH/DELETE. (2) `Origin` must equal the listener origin when present; `Sec-Fetch-Site` must be `same-origin` or `none`. (3) GET never mutates. |
| `partner`, `console` | `__Host-pp_sid` / `__Host-cs_sid` (Strict) | same three layers |
| `api` | none | not applicable: no ambient credentials (mTLS + bearer + signature) |

All cookies are `HttpOnly; Secure; Path=/` with the `__Host-` prefix (no `Domain`). On localhost over HTTP, browsers accept `Secure` cookies for `localhost`, and the dev config keeps the same flags.

### 6.6 Role catalog

| Org kind | Roles |
|---|---|
| lender | `loan_officer`, `risk_manager`, `lender_admin` |
| gremio | `gremio_promoter` |
| platform | `verification_reviewer`, `support_agent`, `field_agent`, `engineer`, `security_officer`, `compliance_officer`, `platform_admin`; flag `security_owner` (the named security owner, §1.4 P) on exactly one `security_officer` |

---

## 7. Consent ledger — the core (§1.4 D, F4, F5, NN-1, NN-8)

### 7.1 Concepts

- A **consent** has a stable `consent_id` and a life made of ledger **events**: `granted` → (`revoked` | `expired` | `completed`). The current state is the projection `consent_state`, which only the trigger can write.
- **Direction:**
  - `outbound` = our data goes to a lender (`loan_evaluation`).
  - `inbound` = data comes in under the borrower's authorization: `bancoa_data_pull` (Banco A → us), `repayment_reporting` (lender → us about the loan), `rebuild_referral` (lender → us: rejection reasons).
- **Parent/child:** the optional extras chosen on the F4 screen (`repayment_reporting`, `rebuild_referral`) are **separate consents**. Each has its own ledger record, text version and receipt, with `parent_consent_id` = the evaluation consent. The borrower can revoke each separately.

### 7.2 Exact record (JCS payload stored in `consent_ledger.payload_canonical`; columns mirror it)

```json
{
  "v": 1,
  "record_id": "0192f6a4-…", "consent_id": "0192f6a4-…", "event_type": "granted", "direction": "outbound",
  "borrower_id": "0192f0aa-…",
  "lender": { "id": "0192e001-…", "code": "BANCOA", "display_name": "Banco A" },
  "parent_consent_id": null,
  "purpose": { "code": "loan_evaluation", "application_ref": "PA-2026-000123",
               "text_es": "Evaluar tu solicitud de crédito N° PA-2026-000123" },
  "scopes": ["ceiling:derived", "essentials:self_reported", "identity:verified", "income:verified", "obligations:self_reported"],
  "duration": { "days": 30, "one_application": true, "expires_at": "2026-11-11T14:32:05.123Z" },
  "text": { "kind": "consent_loan_evaluation", "version": "1.0.0", "sha256": "9c1f…" },
  "draft_hash": "5be0…",
  "confirmation": {
    "method": "pin+otp", "step_up_id": "0192f6a3-…", "otp_channel": "whatsapp", "session_id": "0192f6a0-…",
    "device": { "id": "0192f0ab-…", "first_device": true, "bound_at": "2026-10-01T15:02:11.000Z", "consent_capable_at": "2026-10-01T15:02:11.000Z" },
    "assisted": { "request_id": "0192f6a1-…", "mode": "assisted", "officer_user_id": "0192e0f1-…", "branch_id": "0192e0b1-…" },
    "ui": { "seconds_on_screen": 41, "audio_played": true }
  },
  "actor": { "type": "borrower", "id": "0192f0aa-…" },
  "reason_code": null,
  "occurred_at": "2026-10-12T14:32:05.123Z"
}
```
- `scopes` is sorted.
- `draft_hash` is the hex of the step-up `action_hash` = `SHA-256(JCS({action, params}))` (§5.8). For F4: `action = 'consent.grant'`, `params = {draft_id, lender_id, branch_id, request_id, purpose_code, application_ref, scopes (selected, sorted), extras, duration_days, one_application, texts: {<kind>: {version, sha256}}}`. For the Banco A pull (§7.15): `action = 'pull.authorize'`, `params = {lender_id, purpose_code, months: 12, duration_days: 180, texts}`. The consent module builds `params` once and passes the same object to `requireStepUp`, so the DB can compare the two hashes. Children carry their parent's `draft_hash` and step-up.
- Revocation, expiry and completion records carry the same identity fields (`consent_id`, `borrower_id`, `lender`, `purpose`), plus `actor` and `reason_code`: `borrower_request` | `abuse_report` | `account_deletion` | `device_compromise` | `expiry` | `final_decision` | `loan_closed` | `no_loan` | `referral_created`.
- On those records `confirmation` is `{ "method": "pin" }` (revoke), `{ "method": "system" }` or `{ "method": "lender_decision", "decision_id": "…" }`.

### 7.3 Canonical serialization and hash chain

```
payload_bytes   = UTF-8(JCS(record))                 -- §5.8
leaf            = SHA-256(payload_bytes)
record_hash[n]  = SHA-256(record_hash[n-1] ‖ leaf)   -- record_hash[0] = 32 × 0x00 (genesis, ledger_heads default)
```
- The DB function computes `seq`, `prev_hash` and `record_hash` under a row lock on `ledger_heads('consent')`. The trigger `chain_link_check('consent')` re-verifies: seq contiguity, `prev_hash = head`, `record_hash = sha256(prev ‖ sha256(payload))`.
- The function also checks that the jsonb columns equal the parsed payload. The same construction serves the `audit` ledger.
- **Independent verifier** (`tools/audit-verify.ts`, `npm run audit:verify [--plane BO-B] [--ledger consent|audit|all]`):
  1. Stream rows by `seq`; assert contiguity.
  2. Recompute `leaf` and `record_hash`; compare `prev_hash`.
  3. Parse the payload and compare it with the columns.
  4. For each `ledger_checkpoints` row: verify the Ed25519 signature with the published key (`kid`); check `last_seq` / `head_hash` against the row at that seq; check `prev_checkpoint_hash` continuity; and check that the WORM segment `audit-archive/<plane>/<ledger>/<date>.jsonl` has `sha256 = segment_sha256`.
  5. Exit 0 with a summary, or exit 1 naming the first failing seq and check.

### 7.4 Signed daily checkpoints

- **Signed payload:** `{ledger, plane, period_date, first_seq, last_seq, record_count, head_hash, segment_sha256, prev_checkpoint_hash, created_at, key_id}`, signed with Ed25519 `ledger`. A day with no records still gets a checkpoint, with an empty segment.
- **Stored in:**
  - `ledger_checkpoints`;
  - WORM `audit-archive/<plane>/<ledger>/checkpoints/<date>.json`;
  - published at `GET /.well-known/perfilalto-checkpoints/<plane>/<ledger>/<date>.json` on `web`. The checkpoint contains hashes only, so Banco A or auditors can fetch it daily as an **external witness**. To rewrite history undetectably, an attacker would then also need the witness's copy.

### 7.5 Status state machine

```
                    granted (borrower only; PIN+OTP step-up bound to draft hash; consent-capable own device)
   ∅ ────────────────────────────────────────────────────────────────────────────► active
   active ──revoked── borrower (PIN only) | system: abuse_report, account_deletion, device_compromise ─► revoked
   active ──expired── consent.expire job (expires_at ≤ now); reads ALSO check expires_at directly ──────► expired
   active ──completed─ final lender decision (approved|rejected) [loan_evaluation]; loan_closed / referral used [children] ─► completed
   revoked | expired | completed : terminal (consent_project() raises on any further event)
```
Effective for access ⇔ `status='active' AND expires_at > app_now()`. The expiry job only records the fact; enforcement never depends on it.

Children:
- `repayment_reporting`:
  - `expires_at` = grant + 5 years (cap).
  - System `completed` (`loan_closed`) 90 days after the linked loan is `paid_off`/`closed`.
  - System `expired` (`no_loan`) if the parent completes without an approved loan within 90 days.
- `rebuild_referral`:
  - `expires_at` = parent `expires_at` + 30 days.
  - `completed` when a referral is created.
- Revoking the parent revokes its children. Completing the parent does not.

### 7.6 Scope vocabulary (data type × tier) — `src/contracts/vocab.ts`

| Scope token | Data | Spanish line on the consent screen | Icon | Banco A default |
|---|---|---|---|---|
| `identity:verified` | full name, CI number + complement + expedition, KYC date | "Tus datos de identidad (nombre y número de carnet)" — *Verificado* | `id-card` | required |
| `income:verified` | monthly QR income, 6 months + summary (Banco A pull) | "Tus ingresos por QR de los últimos 6 meses" — *Verificado* | `qr` | required if available |
| `income:self_reported` | income from uploaded statements (document attached, passed checks) | "Tus ingresos de los extractos que subiste" — *Declarado, con documento* | `paperclip` | optional, on |
| `obligations:self_reported` | declared obligations incl. pasanaku (creditor labels are never shared) | "Las deudas que declaraste" — *Declarado por ti* | `people` | required |
| `obligations:verified` | Banco A loans from the pull | "Tus créditos en Banco A (datos del banco)" — *Verificado* | `bank` | optional, on |
| `essentials:self_reported` (+ benchmark comparison, tier `third_party`) | household size, rent/anticrético, food, school, transport, utilities, health | "Tus gastos de la casa" — *Declarado por ti* | `house` | required |
| `business:self_reported` | business type, gremio / market, years | "Tu tipo de negocio y tu mercado o gremio" — *Declarado por ti* | `store` | optional, on |
| `ceiling:derived` | affordability ceiling + reasons | "Tu cuota máxima segura (la calcula Perfil Alto)" — *Calculado* | `calculator` | required |
| `certificate:signed` | signed income certificate PDF | "Tu constancia de ingresos firmada" — *Firmado* | `file-check` | optional, off |
| child `repayments:report` | inbound: monthly loan status | "Autorizo a Banco A a contarnos cómo pago mi crédito, si me lo dan" | `chart` | optional, **off** |
| child `referral:create` | inbound: rejection reason codes | "Si no me aprueban, Banco A puede enviarme al plan «Mejorar mi perfil»" | `sprout` | optional, **off** |
| inbound `bancoa_pull:read` | QR + account history pulled from Banco A | separate screen (§7.15) | `bank` | — |

- **Required** items cannot be unticked. The alternative is to not share at all ("No quiero compartir").
- **Unavailable** items (e.g., no verified income for a non-Banco A client) appear greyed: "Todavía no tienes este dato".
- Tier labels everywhere: `verified` "Verificado"; `self_reported` "Declarado por ti" or "Declarado, con documento" (if `evidence`); `third_party` "Referencia externa"; `derived` "Calculado por Perfil Alto"; `signed` "Firmado digitalmente".

### 7.7 Purpose binding

- `purpose_code` comes from a closed set. `purpose_text_es` is rendered from a template plus `application_ref`. Both are inside the hashed record.
- Every API call must send `X-Purpose` and `X-Application-Ref`, and they must equal the token's consent; otherwise 403 `purpose_mismatch`.
- A token minted for consent A can never read an application under consent B, even for the same borrower.
- Portal actions assert the purpose for each action: decisions only under `loan_evaluation`; referral needs an active `rebuild_referral` child.

### 7.8 Default duration

`duration.days = 30` (config `consent.defaultDays`; CHECK ≤ 90) **and** `one_application = true`. Whichever comes first ends the consent: expiry at `granted_at + 30 d`, or `completed` on the first final decision (`approved` / `rejected`). `needs_info` keeps it active.

### 7.9 Consent tokens

Format and binding are in §8.2. In summary:
- Opaque `cat_<43 base64url>`, valid 300 s, never past the consent's `expires_at`.
- Bound to `api_client_id`, `lender_id`, `consent_id`, `scope_tokens ⊆ consent scopes`, `purpose_code`, `application_ref`, and the client certificate thumbprint (`cnf_x5t_s256`).
- Validation re-reads `consent_state` on **every** request (no cache), so revocation is effective on the next call.

### 7.10 Deny-by-default enforcement points

| # | Where | What is checked | Failure |
|---|---|---|---|
| E1 | API gateway `consentGuard` (foundation) | token exists, unexpired, not revoked; cert thumbprint = `cnf`; consent active ∧ unexpired; `X-Purpose`/`X-Application-Ref` match; route's required scopes ⊆ token scopes | 401 `invalid_token` / 403 `consent_*`, `scope_not_granted`, `purpose_mismatch` |
| E2 | API route registry | a route with `auth:'consent'|'reporting'` must declare `purpose` + `scopes`; anything else is a boot error | process does not start |
| E3 | Portal `withApplicationConsent(applicationId)` (foundation helper, used by `lender`) | org user is `loan_officer`/`risk_manager` of the consent's lender; officer branch scope; consent effective | 404 (no existence leak) |
| E4 | Database RLS (`app_lender`) | `lender_consent_covers(borrower, type, row tier)` + `access_logged()` on every personal-data table | zero rows |
| E5 | Decryption | `borrower_keys` readable by `app_lender` only under an effective consent | `KeyUnavailableError` |
| E6 | Scoped-data providers | only providers whose scope is in the consent are invoked | section absent |
| E7 | Webhooks | `profile.updated` only for effective consents whose scopes intersect the change | not enqueued |
| E8 | `consent.integrity_audit` job | no `data_access` event exists after the consent's `ended_at` | alert A12 (critical) |

### 7.11 Revocation (immediate, ≤ 3 taps, PIN only)

- **UX:**
  1. Home card "Banco A puede ver tus datos · Cancelar" (tap 1).
  2. `/s/mis-datos/consentimientos/:id/cancelar`: "¿Cancelar el permiso de Banco A?", with what stops and what happens. PIN pad, then "Sí, cancelar" (tap 2).
  3. Receipt (done).

  From Mis datos it is: Mis datos (1) → Cancelar (2) → Sí, cancelar (3).
- **One transaction (`app_borrower`):**
  1. Consume the `pin_proof`.
  2. `consent_append_revoke()`. Its effects (trigger): projection → `revoked`; `lender_access_tokens.revoked_at` set; children revoked.
  3. `webhook_outbox` `consent.revoked`.
  4. `consent_receipts` row (signed).
  5. `notifications` `CONSENT_REVOKED`.
  6. Audit event `consent.revoked`.

  After commit, the dispatcher is kicked.
- **Immediacy (measured, not assumed):** the next lender request after commit fails with 403 `consent_revoked`, because no layer caches consent state. The test `nn01` asserts it in the same event-loop turn and records `revocation_effect_ms` (commit → first denial), which must be < 50 ms. `consent.integrity_audit` proves it continuously in production.

### 7.12 Expiry

- `consent.expire` runs every minute. In one transaction **per consent** it appends `expired` (`actor.type='system'`, `reason_code='expiry'`) for rows with `status='active' AND expires_at <= app_now()`, enqueues `consent.expired`, a receipt and the `CONSENT_EXPIRED` notification.
- If the job is down, reads are still denied (read-time check), and the job catches up at boot.

### 7.13 Receipts

- One receipt for every `granted`, `revoked`, `expired` and `completed` event.
- **Receipt payload (JCS):** `{receipt_code, consent_id, ledger_seq, record_hash, event_type, borrower_id, lender, purpose, scopes, expires_at, occurred_at}`, signed Ed25519 `ledger`.
- **Borrower page:** `/s/mis-datos/recibos/:code`. It shows what was shared, with whom, for what and until when, and how to cancel; a button "Descargar comprobante" returns the signed JSON.
- **Notification:** WhatsApp/SMS with a short link (§17).
- **Access receipts:** each lender access is visible on the access log within the same transaction. Access notifications are coalesced per consent per 30 min: the first access is immediate, later ones within the window are batched.
- `npm run receipt:verify -- <file.json>` checks a receipt offline against the published key.

### 7.14 ASFI written-authorization archive export (§1.4 D)

- **Trigger:** console `/c/cumplimiento/archivo` (`compliance_officer`, fresh assertion, second approval by `security_officer`), or CLI `npm run consent:archive -- --from 2026-10-01 --to 2026-10-31` (requires a console approval id). Both only create and approve a `settings_change_requests` row of kind `consent.archive_export` (payload `{from, to}`); its `onApplied` handler kicks the job `consent.archive_export`, which builds the export as `app_system`, because staff roles cannot read the ledger and identities in bulk.
- **Output:** a WORM `exports/asfi/<from>_<to>/` folder, encrypted under system DEK `exports`:
  - `authorizations.jsonl`: one object per consent with all its events, plus the authorizing person's full name and CI. These are decrypted at export from `borrower_identity`, or from `retained_identities` for deleted accounts.
  - `texts/<kind>-<version>.md`: exact texts shown, with their sha256.
  - `receipts.jsonl`.
  - `chain-proof.json`: first/last seq, record hashes and the covering signed checkpoints.
  - `resumen.pdf`: counts by purpose and status.
  - `manifest.json`: file list + sha256 + Ed25519 signature.
- **Logging:** audit event `consent.archive.exported` (category `admin`) and an info alert to the security officer. Downloads are logged per file.

### 7.15 Banco A data-pull authorization (Ley 393 Art. 472)

- **Screen** (`consent` module, entered from `/s/perfil/ingresos/bancoa`). The text is kind `auth_bancoa_pull`, version `0.1.0`, with the banner **"BORRADOR — texto a co-redactar con el área legal de Banco A"**. It cannot be used in `pilot` until `approved_ref` is set.
  > **Autorizas a Banco A a enviarnos tu historial:**
  > - Tus cobros por QR de los últimos 12 meses
  > - Los datos de tu cuenta y tus créditos en Banco A
  >
  > **Para qué:** armar tu perfil verificado en Perfil Alto.
  > **Por cuánto tiempo:** 6 meses. Actualizamos una vez al mes.
  > Puedes cancelar cuando quieras en **Mis datos**.
  > [ Autorizar con mi PIN ]
- **Process:** step-up `pull.authorize` → inbound consent `bancoa_data_pull` (180 days) → `profile` enqueues the pull. The request to Banco A carries `authorization = { consent_id, text_version, text_sha256, granted_at, receipt: { payload, signature, key_id } }`. Banco A's compliance can verify the borrower's authorization by itself, using our published ledger key. This is the technical half of "co-draft so their compliance accepts it".
- **Revocation** stops monthly refreshes. Already-pulled months stay as Verified history unless the borrower deletes them.

### 7.16 Assisted-mode handshake (F4 "waiting for the client's confirmation"; §1.4 M)

```
Officer tablet (partner :3100)          Platform                                     Borrower's own phone (web :3000)
1 POST /p/solicitudes                    consent_requests: pending, 6-digit code,
  {mode, application_ref, items,         QR nonce, expires +15 min
   [phone | share code]}               ←303 /p/solicitudes/:id/espera
2 screen: QR + "482 913" + 15:00 timer
  polls GET /p/solicitudes/:id/estado  → {"status":"pending"}       (3 s, backoff to 10 s)
                                                                              3 scans QR → /s/solicitud/:id?n=<nonce>
                                                                                or types code at /s/compartir/codigo
                                                                                → must be logged in (PIN on own phone)
                                         consent_request_claim(): binds borrower+device;
                                         targeted requests: claimer must equal target
4 "Lo abrió J. M. (***01). ¿Es tu
   cliente?"  [Cancelar solicitud]
                                                                              5 consent screen (officer name + branch shown):
                                                                                "Ana P., de Banco A Agencia 16 de Julio,
                                                                                 te pide permiso para ver:" …
                                                                              6 [Confirmar con mi PIN] → /s/confirmar/:su
                                                                                PIN + OTP — on the borrower's phone
                                         consent_append_grant() (DB verifies step-up,
                                         device, borrower) → loan_applications row
                                         → webhook consent.granted → receipt
7 "Confirmado ✓" → /p/clientes/:applicationId
```
- **Decline:** "No quiero compartir" → `declined`. The officer sees "El cliente no aceptó." No reason is shown, to protect the borrower.
- **Expiry:** at 15 min → `expired`. Cancel: the officer at any time.
- **Security properties:**
  - The officer device never receives the PIN, the OTP, or any borrower data before the grant.
  - Confirmation happens only on a consent-capable device bound to the borrower, never staff-marked.
  - After the claim, the officer sees only a masked hint, so they can cancel if a stranger scanned the QR.
  - Code guessing is limited (5 per request, 10 per borrower per hour).
  - The officer cannot change the items after creation: the draft hash binds what the borrower saw.
  - Each transition is audited and appears in the borrower's access log: "Ana P. (Banco A) te pidió permiso el 12/10 a las 10:31".

### 7.17 Coercion signals and "Reportar abuso"

| Code | Signal | Effect |
|---|---|---|
| CS1 `consent_device_velocity` | the granting device already granted for another borrower within 30 days (checked inside `consent_append_grant`, which raises `consent: device velocity`) | grant **blocked** ("Este teléfono ya se usó para compartir datos de otra persona"); after the failed transaction the module raises the fraud flag + review (`FraudFlagService.raise` without tx) and alert A07 |
| CS2 staff-marked device | the borrower tries to consent on an officer/staff device | **blocked**, alert A29 |
| CS3 `rushed_consent` | `seconds_on_screen < 8` and no audio played | low-severity flag (non-blocking), aggregated per officer |
| CS4 `officer_pattern` | for one officer: ≥ 2 abuse reports in 30 d, **or** ≥ 30 % of their assisted consents revoked within 1 h of grant (min 5) | alert A18 to compliance; console contact with Banco A's lender admin |
| CS5 abuse report | button "Reportar abuso" (consent screen, assisted request page, receipt, consent detail) | **session only, no PIN** (safety action): immediate revoke (`abuse_report`, children too); fraud flag `coercion_report`; complaint `consent_abuse` with tracking no.; alert A17; the screen shows "Si estás en peligro, llama al 110." The lender's webhook says only `reason:"borrower_request"`, so a coercer is never tipped off |
| CS6 cooling-off attempts | ≥ 3 consent attempts from a cooling-off device | alert A30 |

### 7.18 Comprehension check (supports gate G04)

- **When:** after the first grant, or after a consent-text version change, an optional card "¿Entendiste? 3 preguntas".
- **Questions:**
  - "¿Con quién compartiste?" (Banco A / Mi familia / Nadie)
  - "¿Por cuánto tiempo?" (30 días o hasta que decidan / Para siempre / Un año)
  - "¿Cómo cancelas?" (En Mis datos / Llamando al banco / No se puede)
- Each answer gets immediate feedback, with the correct answer explained.
- **Storage:** anonymous, in `comprehension_checks` (text version, three booleans, audio used, Aymara audio used, mode, day only).
- **Use:** the console metrics page shows % correct per text version and mode. It is supporting evidence for G04; field sessions remain the gate.

---

## 8. Lender API v0 (§1.4 E, §2.8, FAPI 2.0 reference)

### 8.1 Conventions

- **Base URL** (dev) `https://localhost:8443`. The listener is HTTPS + mTLS on every path. All bodies are JSON UTF-8. Times are RFC 3339 UTC. Money is integer `*_centavos` (BOB).
- **Required headers on `/v0/*`:**
  - `Authorization: Bearer <token>`
  - `X-Purpose` (`loan_evaluation` | `repayment_reporting` | `rebuild_referral`)
  - `X-Application-Ref` (consent tokens)
  - `x-fapi-interaction-id` (UUID; echoed in the response)
  - `Content-Digest` (requests with a body)
  - `Signature-Input` + `Signature` (RFC 9421)
  - `Idempotency-Key` (every POST)
- Optional `X-Actor-Ref` (Banco A's internal user reference, ≤ 64 chars). It is logged and shown to the borrower as "Banco A (sistema)".
- **Route declaration** (foundation `src/platform/http/api-gateway/router.ts`). Deny-by-default holds by construction:
```ts
export interface ApiRouteDef {
  method: 'GET' | 'POST'; path: string;
  auth: 'consent' | 'reporting' | 'token_endpoint' | 'public_metadata';
  purpose?: PurposeCode;            // required for 'consent' | 'reporting'
  scopes?: ScopeToken[] | 'any-granted';
  dataAccess: boolean;              // true ⇒ ctx.recordAccess(scopesReturned) MUST run before provider reads (RLS enforces)
  idempotent?: boolean;             // POST ⇒ Idempotency-Key required
  handler: (ctx: ApiContext) => Promise<ApiResult>;
}
```

### 8.2 Obtaining a consent-bound token (`POST /oauth/token`, `auth: 'token_endpoint'`)

The lender learns the `consent_id` from the `consent.granted` webhook (or the portal). Request (`application/x-www-form-urlencoded`, over mTLS):
```
grant_type=client_credentials&client_id=bancoa-pilot
&authorization_details=[{"type":"perfilalto_consent","consent_id":"0192f6a4-…"}]
&scope=identity:verified income:verified          (optional; must be ⊆ consent scopes; default = all consent scopes)
```
Reporting token: `authorization_details=[{"type":"perfilalto_reporting"}]` (scope `repayments:report`). The consent is then resolved **per loan** at call time (§8.14).

Response `200`:
```json
{ "access_token": "cat_Q2l0eS1oYWxs…", "token_type": "Bearer", "expires_in": 300,
  "scope": "identity:verified income:verified",
  "authorization_details": [{ "type": "perfilalto_consent", "consent_id": "0192f6a4-…", "applicant_id": "apl_01J9Z3M5Q7R8S9T0V1W2X3Y4Z5",
     "application_ref": "PA-2026-000123", "purpose": "loan_evaluation", "consent_expires_at": "2026-11-11T14:32:05.123Z" }],
  "cnf": { "x5t#S256": "bwcK0esc3ACC3DB2Y5_lESsXE8o9ltc05O89jdN-dg2" } }
```
Errors (RFC 6749 shape + `code`):

| HTTP | `error` | When |
|---|---|---|
| 401 | `invalid_client` | cert missing, unregistered or revoked |
| 400 | `invalid_grant` | consent not found, not this lender's, not `active`, expired |
| 400 | `invalid_scope` | requested scope not in consent |
| 429 | `rate_limited` | limits below |

**TTL:** `min(api_clients.token_ttl_s (300), consent.expires_at − now)`. No refresh tokens.

### 8.3 Endpoints

| Method / path | auth · purpose · scopes | Purpose |
|---|---|---|
| `GET /v0/applicants/{ref}` (`ref` = share code `XXXX-XXXX` or `apl_…`) | consent · `loan_evaluation` · `any-granted` | profile sections, only for consented scopes, with tiers |
| `GET /v0/applicants/{id}/certificate` | consent · `loan_evaluation` · `certificate:signed` | signed PDF + metadata |
| `GET /v0/applicants/{id}/ceiling?term_months=12&annual_rate=0.18` | consent · `loan_evaluation` · `ceiling:derived` | ceiling + reasons |
| `POST /v0/applicants/{id}/decision` | consent · `loan_evaluation` · `any-granted` · idempotent | approved / rejected / needs_info + reason code |
| `POST /v0/loans/{loan_id}/repayments` | reporting · `repayment_reporting` · `repayments:report` · idempotent | monthly status incl. `reprogrammed_ds5630` |
| `POST /v0/referrals` | consent · `rebuild_referral` (child consent) · `referral:create` · idempotent | rejected → rebuild track |
| `GET /.well-known/jwks.json`, `GET /.well-known/oauth-authorization-server` | public_metadata (still mTLS) | webhook keys, token endpoint metadata |
| `GET /verificar/{certificate_id}?code=` (on **web**, public) | none; rate-limited | authenticity check only (§13.6) |

**`GET /v0/applicants/{ref}` → 200.** Every value object is `{ value, tier, evidence, source, verified_at?, flags[] }`. Keys for unconsented scopes are **absent**.
```json
{
  "applicant_id": "apl_01J9Z3M5Q7R8S9T0V1W2X3Y4Z5",
  "consent": { "id": "0192f6a4-…", "purpose": "loan_evaluation", "application_ref": "PA-2026-000123",
               "scopes": ["ceiling:derived","essentials:self_reported","identity:verified","income:verified","obligations:self_reported"],
               "expires_at": "2026-11-11T14:32:05.123Z" },
  "identity": { "full_name": { "value": "Juana Mamani Quispe", "tier": "verified", "evidence": null, "source": "kyc_vendor", "verified_at": "2026-10-01T15:10:00.000Z", "flags": [] },
                "ci": { "value": { "number": "9990012", "complement": null, "expedition": "LP" }, "tier": "verified", "evidence": null, "source": "kyc_vendor", "verified_at": "2026-10-01T15:10:00.000Z", "flags": [] } },
  "income": {
    "summary": { "median_centavos": 1340000, "best": { "month": "2026-09", "centavos": 1440000 }, "worst": { "month": "2026-02", "centavos": 1260000 },
                 "cv": "0.0474", "months_used": 6, "excluded_shock_months": ["2026-05","2026-06"], "tier_mix": "verified", "algo_version": "income-summary-v1" },
    "months": [ { "month": "2026-09", "centavos": 1440000, "tier": "verified", "evidence": null, "source": "bancoa_pull",
                  "verified_at": "2026-10-02T03:00:00.000Z", "shock_period": null, "flags": [] } ]
  },
  "obligations": [ { "kind": "pasanaku", "frequency": "weekly", "monthly_equivalent_centavos": 43333,
                     "details": { "group_size": 10, "contribution_centavos": 10000, "turn_received": false, "rounds_left": 6 },
                     "tier": "self_reported", "evidence": null, "source": "self_report", "flags": [] } ],
  "essentials": { "household_size": 4, "housing_mode": "rent",
                  "amounts_centavos": { "rent": 70000, "food": 140000, "school": 15000, "transport": 25000, "utilities": 18000, "health": 8000 },
                  "tier": "self_reported", "benchmark": { "version": "bo-b-2026-10", "tier": "third_party", "food": "ok", "transport": "ok", "utilities": "ok" } },
  "ceiling_available": true, "certificate_available": false,
  "data_quality": { "profile_flag": "none", "open_reviews": false },
  "generated_at": "2026-10-12T14:40:00.000Z"
}
```
- Never returned: phone, documents, images, transactions, creditor names, device data, any score.
- A share code that is unknown, or that does not belong to the consent's borrower, gets **404 `not_found`**, the same response for both, so share codes cannot be probed.

**`GET …/certificate` → 200:**
```json
{ "certificate_id": "CRT-7K2M9QXD3F", "version": 2, "issued_at": "…", "expires_at": "…", "status": "active",
  "snapshot_hash": "3f9a…", "pdf_sha256": "a81c…", "signature": { "format": "PKCS#7 detached (adbe.pkcs7.detached)",
  "signer": "Perfil Alto DEV — firma NO certificada", "certified": false }, "verify_url": "https://localhost:3000/verificar/CRT-7K2M9QXD3F",
  "pdf_base64": "JVBERi0xLjcK…" }
```
404 `no_active_certificate` when none exists. If the consent includes `certificate:signed`, the grant auto-issues one, so this is rare.

**`GET …/ceiling` → 200.** Here `max_installment_centavos` = Bs 940/month:
```json
{ "ceiling": { "max_installment_centavos": 94000, "amounts": [ { "term_months": 12, "annual_rate": "0.18", "max_amount_centavos": 1020000 } ],
  "reasons": [ { "code": "ESCENARIO_DE_CRISIS", "text_es": "Calculamos como si viniera una crisis dos veces peor que los bloqueos de 2026." },
               { "code": "MESES_BLOQUEO_EXCLUIDOS", "text_es": "No usamos mayo y junio de 2026 para tu ingreso normal. No te perjudican." },
               { "code": "COSTOS_NEGOCIO_TIPICOS", "text_es": "Usamos el costo típico de tu tipo de negocio, porque es mayor que el que declaraste.", "impact_centavos": 74000 },
               { "code": "AHORROS_AYUDAN", "text_es": "Tus ahorros para emergencias ayudan.", "impact_centavos": 5000 } ],
  "input_tiers": { "income": "verified", "essentials": "self_reported", "obligations": "self_reported", "savings": "self_reported" },
  "model_version": "ceiling-v0.1.0", "params_version": "bo-b-2026-10-01", "inputs_hash": "7d2e…", "computed_at": "…",
  "notice_es": "Esto no es un puntaje. La decisión es de la entidad." } }
```

**`POST …/decision`** body:
```json
{ "decision": "approved", "reason_code": "APR_STANDARD", "loan_id": "BCA-L-000981", "amount_centavos": 1000000,
  "term_months": 12, "installment_centavos": 92000, "note": null }
```
- `201 { "decision_id": "…", "recorded_at": "…", "application_status": "approved", "consent_status": "completed", "reporting_authorized": true }`.
- `approved` requires `loan_id`.
- `approved` / `rejected` append `completed` to the consent in the same transaction (`consent_append_completed`).
- `needs_info` keeps it active.
- Reason codes: §9.5.

**`POST /v0/loans/{loan_id}/repayments`** body:
```json
{ "period": "2026-10", "status": "late", "days_late": 12, "as_of": "2026-10-31", "correction": false }
```
- `status` ∈ `on_time | late | missed | reprogrammed_ds5630 | paid_off`.
- `202 { "report_id": "…", "accepted": true, "shock_period": null }`.
- 403 `reporting_not_authorized` (§8.14). 404 `loan_not_found`.
- 409 `period_already_reported`: same period with a different status and `correction=false`. Corrections append a row, and the latest wins.

**`POST /v0/referrals`** body:
```json
{ "applicant_id": "apl_…", "application_ref": "PA-2026-000123", "reason_codes": ["REJ_CAPACITY"] }
```
`201 { "referral_id": "…", "status": "active" }`. Without an effective `rebuild_referral` child consent: 403 `consent_required`.

### 8.4 Webhooks (signed; at-least-once; ordered per consent by `consent_seq`)

`POST <api_clients.webhook_url>`. We act as the TLS client with cert `perfilalto-webhooks`, and sign with RFC 9421 (§8.5).
```json
{ "id": "0192f6b0-…", "type": "consent.granted", "created_at": "2026-10-12T14:32:05.500Z", "plane": "BO-B", "consent_seq": 1,
  "data": { "consent_id": "0192f6a4-…", "applicant_id": "apl_…", "application_ref": "PA-2026-000123", "purpose": "loan_evaluation",
            "scopes": ["…"], "expires_at": "…", "branch_code": "16JUL", "origin": "assisted",
            "children": [ { "consent_id": "…", "purpose": "repayment_reporting" } ] } }
```

| Type | `data` |
|---|---|
| `consent.revoked` | `{consent_id, applicant_id, application_ref, revoked_at, reason: "borrower_request"}` (abuse reports are deliberately reported as `borrower_request`) |
| `consent.expired` | `{consent_id, applicant_id, application_ref, expired_at}` |
| `profile.updated` | `{consent_id, applicant_id, changed_scopes: ["income"], updated_at}`. Sent only while the consent is effective; debounced to 1 per 15 min |

Receivers dedupe by `id`. Retries: 1 m, 5 m, 15 m, 1 h, 6 h, 24 h ×3, then `dead` + alert A14. The receiver must reply 2xx within 10 s.

### 8.5 Request and webhook signing (RFC 9421 subset, Ed25519) — `src/platform/crypto/httpsig.ts`

- **Covered components:**
  - GET: `("@method" "@target-uri" "authorization" "x-purpose" "x-application-ref")`
  - POST: adds `"content-digest" "idempotency-key"`
  - Webhooks: `("@method" "@target-uri" "content-digest" "content-type" "x-perfilalto-event-id")`
- **Parameters:** `created` (Unix seconds), `keyid`, `alg="ed25519"`, `nonce` (16 random bytes, base64url).
- **Signature base** (LF-separated, exactly):
```
"@method": POST
"@target-uri": https://localhost:8443/v0/loans/BCA-L-000981/repayments
"authorization": Bearer rat_…
"x-purpose": repayment_reporting
"x-application-ref": -
"content-digest": sha-256=:X48E9qOokqqrvdts8nOJRJN3OWDUoyWxBf7kbu9DBPE=:
"idempotency-key": 5c0c8a3e-7a7e-4c38-9e4d-2b1f7f6a0d11
"@signature-params": ("@method" "@target-uri" "authorization" "x-purpose" "x-application-ref" "content-digest" "idempotency-key");created=1760279525;keyid="bancoa-req-2026";alg="ed25519";nonce="mDhd4f1oS5q2o3Zx8m4r2w"
```
- **Headers:** `Signature-Input: sig1=(…);created=…;keyid="…";alg="ed25519";nonce="…"` and `Signature: sig1=:<base64>:`. `Content-Digest: sha-256=:<base64 SHA-256 of body>:` (RFC 9530). Absent optional headers sign as `-`.
- **Verification**, in order (`signature_invalid` unless noted):
  1. Every required component is present.
  2. `|now − created| ≤ 300 s`, else `signature_expired`.
  3. `nonce` is unused for this client within 15 min (`api_nonces`), else `replay_detected`.
  4. `keyid` is an active `request_signing` key of **this** client.
  5. The Ed25519 signature verifies.
  6. `Content-Digest` matches the raw body.
- `@target-uri` uses the configured public base URL (not the `Host` header), which prevents host-header confusion.

### 8.6 IP allowlist

`api_clients.allowed_cidrs`, checked against the socket's remote address. `X-Forwarded-For` is never trusted unless `TRUST_PROXY_CIDRS` is set. Dev: `127.0.0.1/32`, `::1/128`. A violation returns 403 `ip_not_allowed` and an audit `security` event, and feeds A20.

### 8.7 Per-lender rate limits (token buckets; `ctl_gateway` + `rate_limit_buckets`)

| Bucket | Limit |
|---|---|
| `/oauth/token` per client | 30/min, burst 10 |
| `/v0` reads per client | 120/min, burst 30 (`api_clients.rate_limit_read_rpm`) |
| `/v0` writes per client | 60/min, burst 20 |
| reads per consent | 60/hour |
| auth failures per client (mTLS ok, token/signature failure) | 20 per 5 min ⇒ client blocked 15 min + A20 |

`429` carries `Retry-After`, `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`.

### 8.8 Idempotency keys

- Required on every POST (`Idempotency-Key`: 8–64 chars `[A-Za-z0-9-]`).
- Stored in `idempotency_keys` for 24 h with the request hash: `SHA-256(method ‖ path ‖ Content-Digest)`.
- Same key + same hash → replay the stored status/body (`Idempotent-Replayed: true`). Same key + different hash → 422 `idempotency_key_reuse`. Missing → 400 `idempotency_key_required`.

### 8.9 Versioning

- The path prefix `/v0` is the contract. Every response carries `API-Version: 0.1.0`.
- Additive changes bump the minor version. Breaking changes ship as `/v1` in parallel, and `/v0` responses carry `Deprecation` + `Sunset` (≥ 6 months).
- The OpenAPI 3.1 description lives in `docs/lender/lender-api-v0.yaml` (owned by `lender`). A contract test validates handler responses against it.

### 8.10 Error format (RFC 9457 `application/problem+json`)

```json
{ "type": "https://api.perfilalto.example/errors/consent_revoked", "title": "Consent revoked", "status": 403,
  "code": "consent_revoked", "detail": "The borrower revoked this consent.", "interaction_id": "4f5e…", "request_id": "req_01J9…" }
```
Codes:
- `invalid_request`, `invalid_client`, `invalid_token`, `token_expired`, `cert_mismatch`
- `consent_required`, `consent_revoked`, `consent_expired`, `consent_completed`, `scope_not_granted`, `purpose_mismatch`, `application_mismatch`
- `ip_not_allowed`, `signature_invalid`, `signature_expired`, `replay_detected`, `rate_limited`
- `idempotency_key_required`, `idempotency_key_reuse`
- `reporting_not_authorized`, `loan_not_found`, `period_already_reported`, `no_active_certificate`, `not_found`, `internal_error`

No stack traces and no internal ids beyond `request_id`.

### 8.11 Unusual-volume alert (10× rule)

`console.alert_rules` computes, per lender:
- `D` = distinct borrowers accessed today (`audit_events` category `data_access`, actor org = lender).
- `B` = median of the previous 14 days' daily `D`.
- Alert **A01 (high)** when `D > 10 × max(B, 2)` and `D ≥ 20`.
- Hourly early warning: distinct borrowers this hour > 10 × max(hourly median, 1) and ≥ 10.
- The alert surfaces in the console (security officer) and the SIEM, and emails the platform on-call. Consent-bound tokens already prevent scraping without consent; the alert catches misuse of real consents (e.g., officers mass-requesting).

### 8.12 Purpose on every call

- `X-Purpose` is mandatory on `/v0/*`. A mismatch with the token returns 403 `purpose_mismatch`.
- The purpose is stored on every audit event and shown to the borrower: "para evaluar tu solicitud de crédito".

### 8.13 Access-event logging

- **Every successful data response** first writes, **in the same transaction**: `audit_events` category `data_access`, action `lender.api.applicant.view` | `.certificate.download` | `.ceiling.view`, `actor_type='api_client'`, `actor_label='Banco A (sistema)'` (+ `X-Actor-Ref` in `details`), `consent_id`, `purpose_code`, the `data_scopes` actually returned, `request_id`, `visible_to_borrower=true`.
- RLS refuses reads until that event exists (`access_logged()`).
- **Writes** are logged as category `lender` and are visible to the borrower: "Banco A registró una decisión sobre tu solicitud".
- **Denied calls** are category `security` with outcome `denied`. Attempts after revocation or expiry are **visible** to the borrower: "Banco A intentó ver tus datos, pero tu permiso ya no estaba activo". Other denials stay internal.

### 8.14 Repayment acceptance rule (F7)

A report for `loan_id` L is accepted iff **all** of the following hold:
1. `loans(lender_id = client's lender, loan_ref = L)` exists (created by an `approved` decision).
2. `loans.reporting_consent_id` names a `repayment_reporting` consent with status `active` (effective).
3. The request signature (API) or detached JWS (CSV) verifies with an active `report_signing`/`request_signing` key.
4. `period` ≤ current month and ≥ the disbursement month.

Otherwise → 403 `reporting_not_authorized` or a per-row rejection. A period overlapping a `shock_periods` row gets `shock_period_code` so that it is read in context. `reprogrammed_ds5630` is stored as a **neutral** status (never "missed"/"late" in any aggregate; §14.8).

### 8.15 FAPI 2.0 Security Profile alignment

| FAPI 2.0 element | v0 implementation | Note |
|---|---|---|
| Sender-constrained access tokens | mTLS `cnf.x5t#S256` (RFC 8705) | — |
| Confidential client auth (mTLS / private_key_jwt) | `tls_client_auth` | — |
| TLS (BCP 195) | TLS 1.2 min, 1.3 preferred, AEAD suites | — |
| Authorization code + PAR + PKCE | **not applicable**: consent is captured in our app, on the borrower's own device (decoupled, CIBA-like) | documented deviation |
| Short-lived tokens, no bearer replay | 300 s, cert-bound, no refresh tokens | — |
| Rich authorization requests | `authorization_details` with `consent_id` | RFC 9396 style |
| Message signing | RFC 9421 requests + webhooks | responses unsigned in v0 |
| Metadata | `/.well-known/oauth-authorization-server` (issuer, token endpoint, `tls_client_certificate_bound_access_tokens: true`) | — |

---

## 9. Lender portal (partner listener; §1.4 E/G, F6, F7, F8)

### 9.1 Route map (constants in `src/contracts/routes.ts` → `ROUTES.partner.*`)

| Path | Method | Roles | Owner | Purpose |
|---|---|---|---|---|
| `/entrar`, `/invitacion/:token`, `/salir` | GET/POST | all org users | foundation | passkey login, enrollment, logout |
| `/p/inicio` | GET | loan_officer, risk_manager | lender | inbox: new consents for my branch, my pending requests, "Falta información" list; **no names in lists** (ref, date, scopes, status) |
| `/p/buscar` | GET/POST | loan_officer | lender | share-code lookup |
| `/p/solicitudes/nueva` | GET/POST | loan_officer | lender | create assisted/remote consent request |
| `/p/solicitudes/:id/espera` | GET | creator | lender | waiting screen (QR, code, timer, masked claimer hint) |
| `/p/solicitudes/:id/estado` | GET (JSON) | creator | lender | `{status, claimer_hint?, application_id?}` for polling |
| `/p/solicitudes/:id/cancelar` | POST | creator | lender | cancel |
| `/p/clientes/:applicationId` | GET | loan_officer (branch scope), risk_manager | lender | **one-page profile + certificate + ceiling + decision** |
| `/p/clientes/:applicationId/techo` | GET `?plazo=12&tasa=18` | same | lender | re-render ceiling amounts for term/rate (no JS) |
| `/p/clientes/:applicationId/constancia.pdf` | GET | same, needs `certificate:signed` | lender | signed PDF (`Content-Disposition: attachment`, logged) |
| `/p/clientes/:applicationId/decision` | POST | loan_officer | lender | record decision |
| `/p/clientes/:applicationId/referir` | POST | loan_officer | lender | referral to rebuild track |
| `/p/registro-asistido` | GET | loan_officer | lender | the officer's attribution QR (`officer_code`) + assisted-signup checklist; no borrower data |
| `/p/recuperacion` | GET/POST | loan_officer | **onboarding** | in-person recovery attestation (§6.1) |
| `/p/reportes/pagos` | GET/POST | risk_manager | lender | signed CSV upload + history |
| `/p/reportes/pagos/:submissionId` | GET | risk_manager | lender | per-row results |
| `/p/panel` | GET | risk_manager | lender | pilot dashboard |
| `/p/panel/exportar` | POST | risk_manager, only if exports enabled | lender | watermarked CSV |
| `/p/admin/usuarios` | GET/POST | lender_admin | lender | invite, roles, sessions ("Cerrar sesiones"), offboard |
| `/p/admin/configuracion` | GET/POST | lender_admin | lender | officer scope, export enablement *request*, baselines, webhook + API client info (read-only) |
| `/p/admin/revision-accesos` | GET/POST | lender_admin | lender | quarterly attestation of the lender's user list |
| `/g/inicio`, `/g/fichas`, `/g/fichas/nueva`, `/g/jornadas` | GET/POST | gremio_promoter | **onboarding** | promoter tickets + signup-day status, **no personal data** |

### 9.2 Role matrix (portal)

| Permission | loan_officer | risk_manager | lender_admin | gremio_promoter |
|---|---|---|---|---|
| See applicants who consented to **this institution**, within the consent's scope | ✓ (own branch + unassigned + own requests; `officer_scope='branch'` default; `'institution'` configurable) | ✓ (institution-wide, read-only) | ✗ | ✗ |
| Create consent requests (assisted/remote) | ✓ | ✗ | ✗ | ✗ |
| Record decisions / referrals | ✓ | ✗ | ✗ | ✗ |
| Pilot dashboard (aggregates only) | ✗ | ✓ | ✗ | ✗ |
| Upload signed repayment CSV | ✗ | ✓ | ✗ | ✗ |
| Export (only if enabled; watermarked) | ✗ (**never**: no bulk export) | ✓ | ✗ | ✗ |
| Manage lender users / sessions / offboarding | ✗ | ✗ | ✓ | ✗ |
| Request settings changes (exports, scope) | ✗ | ✗ | ✓ (needs platform approval) | ✗ |
| In-person recovery attestation | ✓ | ✗ | ✗ | ✗ |
| Promoter tickets + completion status | ✗ | ✗ | ✗ | ✓ (own gremio) |

Unconsented data is unreachable for every role: RLS E4 and decryption E5 apply.

### 9.3 Share-code lookup (`/p/buscar`)

1. The officer types `K7M2-9QXD` (case-insensitive; `O→0`, `I/L→1`). Limit: 20 lookups per officer per hour, 5 consecutive failures → 15 min cool-down.
2. `share_code_resolve()` (SECURITY DEFINER) returns the borrower **only to the server**:
   - If an effective consent to this lender exists → redirect to `/p/clientes/:applicationId`.
   - Otherwise → "Este cliente todavía no te dio permiso." with the button **[Pedir permiso]**. That creates a *remote* consent request targeted at the borrower. The borrower gets `CONSENT_REQUEST` ("Banco A te pide permiso… Entra a tu cuenta para decidir") and decides on their own phone. The officer's screen becomes the waiting screen.
3. Unknown code and "known but no consent" render the same page (no enumeration). Every lookup is audited.

### 9.4 Applicant page (`/p/clientes/:applicationId`) — decision in ≤ 2 minutes

One server-rendered page (≈ 25–35 KB gzipped, no JS needed). Every value has a tier badge.
```
┌ Solicitud PA-2026-000123 · Agencia 16 de Julio · permiso activo hasta 11/11/2026 · origen: asistido ─────────┐
│ IDENTIDAD  Juana Mamani Quispe · CI 9990012 LP            [✓ Verificado · 01/10/2026]                         │
│ NEGOCIO    Comida preparada · Gremio Demo Feria 16 de Julio · 6 años                [Declarado]               │
│ INGRESOS   Típico (mediana 6 m): Bs 13.400   Mejor: sep Bs 14.400   Peor: feb Bs 12.600   Variación: baja     │
│            [✓ Verificado · Banco A]  may–jun 2026 = meses de bloqueo (excluidos)  ▸ ver meses               │
│ DEUDAS     Pasanaku Bs 100/sem (10 pers., turno no recibido, 6 rondas) ≈ Bs 433/mes        [Declarado]        │
│            Proveedor Bs 300/mes                                                         [Declarado]           │
│ GASTOS     Hogar 4 pers. · alquiler Bs 700 · total Bs 2.760/mes  (referencias: ok)      [Declarado]           │
│ CUOTA MÁXIMA SEGURA  Bs 940/mes  → 12 meses: hasta Bs 10.200 (tasa 18%) [plazo ▾][tasa ▾][Recalcular]         │
│            Razones: crisis 2× bloqueo 2026 · meses de bloqueo excluidos · costo típico del negocio · ahorros   │
│            "No es un puntaje. La decisión es de Banco A."   modelo v0.1.0 · parámetros bo-b-2026-10-01        │
│ CONSTANCIA CRT-7K2M9QXD3F · vigente hasta 11/11/2026 · [Descargar PDF firmado]                                │
│ ALERTAS DE DATOS  ninguna                                                                                     │
├ DECISIÓN ────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ ( ) Aprobado   ( ) Rechazado   ( ) Falta información                                                          │
│ Motivo: [APR_REDUCED_AMOUNT ▾]  (sugerido: cuota pedida Bs 1.200 > cuota máxima segura)                      │
│ Si aprobado: N° de crédito [______] Monto [Bs ____] Plazo [12 ▾] Cuota [Bs ___]                              │
│ Nota (opcional, máx. 200, sin datos personales) [______________________]        [ Registrar decisión ]       │
└──────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```
- **Opening the page:**
  - writes **one** access event with all scopes shown;
  - sets `loan_applications.first_viewed_at` (first time);
  - `view_to_decision_ms` is stored with the decision.
- **Suggested reason** (pre-selected, editable):

  | Situation | Suggested code |
  |---|---|
  | ceiling = 0 | `REJ_CAPACITY` |
  | requested installment > ceiling | `APR_REDUCED_AMOUNT` |
  | data-quality flag | `NI_DOCUMENTS` |
  | income only `self_reported` and < 3 months | `NI_MORE_INCOME_MONTHS` |
- **Interaction budget:** 1 page load + ≤ 3 field interactions + 1 POST. The dashboard shows the median decision time against the 2-minute target (`test/e2e/lender-decision.test.ts` asserts ≤ 1 GET + 1 POST and a page ≤ 40 KB).

### 9.5 Decision reason codes (`src/contracts/vocab.ts → DECISION_REASONS`)

| Code | Decision | Label (es) | Rebuild tasks if referred |
|---|---|---|---|
| `APR_STANDARD` | approved | Aprobado según lo pedido | — |
| `APR_REDUCED_AMOUNT` | approved | Aprobado por un monto menor | — |
| `APR_WITH_GUARANTOR` | approved | Aprobado con garante | — |
| `REJ_CAPACITY` | rejected | Capacidad de pago insuficiente | keep_qr_collection, update_obligations, build_savings |
| `REJ_OVER_INDEBTED` | rejected | Muchas deudas actuales | reduce_informal_debt, update_obligations |
| `REJ_INCOME_UNVERIFIED` | rejected | Ingresos sin verificar | connect_bancoa, upload_statements |
| `REJ_IDENTITY` | rejected | Problema de identidad | — (support case) |
| `REJ_EXTERNAL_HISTORY` | rejected | Historial en otras fuentes de la entidad | keep_qr_collection, monthly_checkin |
| `REJ_POLICY` | rejected | Fuera de la política de la entidad | monthly_checkin |
| `REJ_OTHER` | rejected | Otro motivo | monthly_checkin |
| `NI_MORE_INCOME_MONTHS` | needs_info | Necesitamos más meses de ingresos | — |
| `NI_DOCUMENTS` | needs_info | Necesitamos documentos | — |
| `NI_GUARANTOR` | needs_info | Necesitamos un garante | — |
| `NI_VISIT` | needs_info | Necesitamos visitar el negocio | — |
| `NI_OTHER` | needs_info | Otro | — |

### 9.6 Assisted request and waiting screen

**`/p/solicitudes/nueva`:**
- Mode: "Asistido (el cliente está conmigo)" | "A distancia".
- N° de solicitud Banco A (required).
- Items: the Banco A template, with required items fixed and optional ones toggleable.
- Optional: client phone **or** share code. This targets the request so that only that borrower can claim it.
- Note shown on the officer's screen: **"El cliente confirma en SU teléfono, con SU PIN. Nunca pidas su PIN ni su código."**

**Waiting screen copy:**
- Header: "Esperando la confirmación del cliente…"
- Line: "Pídele que escanee este código con su teléfono o que escriba **482 913** en Perfil Alto → Compartir → Tengo un código."
- Timer: "Vence en 14:12".
- States, from polling `/estado` every 3 s, backing off to 10 s, with a `<meta refresh=10>` fallback inside `<noscript>`:
  - `claimed` → "Lo abrió J. M. (***01). ¿Es tu cliente? Si no, cancela."
  - `granted` → "Confirmado ✓" → auto-redirect.
  - `declined` → "El cliente no aceptó."
  - `expired` → "Venció. Puedes crear otra solicitud."

### 9.7 Pilot dashboard (`/p/panel`, risk_manager) — aggregates only

- **Applications:** by status, and by origin (borrower-initiated / assisted / remote).
- **Approvals:** approval rate profiled vs. the Banco A baseline (`pilot_baselines`).
- **Decision time:** median and p90 vs. the 2-minute target.
- **Repayment status** of pilot loans this month: on time / late / missed / **reprogrammed DS 5630 (neutral grey, never counted as late)** / paid off.
- **Reporting coverage:** % of active loans reported for last month (target ≥ 95 %, red below; A28 + banner on days 5 and 10).
- **Rebuild:** referrals → active plans → reapplied → approved.
- **Small-cell suppression:** any cell < 5 shows "<5". No row-level personal data.

### 9.8 Exports (off by default, watermarked)

- `orgs.settings.exports_enabled=false`. Enabling it takes:
  1. A lender_admin request (`settings_change_requests` kind `lender.exports_enabled`).
  2. Approval by a platform `security_officer`.
  3. Fresh assertions for both.
- Only export kind in v0: `pilot_applications_csv`. Rows: `application_ref, applicant_id, origin, decision, reason_code, decided_on, loan_status_last_month`. **No names, CI or amounts.** Max 1 000 rows; 3 exports per user per day (A02 beyond).
- **Watermark:**
  - first line `# CONFIDENCIAL · Exportado por <email> (<lender>) el <ts> · ID <watermark_id> · Uso solo para el piloto`;
  - an `export_id` column on every row;
  - `portal_exports` row + audit event;
  - the file's SHA-256 is recorded, so a leaked file can be attributed.

### 9.9 Signed CSV repayment upload (`/p/reportes/pagos`)

- **CSV** (UTF-8, `,`, header required, ≤ 5 000 rows, ≤ 1 MB):
  ```
  loan_id,period,status,days_late
  BCA-L-000981,2026-10,on_time,
  BCA-L-000982,2026-10,reprogrammed_ds5630,
  ```
- **Signature:** a detached JWS (RFC 7515 + RFC 7797 unencoded payload). Header `{"alg":"EdDSA","kid":"bancoa-rep-2026","b64":false,"crit":["b64"]}`. Signing input = `ASCII(b64url(header)) ‖ "." ‖ CSV bytes`. File `<name>.csv.jws` (compact `header..signature`). `npm run lender -- sign-csv file.csv` produces it.
- **Processing:**
  0. Store the CSV and its `.jws` byte-exact in WORM `repayment-files/<lender>/<sha256>` (a `put` on an existing key means the file was already received) before any parsing, so every accepted or rejected report can be re-verified later.
  1. Verify the JWS with an active `report_signing` key of this lender. Failure rejects the whole file: "La firma no es válida. Pide a sistemas que firme el archivo otra vez."
  2. File SHA-256 already submitted → "Este archivo ya fue enviado."
  3. Per-row validation and §8.14 → accepted or rejected with a reason (`loan_not_found`, `reporting_not_authorized`, `invalid_status`, `days_late_required`, `period_out_of_range`, `duplicate_row`).
  4. Results page with counts + downloadable rejection list (loan ids only).

### 9.10 Referral to the rebuild track

On a `rejected` application, the button **"Enviar al plan «Mejorar mi perfil»"** is enabled only if an effective `rebuild_referral` child consent exists. Otherwise it is disabled, with the text "El cliente no autorizó la referencia. Puede unirse solo desde su app". It creates `referrals` with the decision's reason code(s). `selfservice` turns it into a plan and notifies the borrower (`REFERRAL_OFFER`).

### 9.11 Portal security notes (field devices, §1.4 M)

- `Cache-Control: no-store` on every `/p/*` and `/g/*` response. No service worker on the partner origin. No client storage.
- Idle 15 min; `Clear-Site-Data: "cache", "storage"` on logout and on idle expiry.
- The lender admin can kill a user's sessions on all devices.
- Optional `PARTNER_REQUIRE_DEVICE_CERT=true` makes the partner listener request an MDM-issued device certificate (mTLS) for `loan_officer` logins. It is off in dev and documented in `docs/field/officer-device-policy.md`.

---

## 10. Borrower web app (web listener; F1–F5, F8, F10, §2.6)

### 10.1 Route map (`ROUTES.web.*`)

Public (no login; `app_public` where DB is touched):

| Path | Owner | Page |
|---|---|---|
| `/` | selfservice | Inicio — one sentence + "Crear mi perfil" |
| `/como-funciona` | selfservice | 3 steps with inline-SVG pictures + data tiers explained |
| `/seguridad` | selfservice | Seguridad y privacidad — plain promises |
| `/entidades` | selfservice | Para entidades financieras — pilot, API overview, security posture |
| `/verificar`, `/verificar/:certificateId` (`?code=`) | outputs | Verificar constancia |
| `/ayuda` | selfservice | FAQ + **scam warning** |
| `/reclamos`, `/reclamos/seguimiento` | selfservice | complaint form + public tracking (tracking no. + 4-char check code) |
| `/legal`, `/legal/:kind`, `/legal/:kind/:version` | selfservice | terms, privacy, consent texts; versioned with change history |
| `/offline` | foundation | offline page (cached by the SW) |
| `/r/:code` | foundation | short link → login → target |
| `/.well-known/perfilalto-checkpoints/…`, `/.well-known/perfilalto-ledger-keys.json` | foundation | public ledger witnesses |
| `/manifest.webmanifest`, `/sw.js`, `/static/**` | foundation | PWA + assets |
| `/hooks/whatsapp` (selfservice), `/hooks/mensajes` (foundation) | selfservice / foundation | messaging-provider webhooks, provider-signed: inbound WhatsApp (§17.7) and delivery receipts |

Auth (pre-session):

| Path | Owner | Page |
|---|---|---|
| `/crear`, `/crear/codigo`, `/crear/pin` | onboarding | signup |
| `/entrar`, `/entrar/codigo`, `/entrar/pin`, `/entrar/huella`, `/entrar/pausar` | onboarding | login (known / new device / passkey) + "Pausar todo" on a locked account (§6.1) |
| `/recuperar`, `/recuperar/codigo`, `/recuperar/verificacion`, `/recuperar/pin` | onboarding | recovery (in-person code or liveness) |
| `/salir` (POST) | foundation | logout (+ "Olvidar este teléfono") |
| `/_marcar-equipo` | foundation | staff-device marker |

Logged-in (`/s/…`, `requireBorrower`):

| Path | Owner | Page |
|---|---|---|
| `/s/inicio` | selfservice | home: next step, cards (§10.2) |
| `/s/registro/ci-frente`, `/s/registro/ci-reverso`, `/s/registro/selfie`, `/s/registro/prueba-de-vida`, `/s/registro/verificando`, `/s/registro/estado` (poll JSON `{status, next}`), `/s/registro/resultado`, `/s/registro/datos` | onboarding | F1 identity + basic info |
| `/s/perfil` | profile | profile overview with tiers |
| `/s/perfil/ingresos`, `/s/perfil/ingresos/bancoa`, `/s/perfil/ingresos/subir`, `/s/perfil/ingresos/documentos/:id`, `/s/perfil/ingresos/resumen` | profile (+documents for upload/status) | F2 income |
| `/s/perfil/deudas`, `/s/perfil/deudas/nueva?tipo=…`, `/s/perfil/deudas/:id` | profile | obligations |
| `/s/perfil/gastos`, `/s/perfil/negocio`, `/s/perfil/ahorros` | profile | essentials, business costs, savings |
| `/s/perfil/corregir/:target/:id` | profile | correct (self-reported) or flag (verified) |
| `/s/techo` | outputs | Mi cuota máxima segura |
| `/s/constancia`, `/s/constancia/:id`, `/s/constancia/:id/compartir`, `/s/constancia/:id/descargar` (step-up), `/s/constancia/:id/anular` | outputs | F3 |
| `/s/compartir`, `/s/compartir/revisar/:draftId`, `/s/compartir/codigo`, `/s/compartir/bancoa`, `/s/solicitud/:requestId`, `/s/compartir/listo/:receiptCode`, `/s/compartir/abuso` | consent | F4 (+ the Banco A pull authorization screen, §7.15) |
| `/s/confirmar/:challengeId` | foundation | shared step-up page (PIN + OTP) |
| `/s/mis-datos` | selfservice | F5 hub |
| `/s/mis-datos/consentimientos`, `/s/mis-datos/consentimientos/:id`, `/s/mis-datos/consentimientos/:id/cancelar` | consent | permissions list / detail / revoke (PIN) |
| `/s/mis-datos/recibos/:code` | consent | receipt |
| `/s/mis-datos/accesos`, `/s/mis-datos/accesos/nuevos?despues=<seq>` (JSON feed for `poll.js`) | selfservice | access log, near-real-time |
| `/s/mis-datos/descargar` (step-up), `/s/mis-datos/descargar/:token` | selfservice | download JSON + PDF (two single-use tokens) |
| `/s/mis-datos/borrar` (step-up) | selfservice | delete account (72 h grace, cancel with PIN) |
| `/s/mis-datos/telefonos` | selfservice | devices: list / revoke / passkey register |
| `/s/mis-datos/numero` (step-up) | selfservice | change phone |
| `/s/mis-datos/pin` (step-up) | selfservice | change PIN |
| `/s/avisos` | selfservice | in-app copies of every WhatsApp/SMS notice |
| `/s/mejorar`, `/s/mejorar/unirme`, `/s/mejorar/revision/:month` | selfservice | F8 rebuild track |
| `/s/reclamos`, `/s/reclamos/nuevo`, `/s/reclamos/:trackingNo`, `/s/reclamos/confirmar/:ticketId` | selfservice | F10 |
| `/s/ayuda/soporte` | selfservice (code from console contract) | "Hablar con soporte" → 6-digit support code |
| `/s/subidas`, `/s/subidas/:id`, `/s/subidas/:id/completar`, `/s/subidas/directa` | foundation | resumable uploads (§10.8) |

### 10.2 Home and resumability (`/s/inicio`)

The home page is a server-side "next step" engine. Cards come from `homeCards` of every manifest, ordered by priority:
1. **Pending action**, owned by the module of the current step:
   - "Te falta: foto de tu carnet (atrás) → Continuar" (onboarding),
   - "Tienes una solicitud de Banco A → Ver" (consent),
   - "Tu documento está listo → Ver lo que encontramos" (documents/profile).
2. **Permisos activos** (consent): "Banco A puede ver tus datos hasta el 11/11/2026" **[Cancelar]**. This is tap 1 of the revoke path.
3. **Mi perfil** (profile): completeness bar + tier mix ("4 datos verificados, 6 declarados").
4. **Mi cuota máxima segura** (outputs), **Mi constancia** (outputs), **Plan Mejorar** (selfservice).
5. **Avisos** (selfservice) and the security banner (foundation), e.g. "Se abrió tu cuenta en un teléfono nuevo el 12/10. ¿No fuiste tú?".

Resumability rules (all modules):
- Every multi-step flow keeps its position server-side (`borrowers.onboarding_step`, `consent_drafts.status`, obligation `status='draft'`, `upload_sessions`). Any `GET` of a step page renders from server state.
- After re-login, `next` (a validated relative path) returns the user to the exact step.
- Every form carries a hidden `_once` token (random per render). The server ignores a repeated `_once` within 10 min and replays the redirect, so a double tap or a retry on a slow network never creates duplicates.
- "Guardar y seguir después" appears on every long form. Drafts never live in the browser.

### 10.3 F1 — Signup and identity (screens + copy)

| Step (URL) | Key copy (es) | Notes |
|---|---|---|
| `/crear` | **Crea tu perfil.** "Escribe tu número de celular." [+591 ________] · "Te mandamos un código por WhatsApp." · "¿Te ayuda alguien de Banco A o de tu gremio? Escribe su código (opcional)." [Continuar] | honeypot + render token; promoter ticket / officer code → attribution |
| `/crear/codigo` | "Escribe el código de 6 números que mandamos al ***01." [Confirmar] · after 30 s: "¿No llegó? [Enviar por SMS]" | `autocomplete="one-time-code"`, WebOTP enhancement |
| `/crear/pin` | "Crea tu PIN de 6 números. No uses tu fecha de nacimiento ni 123456. **Tapa la pantalla al escribirlo.**" → "Escríbelo otra vez." [Guardar mi PIN] | policy §5.5 |
| `/s/registro/ci-frente` | "Foto de tu carnet, **adelante**. Ponlo en una mesa, con buena luz. Que se vea completo." [📷 Tomar foto] · "Tu foto se guarda cifrada. La borramos en 90 días." | `capture.js`: live preview with frame guide; downscale to ≤ 1280 px JPEG q≈0.72 (≈ 150–300 KB); resumable upload; no-JS fallback `<input type=file accept="image/*" capture="environment">` |
| `/s/registro/ci-reverso` | "Ahora la parte de **atrás**." | same |
| `/s/registro/selfie` | "Ahora una foto de tu cara. Mira a la cámara. Sin lentes oscuros ni gorra." | `capture="user"`; passive liveness |
| `/s/registro/prueba-de-vida` | (only when risk is high) "Sigue las instrucciones: **gira la cabeza a la izquierda** … **parpadea dos veces**." | active challenge: 3 frames captured at the prompts |
| `/s/registro/verificando` | "Estamos verificando tu identidad. Puede tardar un minuto." (polls; "Puedes cerrar. Te avisaremos por WhatsApp.") | async vendor call |
| `/s/registro/resultado` | verified: "**¡Listo! Verificamos tu identidad.** ✓" · review: "Estamos revisando tus datos con una persona. Te avisaremos en 2 días hábiles." · retry: "No pudimos verificar: **la foto salió borrosa**. Inténtalo con más luz." (reason-specific copy per code) | rejection is never automatic (two reviewers) |
| `/s/registro/datos` | "Tu nombre: **Juana Mamani Quispe** [✓ Verificado, del carnet]" · "¿Qué vendes?" (icon grid: abarrotes, comida, ropa, verduras, carne, servicios, artesanía, otro) · "¿En qué mercado o gremio estás?" (list + "Otro / ninguno") · "¿Tienes NIT? (opcional)" [Guardar] | business = `self_reported`; NIT optional, encrypted |

The ≤ 10-minute target on 3G is backed by the budget: ≤ 9 screens, ≤ 3 image uploads of ≈ 250 KB, ≤ 12 POSTs. The onboarding module records step timestamps (non-personal) for the metric "time to verified profile".

### 10.4 F2 — Build the profile

**Income** (`/s/perfil/ingresos`): two big options.
- 🏦 "**Cobro por QR en Banco A.** Banco A nos manda tu historial. Queda *Verificado*." → authorization (§7.15) → "Pidiendo tus datos a Banco A…" (async; `PULL_DONE` notice) → summary.
- 📄 "**Subo mis extractos (PDF).** De tu banco o billetera, de los últimos 6 meses. Queda *Declarado, con documento*." → `/s/perfil/ingresos/subir` (one file at a time, resumable; "Sube el PDF que descargaste de tu banca por internet. No fotos de pantalla.") → `/s/perfil/ingresos/documentos/:id` status: "Revisando tu documento… (seguridad → autenticidad → lectura)".

**Parser summary** (`/s/perfil/ingresos/resumen`):
```
Lo que encontramos                                         [ℹ ¿Cómo lo calculamos?] [🔊 Escuchar]
Mes          Cobros por QR   Nivel
sep 2026     Bs 17.600       📎 Declarado, con documento
ago 2026     Bs 12.800       📎 Declarado, con documento
jul 2026     Bs 21.700       📎 Declarado, con documento
jun 2026     Bs 3.100        📎 … · ⛔ Mes de bloqueo (no te perjudica)
may 2026     Bs 4.300        📎 … · ⛔ Mes de bloqueo (no te perjudica)
abr 2026     Bs 15.900       📎 …
Tu ingreso típico al mes: Bs 16.750  (la mitad de tus meses ganaste más, la otra mitad menos)
Tu mejor mes: julio, Bs 21.700 · Tu peor mes: marzo, Bs 11.400 · Tus ingresos cambian bastante de mes a mes.
¿Algo está mal?  [Corregir o avisar]
```
The summary amounts use the document values as read. The ceiling applies tier weights separately (§14) and says so.

**Obligations wizard** (`/s/perfil/deudas`): "¿Tienes deudas o pagos fijos?" Icon cards: Pasanaku · Crédito de proveedor · Préstamo de familia o amigos · Prestamista · Banco o cooperativa · Otro · **[No tengo deudas]**. Each form is one screen with ≤ 4 fields, saved as a draft on every "Siguiente". Per-kind `details_enc`:

| Kind | Fields (copy) | Server-computed |
|---|---|---|
| `pasanaku` | "¿Cuántas personas son?" · "¿Cuánto pones cada vez?" · "¿Cada cuánto?" (día / semana / 15 días / mes) · "¿Ya recibiste tu turno?" (Sí/No) · "¿Cuántas rondas faltan?" | pot = size × contribution ("Cuando te toque recibirás Bs 1.000"); monthly equivalent ("Equivale a Bs 433 al mes"); 0 when rounds_left = 0 |
| `supplier_credit` | "¿Cuánto debes ahora?" · "¿Cuánto pagas cada vez?" · "¿Cada cuánto?" | monthly equivalent |
| `family_loan` | "¿Cuánto debes?" · "¿Cuánto pagas al mes? (0 si no hay fecha)" | monthly equivalent |
| `informal_lender` | same + "¿Cuánto interés pagas al mes? (si sabes)" | monthly equivalent; flag if interest > 5 %/month (shown to the borrower as advice, not to the lender) |
| `bank_loan` | "¿Con qué entidad?" (list) · "¿Cuánto pagas al mes?" · "¿Cuántas cuotas faltan?" | Banco A loans also arrive *Verificado* from the pull; a conflict > 15 % sets flag `conflict_verified`, and the verified value is used |
| `other` | "¿Qué es?" (≤ 40 chars) · amount · frequency | — |

Frequency multipliers: daily = 26 market days/month, weekly = 52/12, biweekly = 26/12, monthly = 1, irregular = the borrower's monthly estimate.

**Essentials** (`/s/perfil/gastos`) with benchmark hints (tier `third_party` shown as "Referencia"):
- "¿Cuántas personas viven contigo, contándote a ti?"
- "¿Dónde vives?": Alquiler (→ "¿Cuánto pagas al mes?") · Anticrético (→ "¿Cuándo termina?"; < 12 months ⇒ advice "Prepárate para la devolución") · Casa propia · Con mi familia.
- Comida: hint "Familias de 4 personas en El Alto gastan entre **Bs 1.000 y Bs 2.100** al mes (referencia)." Also colegio ("¿Cuántos estudian?"), transporte, servicios (luz, agua, gas, internet), salud.
- **Below p10:** "Tu gasto en comida parece bajo para una familia de 4. Si es correcto, déjalo así. Para tu cuota segura usaremos la referencia (Bs 1.000)." The value is stored as declared, with `benchmark_check.food='below_p10'`.
- **Business costs** (`/s/perfil/negocio`): "¿Cuánto gastas al mes en tu negocio? (mercadería, sentaje, transporte de mercadería)".
- **Savings** (`/s/perfil/ahorros`, optional): "¿Tienes ahorros para emergencias?"

**Corrections and flags** (`/s/perfil/corregir/:target/:id`):
- A self-reported item → edit → new row `supersedes_id` (history kept); "Guardado. Lo actualizamos en tu perfil."
- A verified item → it cannot be edited ("Este dato viene de Banco A"). Instead: **[Avisar un error]** → note → `data_corrections` + review item `correction`. The item shows "En revisión" to the borrower and lenders; the value is unchanged until a reviewer decides. **Self-reports never override verified data.**

**Tiers everywhere:** every value rendered in the borrower app, the portal and the API carries `<TierBadge tier evidence/>`. The `/s/perfil` page legend: "✓ Verificado = confirmado en la fuente · 👤 Declarado por ti · 📎 Declarado, con documento · 🌐 Referencia externa".

### 10.5 F3 (summary; details §13)

- `/s/constancia`: "Tu constancia de ingresos" → [Crear constancia] (needs ≥ 3 months of usable income).
- The view shows tiers and validity ("Vale hasta 11/11/2026").
- **[Compartir]** shows the share code `K7M2-9QXD`, a QR and link, and a WhatsApp share text written **by the borrower**.
- **[Descargar PDF]** (step-up).
- "Quién revisó tu constancia": the list of verifications.

### 10.6 F4 — Share with Banco A (consent screen; matches the spec example)

```
🛡  Vas a compartir con Banco A
    Ana P. · Agencia 16 de Julio te pide permiso          ← only in assisted/remote requests
Qué datos:
  ✓ Tus datos de identidad (nombre y número de carnet) — Verificado
  ✓ Tus ingresos por QR de los últimos 6 meses — Verificado
  ✓ Las deudas que declaraste — Declarado por ti
  ✓ Tus gastos de la casa — Declarado por ti
  ✓ Tu cuota máxima segura — Calculado por Perfil Alto
  ☐ Tu constancia de ingresos firmada (opcional)
Para qué: evaluar tu solicitud de crédito N° PA-2026-000123
Por cuánto tiempo: 30 días, o hasta que Banco A decida (lo que pase primero)
También, si quieres:
  ☐ Autorizo a Banco A a contarnos cómo pago mi crédito, si me lo dan
  ☐ Si no me aprueban, Banco A puede enviarme al plan «Mejorar mi perfil»
Puedes cancelar cuando quieras en Mis datos.
Nadie puede confirmar por ti. Si alguien te presiona, toca «Reportar abuso».
[🔊 Escuchar]  [🔊 Escuchar en aymara]                    ← aymara only if an audio file exists for this text version
[ Confirmar con mi PIN ]
[ No quiero compartir ]                  [⚑ Reportar abuso]
Texto del permiso: versión 1.0.0 · Ver texto completo
```
- Changing an optional box re-renders the draft (new `draft_hash`), with no JS.
- "Confirmar con mi PIN" → `/s/confirmar/:id`: "Escribe tu PIN" → "Te mandamos un código por WhatsApp" (same screen) → **"Listo. Compartiste tus datos con Banco A."** + receipt + the optional comprehension check (§7.18).
- Blocking copy:
  - Cooling-off: "Por tu seguridad, desde este teléfono nuevo podrás compartir a partir de mañana 13/10 a las 10:32."
  - Staff device: §6.1.
  - CS1: "Este teléfono ya se usó para compartir datos de otra persona. Usa tu propio teléfono."

### 10.7 F5 — Mis datos

```
Mis datos
Permisos activos
  Banco A · puede ver tus datos hasta el 11/11/2026        [Cancelar]
Quién vio mis datos (se actualiza solo)
  Banco A (Ana P., Agencia 16 de Julio) vio tus ingresos y tus deudas · hoy 10:32
  Alguien revisó tu constancia (vigente) · ayer 18:05
  [Ver todo]
[⬇ Descargar mis datos]  [✏ Corregir mis datos]  [📱 Mis teléfonos]  [☎ Cambiar mi número]  [🔑 Cambiar mi PIN]  [🗑 Borrar mi cuenta]
```

**Access log** (`/s/mis-datos/accesos`):
- Entries are grouped by day. Format: "**Banco A** (Ana P., Agencia 16 de Julio) **vio** tus ingresos y tus deudas · 12/10/2026 10:32 · Para: evaluar tu solicitud PA-2026-000123 · Permiso: activo".
- Staff entries read like: "Personal de Perfil Alto (revisión de identidad) vio tus fotos del carnet · motivo: revisión de verificación".
- **Near real time:**
  - Entries are written in the same transaction as the access.
  - `poll.js` fetches `/s/mis-datos/accesos/nuevos?despues=<seq>` every 10 s while the page is visible. It returns JSON of ≤ 2 KB, `{items: [{seq, day_es, line_es}], next}`, with each line already rendered as plain text by `AccessLogService`. `poll.js` inserts them with `createElement` + `textContent`; no HTML is parsed, so the Trusted Types CSP (§19.2) holds.
  - Without JS, an "Actualizar" button.

**Download** (`/s/mis-datos/descargar`):
- Copy: "Te damos 2 archivos: uno para leer (PDF) y otro para llevar a otro servicio (JSON)."
- Step-up `data.export` creates two single-use tokens valid for 10 min.
- JSON (`perfil-alto-mis-datos-<fecha>.json`, schema `perfilalto.export.v1`) includes: identity, business, devices, data items with tiers and evidence hashes, obligations, essentials, summaries, documents metadata + hashes, certificates, ceiling results with inputs, consents (full ledger records + receipts), access log, complaints, notifications.
- The PDF is a Spanish summary.
- Both are streamed with `Cache-Control: no-store` and logged.

**Delete** (`/s/mis-datos/borrar`):
- Copy: "Vamos a borrar tu perfil, tus documentos, tus fotos y tus constancias." · "**Guardamos por ley** tus permisos firmados y el registro de quién vio tus datos, por 10 años. Nadie puede usarlos para otra cosa." · "Tienes 3 días para arrepentirte."
- Step-up `account.delete`, then:
  - **immediately:** all outbound consents revoked (`account_deletion`, webhooks), sharing disabled, sessions except the current one ended, `DELETION_SCHEDULED`;
  - **after 72 h:** the executor runs (§10.13.3). Cancelling in the grace period needs only the PIN (a `pin_proofs` row with purpose `deletion.cancel`).

**Devices** (`/s/mis-datos/telefonos`): list with label, bound date, status ("Nuevo — podrá compartir desde mañana"), [Quitar], and "Usar huella para entrar" (passkey, step-up).

### 10.8 Resumable uploads and poor-connection behavior (foundation `src/platform/uploads/` + `static/js/upload.js`)

- **Protocol** (tus-inspired, simplified; CSRF header required):
  1. `POST /s/subidas` `{purpose, size, type}` → `201 {id, chunkSize: 131072, offset: 0}`. Limits by purpose: KYC images ≤ 2 MB each, documents ≤ 5 MB PDF / ≤ 4 MB JPG·PNG.
  2. `PATCH /s/subidas/:id` with `Upload-Offset: n`, body ≤ 128 KB → `204 Upload-Offset: n+len`. A wrong offset gets `409` + the current offset.
  3. `HEAD /s/subidas/:id` → `Upload-Offset` (resume after a drop or reload).
  4. `POST /s/subidas/:id/completar` → server assembles, checks size, sniffs magic bytes, computes SHA-256 → `{id, sha256}`. The owning module then *consumes* the upload (KYC check or document).
  5. No-JS fallback: `POST /s/subidas/directa` multipart (same limits).
- **Storage:** chunks are encrypted per chunk (AES-GCM, chunk index in the AAD) under a per-upload DEK in `uploads-staging`. They expire after 24 h.
- **Retry policy in `upload.js`:** exponential backoff 1 s → 30 s, `navigator.onLine` awareness, progress bar "Subiendo… 60 %", "Sin señal. Seguiremos cuando vuelva."
- **Other rules:** POST-redirect-GET everywhere; `_once` dedupe; async work (KYC, parsing, pulls) behind status pages that poll; OTP via SMS fallback; contingency mode (§3.7); idle timeout preserves drafts.

### 10.9 Page-weight budget (enforced by `test/e2e/page-weight.test.ts` + per-module tests using `test/harness/pageWeight.ts`)

| Resource | Budget (gzip) |
|---|---|
| HTML per borrower page | ≤ 20 KB (typical 6–12 KB) |
| `app.css` (shared, cached, hashed name) | ≤ 12 KB |
| `icons.svg` sprite | ≤ 8 KB |
| JS per page (sum; every file is optional enhancement) | ≤ 15 KB; camera pages ≤ 20 KB |
| Fonts | 0 (system stack) |
| Decorative images | 0; inline SVG illustrations ≤ 6 KB each (Cómo funciona) |
| Third-party requests | 0 (CSP `default-src 'self'`) |
| Requests per page | ≤ 5 |
| First view (home) | ≤ 60 KB total ⇒ ≈ 2.5 s on 3G (400 kbps, 2–3 RTT) |
| Repeat view | ≤ 25 KB |
| `<script>` tags per page | ≤ 2 |

### 10.10 PWA and service-worker rules (`static/sw.js`, foundation)

- **Manifest:** `name "Perfil Alto"`, `start_url "/s/inicio"`, `display "standalone"`, `lang "es-BO"`, icons 192/512 PNG + SVG, `theme_color`.
- **Precache** (versioned by build hash): `/static/app.<h>.css`, `/static/icons.<h>.svg`, `/static/js/*.<h>.js`, `/offline`, `/static/icons/*`. **Nothing else.**
- **Fetch handler:**
  - navigations → network-only, falling back to the cached `/offline` on network error;
  - `/static/*` → cache-first;
  - everything else → network-only, **never written to cache**.
- Belt and braces: personal pages also send `Cache-Control: no-store`.
- The SW is registered only on the `web` origin.
- Logout's `Clear-Site-Data` removes caches and the registration; it re-registers on the next visit.
- **Test** `test/foundation/sw.test.ts` loads `sw.js` with a fake `caches`/`fetch` and asserts that `/s/inicio`, `/s/mis-datos` and `/verificar/x` responses are never `put`, and that the precache list contains only `/static/` and `/offline`.
- **Offline page copy:** "**Sin conexión.** Tus datos están guardados en Perfil Alto, no en este teléfono. Vuelve a intentar cuando tengas señal. [Reintentar]".

### 10.11 Spanish copy guidelines (`docs/CONVENTIONS.md#copy`, checked by `tools/static-checks.ts`)

- Use **tú**. Short sentences: ≤ 12 words on average, ≤ 20 maximum. One idea per sentence. Active voice. A verb first on buttons ("Confirmar con mi PIN", "Cancelar permiso", "Subir extracto").
- **Plain words** (jargon is lint-checked against a list):

  | Use | Not |
  |---|---|
  | permiso | consentimiento (legal texts only) |
  | cuota máxima segura | techo de asequibilidad |
  | ingreso típico | mediana |
  | deudas | obligaciones |
  | código | OTP |
  | Verificado / Declarado por ti / Declarado, con documento / Referencia externa / Calculado por Perfil Alto | — |

  Never in borrower UI: scope, token, KYC, hash. On the certificate, use "código de integridad".
- Always say **what happens next** and **how to undo** it ("Puedes cancelar cuando quieras en Mis datos.").
- **Errors** say what happened plus what to do: "No pudimos leer el PDF. Sube el archivo que descargaste de tu banca por internet."
- **Formats:** `Bs 1.250` · `Bs 1.250,50` · `12/10/2026` · `10:32`.
- **Scam footer on every page and message:** "Nunca te pediremos tu PIN ni dinero para «desbloquear» un crédito."
- **Lint:** `static-checks` computes the average sentence length per string, flags jargon terms and exclamation overuse, and fails CI on violations in `copy.es.ts` files.

### 10.12 Accessibility and audio

- **Visual and touch:**
  - Base font 18 px, headings 24–28 px, line-height 1.5.
  - Touch targets ≥ 48 × 48 px.
  - Contrast ≥ 4.5:1 (body text aims for 7:1).
  - Icons always come with text.
  - Works at 320 px wide and at 200 % zoom without horizontal scroll.
  - `prefers-reduced-motion` honored.
- **Forms:**
  - `lang="es-BO"`.
  - Every input has a `<label>`.
  - Errors are linked via `aria-describedby` and announced (`role="alert"`).
  - Numeric fields use `inputmode="numeric"`; OTP uses `autocomplete="one-time-code"`.
- **Audio — `static/js/speak.js` (≈ 2 KB):**
  - A `<AudioButton text={plain} />` renders `<button data-speak="…">🔊 Escuchar</button>`.
  - The JS uses `speechSynthesis` with voice preference `es-BO` › `es-419` › `es-US` › `es-MX` › `es-ES` › any `es-*`, at rate 0.9.
  - With no Spanish voice, it plays the pre-recorded `/static/m/<owner>/audio/es/<text-key>.<version>.opus` (file in `src/modules/<owner>/static/audio/`, served by the module's `static()` registrar) if present. Otherwise the button is hidden.
- **Aymara slots:**
  - Every legal/consent text version has `audio_ay_ref`. When the file exists, "🔊 Escuchar en aymara" is shown, served from `/static/m/consent/audio/ay/…`.
  - The interface stays Spanish; this is the §3.4 default "audio only".
  - Audio is keyed to the **text version**, so changing a text without re-recording hides the stale audio automatically.
  - Playback sets a hidden form field, so `confirmation.ui.audio_played` (true/false) is recorded in the ledger as comprehension evidence. **Which** language was played is never stored with a person, because NN-7 forbids collecting language; Aymara use is counted only in the anonymous `comprehension_checks.audio_ay_used` (for the gremio test, §3.4).

### 10.13 F8 rebuild, F10 complaints, deletion executor (selfservice)

#### 10.13.1 F8 — Rejected → rebuild → reapply

- **Entry:** a referral from Banco A (`REFERRAL_OFFER`, accepted at `/s/mejorar/unirme`), or self-enrollment ("Quiero mejorar mi perfil").
- **Plan generation:**
  - Duration: 3 months if the latest ceiling ≥ 70 % of the requested installment (from the decision), else 6.
  - Tasks come from the reason codes (§9.5 mapping) ∪ ceiling reasons (§14.6), always including `keep_qr_collection` + `monthly_checkin`.
- **Plan page copy:**
  ```
  Plan «Mejorar mi perfil» · 6 meses (hasta el 12/04/2027)
  Lo que Banco A nos dijo: tu capacidad de pago no alcanzó.
  ✓ Sigue cobrando por QR todos los días.
  ☐ Revisa tus deudas cada mes. Próxima revisión: 12/11/2026.
  ☐ Baja tu deuda con el prestamista.
  ☐ Guarda un poco cada semana para emergencias.
  Tu cuota máxima segura: Bs 0 hoy. Meta: Bs 300.
  Cada mes te escribiremos por WhatsApp para tu revisión.
  ```
- **Monthly check-in:** `/s/mejorar/revision/:month` with 3 yes/no questions, plus links to update obligations and to upload this month's statement.
- **Progress:** the ceiling is recomputed after each check-in ("Tu cuota segura subió a Bs 180").
- **Reapply:** when the target is reached, or at the end of the plan: "Ya puedes volver a compartir con Banco A" → a new F4 consent.

#### 10.13.2 F10 — Complaints

- **Public form** `/reclamos`: category (icons) · "Cuéntanos qué pasó" (≤ 1 000 chars; "No escribas tu PIN ni códigos") · optional phone for the tracking link. Result: "Tu número de reclamo es **RC-2026-000123** (código de seguimiento **7KQ2**). Te responderemos hasta el **19/10/2026**."
- **Logged in** `/s/reclamos/nuevo`: the complaint is linked to the account. Category "Me presionaron para compartir" links to the abuse flow.
- **WhatsApp entry point:**
  1. An inbound message creates `whatsapp_inbound`.
  2. The automatic reply `COMPLAINT_CONFIRM` sends a link (`/s/reclamos/confirmar/:ticketId`).
  3. The borrower logs in and confirms.
  4. The complaint is created with its tracking no. The inbound text is stored encrypted and never echoed back.
- **Deadlines:** `ack_due_at` = +1 business day, `response_due_at` = +5 business days, one extension ≤ 5 business days with a reason. Business days come from `content/reference/holidays.bo.*.json`. All values are configurable; confirm with counsel (AS9).
- **Copy guardrail:** "Soporte nunca te pedirá tu PIN. Para hablar de tus datos, primero entra a tu cuenta."

#### 10.13.3 Deletion executor

Steps, each idempotent and recorded in `steps_done`:
1. Revoke any remaining consents.
2. Write `retained_identities` (name + CI under the `retention` system DEK; 10 y).
3. Delete `identity_images` objects; delete `display` objects.
4. Mark documents and certificates `shredded`; certificates also get `public_summary = '{}'` (the only plaintext holder data).
5. Delete rows (owner's `erase` hook in brackets): `borrower_identity`, `borrower_business`, `identity_checks` and `identity_images` rows after step 2 copied the KYC summary [onboarding]; `data_items`, `obligations`, `essentials`, `income_summaries`, `income_transactions`, `bancoa_pulls`, `data_corrections` [profile]; `ceiling_results` [outputs]; `consent_drafts`, `share_codes`, and `claimer_hint := NULL` on `consent_requests` [consent]; `rebuild_*`, `data_exports` [selfservice]; devices, sessions, passkeys, challenges, PIN proofs, `phone_changes`, `recovery_cases`, `short_links` and already-sent notifications [the executor itself, for foundation tables]; `promoter_tickets.borrower_id := NULL` [onboarding]. The blind indexes (`ci_bidx`, `extracted_ci_bidx`, `face_cluster_bidx`) go with these rows, so a later signup with the same CI or face is never matched to the deleted account.
6. Shred complaint descriptions and contact phones (`description_enc`, `contact_phone_enc` := NULL) and the borrower's `whatsapp_inbound` texts and numbers.
7. Enqueue `DELETION_DONE` to the account phone **before** shredding (the outbox row keeps the number under `ENC(s:notify)` and is purged by the normal 90-day rule).
8. Set `borrower_keys.wrapped_dek = NULL` (crypto-shred). Each module's `DataRightsContributor.erase` hook (§20) runs in steps 3–6 for the tables it owns.
9. Tombstone: `borrowers.status='deleted'`; `phone_enc` = empty bytea (the column is NOT NULL and the DEK is gone); `phone_bidx` = `HMAC(phone key, 'deleted'‖id)`, so the number can sign up again and the new account is not linkable to the old one.

**Kept:** the consent ledger, receipts, audit events, `retained_identities`, the complaint metadata and events, review and fraud records (ids, codes and HMAC counts only), and the lender's decision, loan and repayment rows (their amounts and notes are `ENC(b)`, so they are crypto-shredded in step 8).

---

## 11. Document pipeline (§1.4 F incoming, F2, NN-9) — module `documents`

### 11.1 Flow and status model

```
upload (foundation §10.8: chunks → assemble → sniff → SHA-256)  ──►  DocumentService.consumeUpload()   [one tx, app_borrower]
   documents row (status processing, sha256, dek) + WORM put documents/<borrower>/<document_id> + audit document.uploaded
   ──► job documents.process, one step per run, keyed (document_id, step); each step stores its result BEFORE flipping status:
   1 scan (worker) → 2 parse (worker) → 3 forensics F01–F11 (worker) → 4 crosschecks F12–F14 (main thread, DB)
   → 5 sanitize (worker: display copy) → 6 finalize (main: statuses, review item, events document.processed / document.parsed)
```

| Column | Values and meaning |
|---|---|
| `scan_status` | `pending` → `clean` \| `infected` \| `suspicious` \| `error` (3 retries, then `unusable`) |
| `parse_status` | `pending` → `parsed` \| `not_applicable` (images, obligation evidence) \| `unsupported` (no text layer / unknown issuer) \| `failed` \| `timeout` |
| `forensics_status` | `pending` → `pass` \| `warn` \| `fail` → (review) `warn_accepted` \| `rejected` |
| `status` | `processing` → `usable` \| `unusable`; later `superseded` (newer upload for the same account + period) or `shredded` (account deletion) |

**Evidence eligibility** (trigger `data_items_doc_gate`, §4.4.5): a value may carry `evidence='document_attached'` only if `scan_status='clean'` and `forensics_status IN ('pass','warn_accepted')`. While a document is `warn` (awaiting review), its parsed months are stored as plain `self_reported` (weight 0 in the ceiling). After `accept`, `profile` writes superseding rows with the evidence.

### 11.2 Types and size limits (checked at `POST /s/subidas`, again at assembly, again in the worker)

| Purpose (`upload_sessions.purpose` / `documents.kind`) | Accepted | Max size | Other limits |
|---|---|---|---|
| `kyc_*` (onboarding) | JPG, PNG | 2 MB | 640–4096 px per side |
| `bank_statement`, `wallet_statement` | **PDF only** | 5 MB | ≤ 50 pages; ≤ 20 000 objects; not encrypted; PDF 1.3–2.0 |
| `obligation_evidence`, `other` | PDF, JPG, PNG | PDF 5 MB, image 4 MB | image ≤ 6000 px per side and ≤ 36 MP |
| per borrower | — | — | ≤ 10 document uploads per day; ≤ 60 non-shredded documents; ≤ 3 open upload sessions |

**Magic-byte sniffing** (`src/platform/uploads/sniff.ts`). The declared type and the file name are never trusted. A mismatch is rejected with "El archivo no es un PDF. Sube el PDF que descargaste de tu banca por internet."
- PDF: `%PDF-1.[3-7]` or `%PDF-2.0` at offset 0, and `%%EOF` within the last 1 KiB.
- JPEG: `FF D8 FF` at offset 0 and `FF D9` at the end.
- PNG: the 8-byte signature, `IHDR` as the first chunk and `IEND` as the last.
- More than 16 bytes after `%%EOF`, EOI or `IEND` ⇒ scanner verdict `suspicious` (polyglot file).
- Everything else (HEIC, WebP, GIF, SVG, TIFF, DOCX, ZIP) is refused: "Solo aceptamos PDF, JPG o PNG."

### 11.3 Malware scan (worker step `scan`, timeout 10 s; `MalwareScanner` adapter, mock rules in §1.2)

| Verdict | Trigger | Effect |
|---|---|---|
| `infected` | EICAR test string anywhere; PE/ELF/Mach-O header or ZIP local-file header inside the file | `status=unusable`. The original stays in WORM (evidence), and no display copy is ever made. Audit `security.malware.detected`; alert A25. The borrower sees "No pudimos usar este archivo por seguridad." |
| `suspicious` | PDF `/JavaScript`, `/JS`, `/OpenAction` with action, `/Launch`, `/EmbeddedFile`, `/RichMedia`, `/XFA`, `/AcroForm` with scripts; encrypted PDF; inflate ratio > 100× or object count > 20 000; polyglot trailer | `status=unusable` (never evidence) + borrower copy "Este PDF tiene partes que no aceptamos. Descárgalo otra vez desde tu banca por internet." |
| `clean` | none of the above | continue |
| `error` | scanner crash or timeout | retried 3 times (backoff 10 s, 1 min, 5 min), then `unusable` + A15 |

Production replaces the heuristic adapter with ClamAV or a vendor scanner in an isolated scanning service (same interface, §20.3). The heuristics then still run as a second opinion.

### 11.4 Active-content stripping: display copies (worker step `sanitize`)

- **PDF:**
  1. `PDFDocument.load(bytes, { updateMetadata: false })`.
  2. Copy every page into a fresh `PDFDocument.create()` with `copyPages`. The new catalog has no `/OpenAction`, `/AA`, `/AcroForm`, `/Names` (JavaScript, EmbeddedFiles), `/Outlines` or XFA.
  3. On each copied page, delete `/Annots` and `/AA`.
  4. Clear the Info dictionary and XMP; set Producer "Perfil Alto · copia segura".
  5. Stamp each page footer: "Copia para revisión · no es el original".
  6. Save with `useObjectStreams: false`.
- **JPEG/PNG:** remove EXIF/XMP/IPTC/ICC-comment segments (`APP1`–`APP15`, `COM`) or chunks (`tEXt`, `zTXt`, `iTXt`, `eXIf`, `tIME`). Pixels are not modified.
- **Storage:** `display` bucket, under a per-object DEK wrapped by the borrower DEK. A display copy is regenerable and deleted with the document.
- **Serving:** only to staff with `stf` access, through `/c/revisiones/:itemId/archivo/:documentId`. Headers: `Content-Security-Policy: sandbox; default-src 'none'`, `Content-Disposition: inline; filename="copia-segura.pdf"`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`. The access is audited in the same transaction (`staff.review.view_document`).
- **Who sees what:** originals are never served to anyone in v0. Borrowers see the metadata and the values found in their document. Lenders never see documents.

### 11.5 Hash at upload and write-once storage (NN-9)

- `upload_sessions.sha256` is the SHA-256 of the **plaintext** bytes, computed while assembling. `consumeUpload` copies it to `documents.sha256` (immutable: `guard_columns`, §4.5).
- The original is sealed per object (AAD `pa1obj|BO-B|documents|<key>|<sha256>`, §5.3) and `put` to the WORM bucket `documents` with `retainUntil = upload + 10 y`. A `put` on an existing key fails. Every read re-verifies the SHA-256 and throws `IntegrityError` on mismatch. NN-09 tampers with a stored file and expects that error.
- `UNIQUE (borrower_id, sha256)`: the same file twice by the same borrower → "Ya subiste este archivo." The same file from **another** borrower → check F12.
- Documents are never overwritten. A corrected statement is a new document. The older one becomes `superseded` only when the new one covers the same `account_ref_hmac` and period and is `usable`.

### 11.6 Forensic checks (`document_forensics`, one row per check; append-only)

F01–F11 run in the worker on the bytes plus the parse result. F12–F14 need the DB and run in the main thread.

| Code | Check | Applies to | `warn` | `fail` |
|---|---|---|---|---|
| F01 | Producer / creator (Info dict, XMP `pdf:Producer`/`xmp:CreatorTool`, EXIF `Software`) | PDF, images | producer unknown for the detected template | producer in the editor list (Word, LibreOffice, Photoshop, GIMP, Canva, iLovePDF, Smallpdf, Sejda, PDFescape, PDF24, Foxit Editor, "Acrobat … Edit") |
| F02 | Dates (CreationDate, ModDate, XMP, EXIF DateTimeOriginal) | PDF, images | ModDate − CreationDate > 10 min | CreationDate before the statement's period end, or any date > now + 1 day |
| F03 | Incremental updates (`startxref` / `%%EOF` count, `/Prev` chain in raw bytes) | PDF | 2+ revisions that only add metadata or annotations | a later revision replaces a page content stream or a font |
| F04 | Edit history (XMP `xmpMM:History`) | PDF | `stEvt:action` converted / derived | saved or edited by an editor-list tool |
| F05 | Fonts (names, subset prefixes, embedding) vs the template's font set | PDF | font outside the template set | 2+ subset prefixes of the same base font on one page, or a font used only inside amount cells |
| F06 | Text layer present (unpdf text items) | statements | — | no text on any page (scan or screenshot) ⇒ `parse_status=unsupported` |
| F07 | Layout (text positions vs template column ranges; white filled rectangles over text; duplicated glyph runs) | statements | an amount off its column by > 2 pt | text covered by a filled box, or overlapping/duplicated amount text |
| F08 | Balance arithmetic: opening + credits − debits = closing (± 1 centavo), and the running balance on every line | parsed statements | — | any mismatch |
| F09 | Template match (header anchors, page size, column headers → `detected_issuer`) | statements | known issuer, unknown template version | declared issuer ≠ detected issuer |
| F10 | Period continuity: all lines inside the period; whole calendar months; no overlap with another document of the same `account_ref_hmac` | parsed statements | partial month or gap days | overlapping period with different values |
| F11 | Printed totals vs lines: printed QR-credit total and count vs the parsed QR lines | parsed statements | — | difference > Bs 1 or count mismatch |
| F12 | Cross-borrower duplicate document: same `sha256` already uploaded by another borrower (`documents (sha256)` index) | all | — | found ⇒ fraud flag `duplicate_document` (medium) + `duplicate_cases(kind='document')` |
| F13 | QR history cross-check: monthly QR totals vs Verified Banco A history, or vs another usable statement for the same month and account | parsed statements | 5–15 % difference in a month | > 15 % ⇒ data item flag `conflict_verified`; the verified value wins |
| F14 | Account holder: printed holder name vs `borrower_identity` name (normalized token-set Jaccard ≥ 0.75) | parsed statements | no holder name printed | names differ (someone else's statement) |

Every check result is `pass`, `warn`, `fail` or `n/a`. Counts and producer families go in `detail`. Free text such as author names goes only in `detail_enc`.

**Aggregation and review:**
- Any `fail` ⇒ `forensics_status='fail'` and a review item (queue `document`, priority 2, `reason_codes` = the failed check codes).
- Otherwise any `warn` ⇒ `warn` and a review item at priority 4.
- Otherwise `pass`.

The `document` review handler (§15.5) offers three decisions:
- `accept` (one reviewer): ⇒ `warn_accepted`. It is not allowed when F06, F08, F11 or F12 failed, because those are objective.
- `reject_unreadable` (two reviewers, adverse): ⇒ `rejected`, `unusable`.
- `reject_forgery` (two reviewers, adverse): ⇒ `rejected`, `unusable`, and fraud flag `doc_forgery_suspect` raised already `confirmed`. Two reviewers already agreed, so this triggers the tier-downgrade penalty (§16.6) without a second queue.

### 11.7 Tier rule (§2.3, NN-9)

- An uploaded document **never** yields `verified`. The DB CHECKs on `data_items` / `obligations` cap `statement_upload` at `self_reported`.
- At most a value gets `self_reported` + `document_attached`, shown everywhere as "Declarado, con documento" (API: `tier:"self_reported", evidence:"document_attached"`).
- "Confirmed at the source" happens only through a source pull (Banco A, §7.15). The pulled rows are the `verified` values. The uploaded document's own values stay `self_reported`, and F13 compares them.
- `self_reported` without a document (e.g., an income month typed by hand, or a document in `warn`) is shown "Declarado por ti". It weighs 0 in the ceiling (§14.3).

### 11.8 Isolated parsing (`src/modules/documents/worker/`)

- **Pool:** `node:worker_threads`, 2 workers, one job per worker at a time. Created with `resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, codeRangeSizeMb: 16, stackSizeMb: 4 }`, `env: {}`, `argv: []` and `stdout/stderr: true`, piped to the redacting logger.
- **Input:** decrypted bytes moved with `transferList` (zero copy). The main thread zero-fills its copy after the transfer. Workers receive no DB handle, KMS, config or file paths.
- **Timeouts:** scan 10 s, parse 20 s, forensics 15 s, sanitize 15 s. On timeout `worker.terminate()`, the step result is `timeout`, and a fresh worker replaces the old one. A worker that exits non-zero or exceeds memory has the same effect, with `error`.
- **Output:** JSON ≤ 1 MiB, validated against the step's schema in the main thread before anything is stored. Unknown keys are dropped.
- **Parsing libraries:** inside the worker only, unpdf (text items with positions) and pdf-lib (structure), plus a raw-byte scanner for revisions, XMP and fonts. A PDF with > 50 pages is refused before full parsing.
- **Production:** the worker becomes a separate scanning/parsing service in its own container with no network egress (documented in `docs/architecture.md`).

### 11.9 Statement parser and income extraction

**Templates** (`src/modules/documents/parsers/templates/<issuer>.ts`). Each template declares header anchors, page size, the column x-ranges (`fecha`, `descripción`, `débito`, `crédito`, `saldo`), date and amount formats (`12/10/2026`, `1.250,50`), and the QR classification rule. Dev issuers are synthetic:
- `banco-andino-demo` (bank "Extracto de cuenta");
- `billetera-altiplano-demo` (wallet "Movimientos").

Real issuers are added as templates after the pilot agreement.

**QR rule:** a credit line is `channel='qr'` when its description matches the template's QR pattern (e.g. `/^(COBRO|ABONO|PAGO RECIBIDO) QR\b/i`). The counterparty is the alias or name after the pattern, normalized (§5.4) and stored only as `counterparty_hmac`.

**Parse result** (`ParsedStatement`, §20.4): stored in `statement_parses.result_enc`, `ENC(b)`:
```json
{ "parser_id": "banco-andino-demo", "parser_version": "1.0.0", "period": { "start": "2026-09-01", "end": "2026-09-30" },
  "account_ref_last4": "4417", "holder_name": "ROSA CONDORI LIMA",
  "opening_balance_centavos": 120000, "closing_balance_centavos": 98000,
  "printed_totals": { "qr_credits_centavos": 1760000, "qr_credit_count": 212, "credits_centavos": 1890000, "debits_centavos": 1912000 },
  "transactions": [ { "date": "2026-09-02", "direction": "in", "channel": "qr", "amount_centavos": 4500, "counterparty_hmac": "9f2c…" } ],
  "months": [ { "month": "2026-09", "qr_in_centavos": 1760000, "qr_in_count": 212, "other_in_centavos": 130000 } ] }
```
- Months follow the La Paz calendar.
- The worker returns the normalized counterparty (`counterparty_norm`) only to the main thread, which replaces it with `counterparty_hmac` (§5.4) before anything is stored. The plaintext form is never persisted.

**Profile ingestion** (event `document.parsed` → `profile`, `app_system`):
- `income_transactions` rows get `source='statement_upload'` and `source_ref = document_id`.
- One `data_items` row per month (`income.qr_month`, plus `income.other_month` for other credits) with `source_document_id` and `evidence_hash = documents.sha256`, so **each extracted value links to its source document's hash**. `evidence='document_attached'` is set only if the document is evidence-eligible (§11.1).

**Monthly summary** (`income-summary-v1`, computed by `profile` into `income_summaries`):
1. Per month, take the `income.qr_month` values.
   - Verified beats self-reported for the same account (self-reports never override).
   - Different accounts in the same month add up.
2. Window: the latest 6 complete calendar months that do **not** overlap a `shock_periods` row of kind `blockade`, looking back up to 12 months. Excluded months go to `months_excluded_shock`.
3. Stats:
   - median: the middle value, or with an even count the floor of the mean of the two middle values;
   - mean;
   - best = max (latest month on ties) and worst = min;
   - `cv` = sample standard deviation / mean, as a 4-decimal string.
4. `tier_mix`: `verified` | `self_reported_doc` | `mixed`.
5. `inputs_hash = SHA-256(JCS({algo_version, items:[{id, month, centavos, tier, evidence}], shock_codes}))`. A recompute with the same hash is a no-op.

**Shown to the borrower** as in §10.4: "Tu ingreso típico al mes", "Tu mejor mes", "Tu peor mes", and a variation word from `cv`: < 0.10 "poco", < 0.25 "bastante", else "mucho".

**Synthetic statement generator** (`tools/statement-generator/`, owned by `documents`):
- Command: `npm run gen:statement -- --persona rosa --from 2026-02 --to 2026-09 --issuer banco-andino-demo [--seed 7] [--tamper <kind>]`.
- It writes deterministic PDFs with pdf-lib to `var/dev-statements/`. Metadata `Subject` = "DOCUMENTO SINTÉTICO", and the footer says "Sintético — solo pruebas".
- Each `--tamper` kind fails exactly one check, which drives that check's test:

| `--tamper` | Expected failing check |
|---|---|
| `producer` | F01 |
| `dates` | F02 |
| `incremental` | F03 |
| `xmp` | F04 |
| `font` | F05 |
| `image-only` | F06 |
| `overlay` | F07 |
| `arithmetic` | F08 |
| `template` | F09 |
| `period` | F10 |
| `totals` | F11 |
| `holder` | F14 |

### 11.10 Borrower copy (status page `/s/perfil/ingresos/documentos/:id`)

| State | Copy (es) |
|---|---|
| processing | "Revisando tu documento… (seguridad → autenticidad → lectura). Puedes cerrar; te avisaremos." |
| usable | "Listo. Encontramos tus cobros por QR de **6 meses**. [Ver lo que encontramos]" |
| in review | "Una persona está revisando tu documento. Te avisaremos en 2 días hábiles." |
| unsupported | "Todavía no sabemos leer extractos de este banco. Tu archivo queda guardado. Puedes escribir tus ingresos a mano (cuentan como «Declarado por ti»)." |
| unusable (security) | "No pudimos usar este archivo por seguridad. Descarga el PDF otra vez desde tu banca por internet y súbelo." |
| rejected | "No pudimos confirmar que este documento es original. Si crees que es un error, haz un reclamo." |

The detail page also shows the upload date and "Código de integridad: 3F9A 81C2 …" (the first 16 hex characters of the SHA-256, in groups of 4).

### 11.11 Acceptance tests (`src/modules/documents/test/`)

- `sniff.test.ts`: each accepted signature; a renamed EXE; a PDF+ZIP polyglot; a truncated PNG.
- `scan.test.ts`: EICAR ⇒ `infected` + A25; a JS PDF ⇒ `suspicious`; an inflate bomb ⇒ `suspicious`.
- `sanitize.test.ts`: the display copy contains no `/JavaScript`, `/OpenAction`, `/AA`, `/EmbeddedFile`, `/Annots` or XMP, and the page count is preserved.
- `forensics.test.ts`: every `--tamper` kind fails its own check and only that one; the clean generator output passes F01–F14.
- `worker-limits.test.ts`: a parse that loops past 20 s ⇒ `timeout`, and the pool recovers; an allocation > 256 MB ⇒ `error`.
- `worm.test.ts`: a second `put` fails; tampered bytes ⇒ `IntegrityError` on read.
- `tier-rule.test.ts`: no code path can produce `verified` from an upload (direct SQL insert rejected by CHECK); `warn` ⇒ values are plain `self_reported`; `accept` ⇒ superseding `document_attached` rows.
- `linkage.test.ts`: every `data_items` row from a statement has `source_document_id` and `evidence_hash = documents.sha256`.
- `parser.test.ts`: generator round trip (Rosa: Feb–Sep 2026 months match the persona file); summary median Bs 16.750, best Jul Bs 21.700, worst Mar Bs 11.400, shock months excluded.

---

## 12. Identity verification (§1.4 B, F1, NN-7) — module `onboarding`

### 12.1 Capture UX (pages in §10.3; script `src/modules/onboarding/static/capture.js`, ≤ 6 KB gz)

- **Camera:** `getUserMedia({ video: { facingMode: 'environment' (CI) | 'user' (selfie), width: { ideal: 1280 } } })`. A CSS frame guide shows where the card or face goes; the shutter is a 64 px button.
- **On-device quality checks** run before upload, on a 320 px grayscale copy:
  - blur: variance of Laplacian < 60 → "La foto salió borrosa. Sostén el teléfono quieto.";
  - darkness: mean luma < 50 → "Hay poca luz. Busca un lugar más claro.";
  - glare: > 8 % of pixels saturated → "Hay un brillo. Inclina un poco el carnet.".
  Three failed checks in a row let the borrower send anyway; the vendor decides.
- **Encoding:** downscale to ≤ 1280 px on the long side, JPEG quality 0.72 (≈ 150–300 KB), then the resumable upload (§10.8, purpose `kyc_*`).
- **Nothing stays on the phone:** images live only in memory (`Blob`). After the upload completes, `URL.revokeObjectURL`, the canvas is cleared and the media tracks are stopped. There is no IndexedDB/localStorage, and pages are `no-store`.
- **No-JS fallback:** `<input type="file" accept="image/jpeg,image/png" capture="environment|user">`.
- **Passive liveness:** the selfie screen also captures 2 extra frames 400 ms apart (`liveness_frame`).
- **Active liveness** (only when §12.3 says so) shows two random prompts plus a blink, and captures one frame per prompt. Prompts: "Gira la cabeza a la izquierda", "Gira la cabeza a la derecha", "Mira hacia arriba", "Sonríe", "Parpadea dos veces".
- **Own phone only (§1.4 M):** KYC capture routes refuse a staff-marked device (`requireConsentCapableDevice` minus the cooling-off clause): "Hazlo desde tu propio teléfono. Así protegemos tu identidad."
- **Resumable:** `borrowers.onboarding_step` advances only after each image is consumed. The phone can lose signal between photos.

### 12.2 Vendor contract and deterministic mock (`KycVendor`, §20.3; mock `src/modules/onboarding/kyc/mockVendor.ts`)

**Flow:**
1. `submit` (job, outside any transaction) with the CI front, CI back, selfie and frames, decrypted in memory → `vendorRef`.
2. `getResult` is polled by `onboarding.kyc_vendor_retry` and by the `/s/registro/verificando` page (every 3 s, up to 60 s; then "Te avisaremos por WhatsApp").
3. The result is written to `identity_checks` (scores, extracted identity `ENC(b)`, `extracted_ci_bidx`, `face_cluster_bidx = HMAC(ci key, 'face|' ‖ vendor cluster id)`).

**Auto-decision** (config `kyc.thresholds`, all from §1.4 B):

| Outcome | Condition |
|---|---|
| `verified` | `doc_result=authentic` ∧ `doc_score ≥ 0.90` ∧ `liveness_result=pass` ∧ `liveness_score ≥ 0.90` ∧ `face_result=match` ∧ `face_score ≥ 0.90` ∧ no duplicate signal ∧ `is_adult` ∧ CI not expired |
| `retry` | capture problem (`doc_result=unreadable`, blurry), or the first liveness `fail`, which is retried with an active challenge. Max 3 attempts, then `review` |
| `review` | everything else: any score in [0.60, 0.90), `doc_result=suspicious`, a second liveness fail, any duplicate signal, minor, expired CI, 3 vendor timeouts |
| `rejected` | **never automatic.** Only through two reviewers (§12.5) |

**Mock scenarios** (§1.2; selected by `mock_scenario`, dev/test only):

| `mock_scenario` | Vendor result | Auto outcome | Borrower sees |
|---|---|---|---|
| `pass` | doc 0.96 authentic, liveness 0.97 pass, face 0.95 match | `verified` | "¡Listo! Verificamos tu identidad. ✓" |
| `low_confidence` | face 0.72 match | `review` (`LOW_FACE_SCORE`) | "Estamos revisando tus datos con una persona. Te avisaremos en 2 días hábiles." |
| `fail_liveness` | liveness 0.10 fail (spoof) | `retry` with active challenge; the second fail ⇒ `review` (`LIVENESS_FAILED_TWICE`) | "No pudimos ver que eras tú en vivo. Vamos a intentarlo con unos movimientos." |
| `fail_document` | doc 0.41 suspicious | `review` (`DOC_SUSPICIOUS`) | review copy |
| `duplicate_ci` | extracted CI = another persona's CI | `review` (`DUPLICATE_CI`) + duplicate case | review copy |
| `duplicate_face` | face cluster = a persona's cluster | `review` (`DUPLICATE_FACE`) + duplicate case | review copy |
| `high_risk` | vendor `risk=high` | active challenge required, then `pass` | prompts screen |
| `vendor_timeout` | 3 timeouts (adapter timeout 20 s, §3.7) | `review` (`VENDOR_TIMEOUT`) | "Puedes cerrar. Te avisaremos por WhatsApp." |
| `minor` | DOB ⇒ 17 years | `review` (`UNDERAGE`) | review copy |

The mock never inspects pixels. It only checks size and type. The extracted identity comes from `mock/identities.ts` (`mock_identity`), so personas stay consistent with `src/contracts/personas.ts`.

### 12.3 Passive vs active liveness (`identity_checks.liveness_mode`, `risk_level`, `risk_reasons`)

Passive by default. **Active** if any of these holds (each is recorded as a `risk_reasons` code):

| Code | Condition |
|---|---|
| `VENDOR_HIGH_RISK` | the vendor flags `high_risk` |
| `DEVICE_REUSED` | this `device_hash` started a signup for another phone in the last 30 days (`device_events`) |
| `IP_VELOCITY` | ≥ 3 signups from the same IP day-prefix in 10 min (outside an active `signup_days` window with a promoter ticket) |
| `PRIOR_LIVENESS_FAIL` | a previous check of this borrower failed liveness |
| `RECOVERY_LIVENESS` | purpose `recovery` by liveness only (§6.1, always active) |
| `RECENT_PHONE_CHANGE` | phone changed or account recovered in the last 30 days |

### 12.4 Duplicate detection across all profiles (§1.3, §1.4 K)

| Signal | Check (all blind-index or HMAC equality; plaintext never compared) | Where |
|---|---|---|
| CI | `extracted_ci_bidx` = `borrower_identity.ci_bidx` of another non-deleted borrower, or = `extracted_ci_bidx` of another open check | on vendor result |
| Face | `face_cluster_bidx` equal to another borrower's latest check | on vendor result |
| Phone | the signup phone equals a `phone_changes.new_phone_bidx` pending or completed for **another** borrower in the last 90 days (live accounts are already unique via `borrowers_phone_live`) | at signup and on vendor result |
| Device | the `device_hash` is bound to ≥ 1 other non-deleted borrower | at signup / device bind |

**Effect:**
1. Append `{kind, other_borrower_id}` to `identity_checks.duplicate_signals`.
2. Create `duplicate_cases(kind, borrower_ids)` and a review item in queue `duplicate`.
3. The auto outcome becomes `review`.

**Reviewer decisions:**
- `not_duplicate` (one reviewer; for example, a shared family phone confirmed in person) ⇒ the check continues to its normal outcome.
- `confirmed_duplicate` (two reviewers, adverse) ⇒ the **newer** account becomes `restricted`, its consent capability is blocked, and fraud flag `duplicate_identity` is raised already `confirmed`. Copy: "Ya existe una cuenta con tu carnet. Ve a una agencia de Banco A o al stand de tu gremio con tu carnet." This is the recovery path for the real owner.
- The other borrower is never told who matched. Case screens show only masked hints.

### 12.5 Review queue and the two-reviewer rule (queue `identity`; handler in `src/modules/onboarding/review.tsx`)

- **Item reason codes:** `LOW_FACE_SCORE`, `LOW_DOC_SCORE`, `DOC_SUSPICIOUS`, `LIVENESS_FAILED_TWICE`, `VENDOR_TIMEOUT`, `UNDERAGE`, `CI_EXPIRED`, `DUPLICATE_CI`, `DUPLICATE_FACE`, `DUPLICATE_PHONE`, `DUPLICATE_DEVICE`.
- **Reviewer screen.** It is reachable only after "Tomar siguiente"; there is no search (§15.5). It shows:
  - the CI front/back and selfie display copies (metadata-stripped, served like §11.4);
  - vendor scores and liveness mode;
  - the extracted name and CI, masked except the last 3 digits until "Mostrar" (logged unmask, §15.3);
  - the age check;
  - duplicate candidates as masked hints ("Otra cuenta creada el 03/10, ***45").

  Opening the item writes the access event first (`staff.review.view`, visible to the borrower: "Personal de Perfil Alto (revisión de identidad) vio tus fotos del carnet").
- **Decisions:**
  - `verify` (1 reviewer): writes `borrower_identity` (tier `verified`, source `kyc_vendor`).
  - `request_retry` (1 reviewer, with a reason that picks the borrower copy).
  - `reject` (**2 reviewers** with equal decisions, enforced by trigger `review_two_person()` and the CHECK `second_reviewer_id <> first_reviewer_id`). Reason codes: `REJ_DOC_FAKE`, `REJ_FACE_MISMATCH`, `REJ_SPOOF`, `REJ_UNDERAGE`, `REJ_DUPLICATE`. Copy: "No pudimos verificar tu identidad. Puedes ir a una agencia de Banco A o al stand del gremio con tu carnet."
  - Disagreement between the two reviewers ⇒ the item returns to `open` at priority 1 with reason `DISAGREEMENT`. Neither of them can take it again.
- **SLA:** 2 business days (`sla_due_at`). Breach ⇒ console home counter (not an alert).

### 12.6 Biometric retention (NN-7, §1.4 B)

- **Kept** for the life of the account: `identity_checks` scores, results, `vendor_ref`, decision and reviewer ids. Then the summary goes into `retained_identities.kyc_summary` (§10.13.3).
- **Raw images:**
  - stored in `kyc-raw`, each under its own image DEK wrapped by the borrower DEK;
  - `identity_images.delete_after = identity_checks.created_at + 90 d` (config `retention.kycRawDays`, §4.8);
  - `legal_hold=true` while a related review, complaint or duplicate case is open; it is released when that closes.
- **Purge job** `onboarding.kyc_purge_raw` (daily 03:00), per image:
  1. destroy the image DEK (`image_dek_wrapped := NULL`);
  2. delete the object;
  3. set `deleted_at`;
  4. call `KycVendor.deleteMedia(vendorRef)`. The mock records it; in production the DPA requires vendor-side deletion within 30 days.

  `identity_checks.media_deleted_at` is set when all images of the check are gone. Audit `kyc.images.purged` is visible to the borrower: "Borramos las fotos de tu carnet y tu cara, como prometimos".
- **Never used for anything else:**
  - a static check allows reads of `identity_images` only in `src/modules/onboarding/**` (review handler, vendor submit, purge);
  - lenders have no grant at all (§4.6);
  - the vendor DPA forbids training on our images (§23).
- **NN-07** advances the fake clock 91 days and asserts the objects are gone, the DEKs are NULL, the match result and vendor ref remain, and a decrypt attempt fails.

### 12.7 NIT, legal capacity, CI validity

- **NIT** is optional ("¿Tienes NIT? (opcional)"). It is stored as `borrower_identity.nit_enc`, `self_reported`, never verified and never required. It is shown as "Declarado por ti" and is not part of `identity:verified`.
- **Legal capacity (§1.6):** `is_adult` = 18+ years at check time, from the vendor's DOB. A minor ⇒ review `UNDERAGE` ⇒ two-reviewer reject `REJ_UNDERAGE` ("Necesitas tener 18 años o más."). No data beyond the check is kept for minors: the deletion executor runs immediately after rejection.
- **Expired CI** ⇒ review `CI_EXPIRED`. The reviewer may verify if counsel's policy accepts recently expired CIs (config `kyc.acceptExpiredDays`, default 0).

### 12.8 Gremio promoter tickets (§1.4 G "whether the people they helped finished")

- `/g/fichas/nueva` issues a ticket `0042` (per-gremio sequence) with a QR to `/crear?ficha=<gremio>-0042`, inside `platform.system('onboarding.promoter_ticket_issue', …)` (no request role may insert `promoter_tickets`).
- At signup `ticket_link()` sets `promoter_tickets.borrower_id`.
- `onboarding` keeps `status_cached` up to date: `issued` → `started` → `identity_pending` → `completed` (KYC `verified` + basic info done) → `expired` (30 days without completion).
- `promoter_ticket_list()` returns only `ticket_no`, status and date. Promoters see "Ficha 0042 · completó su registro ✓" and per-signup-day counts, never names, phones or CI.

### 12.9 Acceptance tests (`src/modules/onboarding/test/`)

- `kyc-scenarios.test.ts`: every mock scenario ⇒ the outcome and copy in §12.2; never an automatic `rejected`.
- `liveness-mode.test.ts`: each `risk_reasons` code switches to active; the default is passive.
- `duplicates.test.ts`: CI / face / phone / device signals ⇒ duplicate case + review; the masked hints contain no PII.
- `review-two-person.test.ts`: one reviewer cannot reject; the same reviewer cannot be the second (DB error); disagreement ⇒ reopened.
- `biometric-purge.test.ts`: as in NN-07 above, plus legal hold blocks the purge.
- `own-phone.test.ts`: KYC capture on a staff-marked device ⇒ refused.
- `promoter-view.test.ts`: the promoter list exposes only ticket_no / status / date (the column set is asserted).
- `f1-budget.test.ts`: signup → verified uses ≤ 9 screens, ≤ 12 POSTs and pages within §10.9 budgets (supports the "≤ 10 min on 3G" target, §2.4 F1).

---

## 13. Income certificate and verification page (F3; §1.4 F outgoing) — module `outputs`

### 13.1 When a certificate can be issued

- **Triggers** (`certificates.issue_reason`):
  - `borrower_request`: `/s/constancia` → [Crear constancia];
  - `consent_grant`: auto-issued when a grant includes `certificate:signed` (event handler, `app_system`);
  - `rebuild`: at reapply time (§10.13.1).
- **Preconditions:**
  - `borrower_identity` exists (KYC verified);
  - `borrowers.status = 'active'`;
  - the current `income_summaries` row has ≥ 3 months whose tier is `verified` or `self_reported`+`document_attached`.

  Otherwise: "Para tu constancia necesitamos al menos 3 meses de ingresos verificados o con documento. [Cómo conseguirlos]".
- **Limits:** at most 3 issues per borrower per day. A new issue marks the previous active version `superseded` (`superseded_by`).

### 13.2 Snapshot: what the certificate states (and nothing else)

Only **Verified** data and **self-reported data with documents attached** (F3). Obligations, essentials, business type, plain self-reports and the ceiling are **not** on the certificate.
```json
{ "v": 1, "certificate_id": "CRT-7K2M9QXD3F", "version": 2, "plane": "BO-B",
  "holder": { "full_name": "Juana Mamani Quispe", "ci_masked": "****012 LP", "tier": "verified", "verified_at": "2026-10-01" },
  "income": { "algo_version": "income-summary-v1", "summary_inputs_hash": "b51c…",
    "months": [ { "month": "2026-09", "centavos": 1440000, "tier": "verified", "evidence": null, "source": "bancoa_pull" } ],
    "excluded_shock_months": ["2026-05", "2026-06"],
    "median_centavos": 1340000, "best": { "month": "2026-09", "centavos": 1440000 }, "worst": { "month": "2026-02", "centavos": 1260000 },
    "variation": "poco", "tier_mix": "verified" },
  "issued_at": "2026-10-12T14:32:05.123Z", "expires_at": "2026-11-11T14:32:05.123Z",
  "issuer": { "name": "Perfil Alto (piloto El Alto)", "signer": "dev_p12", "certified": false },
  "notice_es": "Muestra cobros por QR. No es una evaluación de crédito ni un puntaje." }
```
- `snapshot_hash = SHA-256(JCS(snapshot))` (§5.8). It is stored with `snapshot_enc` (`ENC(b)`).
- `public_summary = {holder_initials, ci_last3}` is the only holder data `/verificar` may show.
- The integrity code is the first 16 hex characters of `snapshot_hash` in groups of 4 (`3F9A 81C2 77D0 1B4E`). It is printed on the PDF and shown by `/verificar`.

### 13.3 PDF layout (A4 portrait, 1 page, ≤ 60 KB; pdf-lib with the standard Helvetica font, WinAnsi covers á é í ó ú ñ ¿ ¡)

```
┌───────────────────────────────────────────────────────────────────────┐
│ [DEV] DOCUMENTO DE PRUEBA — FIRMA NO CERTIFICADA         (red banner)  │
│ CONSTANCIA DE INGRESOS                    N° CRT-7K2M9QXD3F · versión 2 │
│ Perfil Alto · piloto El Alto                                            │
│ Titular: Juana Mamani Quispe   CI ****012 LP   ✓ Verificado 01/10/2026  │
│ Cobros por QR (Bs)   Mes        Monto      Nivel                        │
│                      sep 2026   14.400     Verificado (Banco A)        │
│                      …          …          …                            │
│                      may–jun 2026  meses de bloqueo: no se usan         │
│ Ingreso típico al mes: Bs 13.400 · Mejor mes: sep Bs 14.400 ·           │
│ Peor mes: feb Bs 12.600 · Variación: poca                               │
│ Niveles: Verificado = confirmado en la fuente · Declarado, con          │
│ documento = extracto revisado, no confirmado en la fuente               │
│ Emitida 12/10/2026 · Válida hasta 11/11/2026                            │
│ [QR]  Verifica en https://localhost:3000/verificar con el código que    │
│       te dé la persona titular. Código de integridad: 3F9A 81C2 77D0 1B4E│
│ Firmado digitalmente por: Perfil Alto DEV — firma NO certificada        │
│ No es un puntaje ni una evaluación de crédito. Nunca pedimos dinero.    │
└───────────────────────────────────────────────────────────────────────┘
```
- The QR is drawn as vector modules: `QRCode.create(url, { errorCorrectionLevel: 'M' })`, then one `drawRectangle` per dark module, ≥ 25 mm wide. It encodes `https://<web-origin>/verificar/CRT-7K2M9QXD3F` **without** the share code.
- Months show their tier label. `self_reported_doc` months read "Declarado, con documento".

### 13.4 Signing (outside DB transactions; §2.4)

1. **tx 1** (borrower request: `app_borrower`; auto issue: `app_system`):
   - read the identity (`IdentityService`) and the current summary (`ProfileService`);
   - check the preconditions;
   - build the snapshot;
   - allocate `certificate_id` and `version`.
2. **Render:** pdf-lib draws the page. Then `pdflibAddPlaceholder({ pdfDoc, reason: 'Constancia de ingresos Perfil Alto', contactInfo: 'soporte@perfilalto.example', name: 'Perfil Alto', location: 'El Alto, Bolivia', signatureLength: 8192 })`, `save({ useObjectStreams: false })`.
3. **Sign:** `SignatureProvider.sign(pdfBytes)` → `{ signedPdf, signerCertFingerprint, certified }`. Dev: `new SignPdf().sign(pdfBytes, new P12Signer(p12, { passphrase }))` with the vault PKCS#12 `CN=Perfil Alto DEV — firma NO certificada, O=Perfil Alto (DEV), C=BO` (RSA-2048, SHA-256, `adbe.pkcs7.detached`). Production: AGETIC or a private certifier through the same interface (PAdES B-T with a TSA timestamp; §26).
4. **Store:** `pdf_sha256 = SHA-256(signedPdf)`, then WORM `put` to `certificates/<borrower>/<certificate_id>-v<version>.pdf` (retain 10 y).
5. **tx 2** (always `app_system`, which holds the INSERT grants on `certificates` and `share_codes`):
   - insert `certificates` (`active`, `public_summary`) and supersede the previous version;
   - `ShareCodeService.issueForCertificate()` (§13.5);
   - audit `certificate.issued` (visible: "Creaste tu constancia CRT-…");
   - event `certificate.issued`.

   If tx 2 fails, the WORM object is orphaned. It is encrypted under the borrower DEK, so it dies with the account, and it is logged `certificate.orphan_object`.

`test/…/signature.test.ts` parses `/ByteRange` and verifies the PKCS#7 with node-forge against the dev cert. Flipping one byte ⇒ invalid. `certified:false` appears in the PDF banner, the API metadata (§8.3) and `/verificar`.

### 13.5 Share code and QR

- **One code per certificate:** `XXXX-XXXX` (8 Crockford characters, 40 bits, §5.7), created as **two** `share_codes` rows with the same plaintext code: `certificate_verify` (with `certificate_id`) and `lender_lookup`. The HMACs differ by purpose. The borrower handles one code: a landlord types it at `/verificar`, and a Banco A officer types it at `/p/buscar` (§9.3).
- **Lifetime:** it expires with the certificate. "Cambiar código" revokes both rows and issues a new pair. "Anular constancia" (`/s/constancia/:id/anular`, session + confirmation screen; a safety action, so no PIN) revokes the certificate and both codes.
- **Share screen** (`/s/constancia/:id/compartir`):
  - the code in 32 px;
  - the link `https://<web>/verificar/CRT-7K2M9QXD3F?code=K7M2-9QXD`;
  - a QR of that link, to show in person;
  - [Compartir por WhatsApp], a `wa.me` text **written and sent by the borrower**: "Te comparto mi constancia de ingresos de Perfil Alto. Revísala en <link>".

  The copy warns: "Quien tenga este código podrá ver que tu constancia es auténtica. Compártelo solo con quien tú quieras."
- **Code in URLs:** `Referrer-Policy: no-referrer` on every page, the logger redacts the `code` query parameter, and responses are `no-store`.

### 13.6 `/verificar` (public; `app_public`; routes `ROUTES.web.verify*`)

| Route | Behavior |
|---|---|
| `GET /verificar` | form: N° de constancia + código + optional "Subir el PDF que recibiste" (PDF ≤ 5 MB; hashed in memory, never stored) |
| `GET /verificar/:certificateId` | the form with the number pre-filled; with `?code=` it verifies immediately (spec §2.8). A read with an audit side effect, like every data access; no session, so no CSRF surface |
| `POST /verificar/:certificateId` | code + optional PDF → result page |
| `Accept: application/json` on either | JSON result (channel `json`) |

**One SQL entry point:** `public_verify_certificate(p_public_id, p_code_hmac, p_file_sha256, p_channel, p_ip_hmac, p_ua_family)`, `SECURITY DEFINER`, EXECUTE for `app_public` only. It:
1. looks up the certificate and its active `certificate_verify` code;
2. on a bad code calls `share_code_attempt()` (≥ 10 bad codes in 1 h ⇒ locked 1 h);
3. inserts `certificate_verifications`;
4. returns `(result, borrower_id, issued_at, expires_at, public_summary, snapshot_hash, file_match)` **to the server only**.

In the same transaction the server appends the audit event (§13.7). An unknown certificate id and a bad code return the **same** response, so certificate ids and codes cannot be probed.

| Result | Page (es) | JSON `result` |
|---|---|---|
| authentic | "✓ **Constancia auténtica.** Titular: J. M. Q. · CI termina en 012. Emitida 12/10/2026, válida hasta 11/11/2026. Código de integridad 3F9A 81C2 77D0 1B4E: compáralo con el del PDF." (+ "Firma de prueba, no certificada" in dev) | `authentic` |
| PDF uploaded, hash = `pdf_sha256` | "✓ El archivo es idéntico al original." | `file_match: true` |
| PDF uploaded, hash differs | "✗ **El archivo NO es igual al original.** Puede haber sido modificado." | `file_match: false` |
| expired | "Esta constancia venció el 11/11/2026. Pide una nueva a la persona titular." | `expired` |
| revoked / shredded | "La persona titular anuló esta constancia." | `revoked` |
| superseded | "Hay una versión más nueva. Pide la constancia actualizada." | `superseded` |
| unknown id or bad code | "No pudimos verificar. Revisa el número de constancia y el código." | `not_verified` |
| locked | "Demasiados intentos. Intenta otra vez en una hora." | `locked` |

- JSON: `{ certificate_id, result, issued_at?, expires_at?, holder_initials?, ci_last3?, integrity_code?, signature: { certified }, file_match }`. Fields marked `?` appear only for `authentic`.
- **Names:** the public JSON and the `certificate.verified` event use `VerifyResult` (§20.6). The stored `certificate_verifications.result` says `bad_code` where the public result is `not_verified` (an unknown certificate id writes no row), and a `shredded` certificate is reported as `revoked`.
- **Never shown:** income values, months, full name, CI, phone, borrower id. The PDF the verifier holds carries the values; the page only proves authenticity (§1.4 F "minimal data").
- **Rate limits:** 30 verifications per IP day-prefix per hour; the 10-per-hour bad-code lock per certificate. The lock is a residual DoS risk for a certificate whose number leaked; it is accepted, and A23-style counters are shown on the console metrics page.

### 13.7 Verification logging visible to the borrower

- Every verification ⇒ a `certificate_verifications` row **and** an audit event `public.certificate.verified` (category `data_access`, `actor_type='public'`, `actor_label='Alguien con tu código'`, `visible_to_borrower=true`, `details.result`).
- Access log line: "Alguien revisó tu constancia CRT-7K2M… (auténtica) · 12/10 18:05". Bad-code attempts are summarized: "3 intentos con un código equivocado hoy". No IP or device data is shown.
- `/s/constancia/:id` lists "Quién revisó tu constancia": date, time, result and channel ("web" / "sistema").
- Notification `CERTIFICATE_VERIFIED`, at most 1 per certificate per day (`dedupe_key = cert:<id>:<date>`).

### 13.8 Validity and lifecycle

- `expires_at = issued_at + 30 d` (config `certificate.validityDays`). Every read checks the dates directly; the hourly `outputs.certificate_expire` job only flips `status`.
- Status transitions: `active` → `expired` | `revoked` | `superseded`, and any of them → `shredded` (account deletion; the object becomes unreadable through the destroyed borrower DEK).
- **Downloads:**
  - Borrower: `/s/constancia/:id/descargar`, step-up `certificate.download` (spec §1.4 A "download the full certificate"), `Content-Disposition: attachment`, `no-store`, audit `borrower.certificate.download`.
  - Lender: API/portal only with scope `certificate:signed` (§8.3, §9.1), audited as `data_access`.

### 13.9 Acceptance tests (`src/modules/outputs/test/certificates/`)

- `eligibility.test.ts`: < 3 usable months ⇒ refused with the copy; self-reported-only months are excluded from the snapshot.
- `snapshot.test.ts`: the snapshot has no obligations, essentials, business or ceiling; the hash is stable (JCS vector).
- `signature.test.ts`: as in §13.4.
- `verify.test.ts`: every result row of §13.6; unknown id ≡ bad code (byte-identical bodies); the lock after 10 bad codes; the PDF hash match and mismatch; JSON omits values for non-authentic results.
- `verify-logging.test.ts`: each verification ⇒ an audit row visible to the borrower in the same transaction; notification coalescing.
- `share-code.test.ts`: one plaintext code ⇒ two rows; officer lookup works; "Cambiar código" revokes both.
- `pdf-weight.test.ts`: ≤ 60 KB, 1 page, contains "NO CERTIFICADA" in dev.

---

## 14. Affordability ceiling v0 — "cuota máxima segura" (§2.5, §1.4 L) — module `outputs`

### 14.1 What it is, and what it is not

- **Definition.** The maximum monthly installment a borrower could keep paying, on top of essentials and existing debts, through a shock **twice as bad as the worst past scenario**. It is shown to the borrower (`/s/techo`) and to the lender (portal, API `…/ceiling`). **The lender keeps the final decision.**
- **Not a score.** The output is a money amount with reasons. There are no points, grades, ranks, percentiles or probabilities, and no comparison with other borrowers. A static test forbids `score|rating|grade|probability|rank|percentile` in every outward schema (§1.4). Every surface carries "Esto no es un puntaje. La decisión es de la entidad." Whether this counts as an affordability tool or as bureau scoring is open decision §26 (counsel).
- **Transparent and versioned.** Pure function `computeCeiling(inputs, params)` in `src/modules/outputs/ceiling/model.ts`: no I/O, no clock, no randomness, integer arithmetic only. A static check limits its imports to `./intmath.ts`. Model `ceiling-v0.1.0`; parameter set `bo-b-2026-10-01` (`ceiling_param_sets`).

### 14.2 Inputs and their tiers

| Input | Source | Tiers accepted → treatment |
|---|---|---|
| Monthly QR income | `data_items` `income.qr_month` (the months selected by `income-summary-v1`, §11.9) | `verified` × 1.00; `self_reported` + `document_attached` × 0.85; `self_reported` alone × 0 (excluded); `downgraded` × 0 |
| Variability | the same months | sample σ of the weighted values |
| Business costs | `data_items` `business.costs_month` (latest active) | `self_reported`; the larger of declared and the business-type floor |
| Essentials | `essentials` (current) | `self_reported`; food, transport and utilities are raised to the benchmark p10 (`benchmarks`, tier `third_party`) for the household size |
| Obligations | `obligations` (`status='active'`) | `verified` (Banco A pull) wins over a conflicting self-report (`conflict_verified`); pasanaku with `rounds_left = 0` counts 0 |
| Savings buffer | `data_items` `savings.balance` | `verified` × 1.00; `self_reported` × 0.50; × 0 while `data_quality_flag` is active |
| Reference shock | `shock_periods` `blockade-2026-05` (55 days, depth 0.55) | `third_party`: excludes months and calibrates the stress |
| Worst inflation episode | parameter `infl_worst` | `third_party` |

### 14.3 Parameters (`content/reference/ceiling-params.bo-b-2026-10-01.json`; synthetic placeholders until Banco A's risk team calibrates them, §26)

| Key | Value | Meaning / calibration |
|---|---|---|
| `window_months` / `min_months` / `lookback_months` | 6 / 3 / 12 | base window of non-shock months |
| `w_verified` / `w_doc` / `w_self` | 1 000 000 / 850 000 / 0 ppm | tier weights (Verified outweighs self-reports, §1.3) |
| `lambda` | 500 000 ppm | volatility haircut: Y_adj = median − 0.5 σ |
| `ref_shock_days` / `ref_shock_depth` | 55 / 550 000 ppm | May–June 2026 blockade: ≈ 55 days at 55 % income loss ⇒ m_ref = 0.995 months of net income |
| `days_per_month_x10` | 304 | 30.4 days |
| `k` | 2 000 000 ppm | **"2× the worst past scenario"** |
| `stress_months_cap` | 6 000 000 ppm | at most 6 months of lost net income |
| `infl_worst` | 60 000 ppm | worst past excess inflation of food + transport over 12 months (placeholder; calibrate with Banco A on the 2024–2026 series) ⇒ stressed p = 2 × 6 % = 12 % |
| `theta` | 750 000 ppm | at most 75 % of the stressed annual surplus may go to installments |
| `horizon_months` | 12 | stress horizon H |
| `savings_w_verified` / `savings_w_self` | 1 000 000 / 500 000 ppm | — |
| `cost_floor` (ppm of income) | abarrotes 750 000 · comida_preparada 550 000 · ropa_textiles 600 000 · verduras_frutas 650 000 · carne_pollo 750 000 · servicios 400 000 · artesania 500 000 · otro 650 000 | minimum business costs by type |
| `benchmark_version` | `bo-b-2026-10` | p10 floors (Bs): food 600 / 1 000 / 1 300 for households of ≤ 2 / 3–4 / ≥ 5; transport 100 / 150 / 200; utilities 70 / 100 / 120 |
| `default_term_months` / `default_annual_rate` | 12 / 180 000 ppm | amounts shown by default; lenders may ask for terms of 3–36 months and rates of 0–60 % |
| `round_installment` / `round_amount` | 1 000 / 10 000 centavos | floor to Bs 10 / Bs 100 |
| `reason_min_impact` / `positive_min_impact` | 5 000 / 1 000 centavos | Bs 50 / Bs 10 (§14.6) |
| `cv_variable` / `informal_high` / `debt_high` / `essentials_high` | 150 000 / 250 000 / 400 000 / 800 000 ppm | reason thresholds |

A parameter set is an immutable row. Activation goes through `settings_change_requests(kind='ceiling.params_activate')`: compliance officer requests, security officer approves, with fresh assertions. `approved_ref` must cite Banco A's risk sign-off before `pilot` boots (§3.6). Activation emits `ceiling.params_activated`, and every current result is recomputed; old rows become `superseded`.

### 14.4 Exact formula (integer centavos; ratios in ppm)

Notation: `fdiv` = floor division; `mulp(m, r) = fdiv(m × r, 10^6)`; `isqrt` = floor integer square root (BigInt).

1. **Base months.** Take the months of `income-summary-v1` (§11.9), newest first. For each month, `x_m = Σ_components mulp(value_c, w_tier(c))`. `base` = the newest 6 months that are not shock months and have `x_m > 0`, within 12 months. If `|base| < 3` ⇒ `C = 0`, reason `DATOS_INSUFICIENTES`; stop.
2. **Center and spread.**
   - `Y_med` = median(x); with an even count, `fdiv(a + b, 2)` of the two middle values.
   - `n = |base|`; `σ = isqrt(fdiv(n·Σx² − (Σx)², n·(n − 1)))`; `cv = fdiv(σ·10^6, fdiv(Σx, n))`.
3. **Haircut:** `Y_adj = max(min(x), Y_med − mulp(σ, lambda))`.
4. **Business costs:** `BC = max(costs_declared ?? 0, mulp(Y_adj, cost_floor[business_type]))`. Net income `Y_net = Y_adj − BC`.
5. **Essentials:**
   - `food' = max(food, p10_food(hh))`, and the same for `transport'` and `utilities'`;
   - `housing` = rent only when `housing_mode='rent'` (anticrético, own house and family housing count 0);
   - `E = housing + food' + transport' + utilities' + school + health`;
   - `E_sens = food' + transport'` (the inflation-sensitive part).
6. **Obligations:** `O = Σ monthly_equiv` (§10.4 multipliers: daily 26, weekly 52/12, biweekly 26/12, monthly 1, applied as `fdiv(amount × num, den)`). `O_inf` = the same sum over `formality='informal'`.
7. **Savings:** `S = Σ mulp(balance, savings_w(tier))`.
8. **Worst scenario, doubled:**
   - `m_ref = fdiv(ref_shock_depth × ref_shock_days × 10, 304)` → 995 065 ppm;
   - `m_obs = Σ over shock months s in the lookback of max(0, fdiv((Y_med − x_s)·10^6, Y_med))` (the borrower's own blockade loss; `x_s` uses weight 1 if the tier weight is 0);
   - `m_stress = min(stress_months_cap, mulp(max(m_ref, m_obs), k))`;
   - `p = mulp(k, infl_worst)` → 120 000 ppm.
9. **Stressed annual buffer:** `surplus = Y_net − E − O`; `A = H·surplus − mulp(m_stress, Y_net) − H·mulp(E_sens, p) + S`.
10. **Ceiling:** if `surplus ≤ 0` or `A ≤ 0` ⇒ `C = 0`, reason `SIN_MARGEN`. Otherwise `C_raw = fdiv(mulp(A, theta), H)` and `C = C_raw − (C_raw mod 1 000)` (floor to Bs 10).
11. **Maximum amount** for term `t` and annual rate `R`:
    - `r = fdiv(R·10^6, 12)` (scale 10^12);
    - iterate `d₀ = 10^12`, `d_i = fdiv(d_{i−1}·10^12, 10^12 + r)`, `F = Σ_{i=1..t} d_i`;
    - `PV = fdiv(C·F, 10^12)`, floored to Bs 100. For `R = 0`, `PV = C·t`.

Stored amounts: terms 6, 12, 18 and 24 months at the default rate. Other terms or rates (`/p/clientes/:id/techo?plazo=&tasa=`, API `?term_months=&annual_rate=`) are computed on the fly from `C` with step 11. They are logged and not stored.

### 14.5 Outputs

`{ max_installment_centavos, amounts[{term_months, annual_rate, max_amount_centavos}], reasons[{code, text_es, impact_centavos?}], input_tiers{income, essentials, obligations, savings}, model_version, params_version, inputs_hash, computed_at, notice_es }`. This is the API shape of §8.3 and the source of the portal panel (§9.4).

Borrower page `/s/techo` (owner `outputs`):
> **Tu cuota máxima segura: Bs 940 al mes.**
> Es lo que podrías seguir pagando aunque llegue una crisis **dos veces peor** que los bloqueos de 2026, después de tus gastos y deudas.
> Con 12 meses, un crédito de hasta **Bs 10.200** (tasa 18 % al año).
> **No es un puntaje. Banco A decide.**
> Por qué: (reason lines) · [🔊 Escuchar] · [¿Cómo lo calculamos?]

"¿Cómo lo calculamos?" shows every step with the borrower's own numbers, in words ("Tus ventas típicas: Bs 13.400 · Costos de tu negocio: Bs 7.195 · Gastos de tu casa: Bs 2.760 · Deudas: Bs 733 · Crisis: 2 meses sin ganar …").

### 14.6 Reason codes (`src/contracts/vocab.ts → CEILING_REASONS`)

**Selection:**
- every **context** reason whose condition holds;
- the **limiting** reasons, ranked by counterfactual impact `ΔC = C(with the factor neutralized) − C`: the top 3 with `ΔC ≥ Bs 50`. When `C = 0`, terminal reasons come first and the rest are shown without ranking;
- `AHORROS_AYUDAN` if `ΔC ≥ Bs 10`;
- at most one **info** reason, in the priority order of the table.

The reason codes are stored in `ceiling_results.reason_codes`.

| Code | Kind | Condition | Counterfactual | Text (es) | Rebuild tasks (§10.13.1) |
|---|---|---|---|---|---|
| `ESCENARIO_DE_CRISIS` | context | always | — | "Calculamos como si viniera una crisis dos veces peor que los bloqueos de 2026." | — |
| `MESES_BLOQUEO_EXCLUIDOS` | context | ≥ 1 shock month in the lookback | — | "No usamos {meses} para tu ingreso normal. No te perjudican." | — |
| `DATOS_INSUFICIENTES` | terminal | `|base| < 3` | — | "Necesitamos al menos 3 meses de ingresos verificados o con documento." | connect_bancoa, upload_statements, keep_qr_collection |
| `SIN_MARGEN` | terminal | `surplus ≤ 0` or `A ≤ 0` | — | "Hoy tus gastos y deudas son iguales o mayores que lo que te queda de tus ventas." | check_essentials, update_obligations |
| `DEUDAS_INFORMALES_ALTAS` | limiting | `O_inf ≥ 25 % × (Y_net − E)` and `Y_net > E` | `O_inf = 0` | "Tus deudas informales (prestamista, familia, proveedor, pasanaku) son altas para tu ingreso." | reduce_informal_debt, update_obligations |
| `DEUDAS_ALTAS` | limiting | `O ≥ 40 % × (Y_net − E)`, or `Y_net ≤ E` with `O > 0` | `O = 0` | "Tus pagos de deudas ocupan mucho de tu ingreso." | update_obligations |
| `INGRESOS_SIN_VERIFICAR` | limiting | some base month weighted < 1.00 | all weights 1.00 | "Parte de tus ingresos no está confirmada en la fuente, por eso cuenta un poco menos." | connect_bancoa |
| `INGRESOS_VARIABLES` | limiting | `cv ≥ 0.15` | `lambda = 0` | "Tus ingresos cambian bastante de mes a mes." | keep_qr_collection, build_savings |
| `CRISIS_PROPIA_FUERTE` | limiting | `m_obs > m_ref` | `m_obs = 0` | "En los bloqueos tus ventas bajaron más que el promedio. Por eso calculamos una crisis más fuerte, para cuidarte." | build_savings |
| `COSTOS_NEGOCIO_TIPICOS` | limiting | the floor > declared costs (costs declared) | `BC = declared` | "Usamos el costo típico de tu tipo de negocio, porque es mayor que el que declaraste." | check_essentials |
| `GASTOS_BAJO_REFERENCIA` | limiting | any essential raised to p10 | declared values | "Algunos gastos de tu casa parecen bajos; usamos la referencia." | check_essentials |
| `GASTOS_ALTOS` | limiting | `E ≥ 80 % × Y_net` | — (shown only with `SIN_MARGEN`) | "Los gastos de tu casa ocupan casi todo lo que te queda de tus ventas." | check_essentials |
| `AHORROS_AYUDAN` | positive | `S > 0` | `S = 0` | "Tus ahorros para emergencias ayudan." | — |
| `NIVEL_REBAJADO` | info (1) | `data_quality_flag` active | — | "Por datos que no coincidían, tus documentos cuentan como «Declarado por ti» hasta el {fecha}." | monthly_checkin, connect_bancoa |
| `DATOS_EN_REVISION` | info (2) | an input item is `disputed`, or has an open correction or review | — | "Algunos datos están en revisión. El cálculo puede cambiar." | monthly_checkin |
| `POCOS_MESES` | info (3) | `3 ≤ |base| < 6` | — | "Tenemos pocos meses de ingresos. Con 6 meses el cálculo es más justo." | keep_qr_collection, upload_statements |
| `COSTOS_NO_DECLARADOS` | info (4) | no declared business costs | — | "No nos dijiste los costos de tu negocio; usamos un costo típico." | check_essentials |

Every rebuild plan also gets `keep_qr_collection` and `monthly_checkin`, and the lender's decision reason codes add the tasks of §9.5. Lender-facing labels are short forms in the portal ("deudas informales altas", "ingresos variables", …), matching the spec's examples.

### 14.7 Reproducibility

- **Inputs object** (JCS, stored as `ceiling_results.inputs_enc`):
  `{ model_version, params_version, as_of, income:{summary_id, months:[{month, items:[{id, centavos, tier, evidence}], shock}]}, business:{type, costs:{id, centavos, tier}|null}, essentials:{id, household_size, housing_mode, amounts, benchmark_version}, obligations:[{id, kind, formality, monthly_equiv_centavos, tier}], savings:[{id, centavos, tier}], flags:{data_quality_flag, items_in_review} }`.
- `inputs_hash = SHA-256(JCS(inputs))`. The outputs go to `outputs_enc`, together with `reason_codes`, `model_version` and `params_version`. Recompute jobs are keyed `(borrower, inputs_hash)` (§3.5), so identical inputs never produce a second row.
- **Replay:** `npm run ceiling:replay -- --id <ceiling_result_id>` (`src/modules/outputs/cli/ceiling-replay.ts`) decrypts the inputs, recomputes with the recorded parameter version and exits 1 on any difference. Used by tests, by counsel or ASFI reviews, and in borrower disputes.
- **Golden vectors** (`src/modules/outputs/ceiling/test/vectors.json`): the three personas below plus edge cases (exactly 3 months; all months shocks; a pasanaku turn already received; rate 0; cap reached; negative surplus). They are normative. The figures in §14.10 are the same numbers rounded to Bs 0.01.

### 14.8 DS 5630 and shock periods (§1.4 L)

- **Excluded from the base:** months overlapping a `shock_periods` row of kind `blockade` never enter the base income. The blockade calibrates the stress (`m_ref`, and `m_obs` when worse) but never lowers "ingreso típico". Copy: "No te perjudican".
- **Repayments are not an input:** v0 has **no repayment input at all**. `reprogrammed_ds5630` is stored as a neutral status (§8.14). Every aggregate (dashboard §9.7, metrics, rebuild progress) counts it as neutral, never as `late` or `missed`. Test `ds5630-neutral.test.ts` asserts: (a) the ceiling inputs schema has no repayment field; (b) a borrower with only `reprogrammed_ds5630` reports gets the same C as one without reports; (c) the dashboard renders it grey and excludes it from the late counts.
- **Shown in context:** lender views tag shock months ("⛔ mes de bloqueo") and repayment reports whose period overlaps a shock (`shock_period_code`).
- **New shocks:** a new blockade is added through `settings_change_requests(kind='shock_period.add')` (two-person). Affected months are excluded automatically at the next recompute, and the console can raise contingency mode (§3.7) at the same time.
- **Never a proxy:** location is never an input. The model has no address, market or gremio input, so protest areas cannot become a proxy (§1.4 L). Static test: `inputs` has no key matching the forbidden-attribute list of §4.1.

### 14.9 Where it is computed and shown

- **Triggers:** `outputs.ceiling_recompute` on `profile.changed` (debounced 2 min), and on demand for `/s/techo`, the portal page, the API and rebuild check-ins (`computed_for`).
- **Lender reads:** `lend('ceiling')` (tier `derived`, §4.6), plus an access event naming scope `ceiling:derived`.
- **The ceiling is not on the certificate** (§13.2).

### 14.10 Worked examples (persona data in `src/contracts/personas.ts`; amounts in Bs)

| Step | Juana (Banco A client, verified) | Rosa (statements, document attached) | Mario (verified, thin margin) |
|---|---|---|---|
| Base months (×weight) | 14 400, 13 600, 13 100, 13 900, 13 200, 12 600 (×1.00) | 14 960, 10 880, 18 445, 13 515, 9 690, 16 830 (×0.85 of 17 600 … 19 800) | 4 800, 5 200, 5 000, 4 900, 5 100, 5 000 |
| Y_med / σ / cv | 13 400 / 637.70 / 0.047 | 14 237.50 / 3 382.81 / 0.241 | 5 000 / 141.42 / 0.028 |
| Y_adj | 13 081.15 | 12 546.10 | 4 929.29 |
| BC (declared vs floor) | max(6 000, 55 %) = 7 194.63 | floor 60 % = 7 527.66 | max(3 000, 65 %) = 3 204.03 |
| Y_net | 5 886.52 | 5 018.44 | 1 725.26 |
| E (E_sens) | 2 760 (1 650) | 2 150 (1 650; food raised 900 → 1 300) | 1 970 (1 300) |
| O (O_inf) | 733.33 (733.33) | 733.33 (733.33) | 450 (0) |
| S | 750 (1 500 × 0.5) | 0 | 0 |
| m_ref / m_obs / m_stress | 0.995 / 1.022 / 2.045 | 0.995 / 1.558 / 3.116 | 0.995 / 1.300 / 2.600 |
| surplus | 2 393.19 | 2 135.11 | −694.74 |
| A = 12·surplus − m_stress·Y_net − 12·0.12·E_sens + S | 15 055.68 | 7 605.78 | — |
| **C** | **940** | **470** | **0** |
| Max amount 6 / 12 / 18 / 24 m @ 18 % | 5 300 / **10 200** / 14 700 / 18 800 | 2 600 / 5 100 / 7 300 / 9 400 | 0 |
| Reasons (ΔC) | ESCENARIO_DE_CRISIS · MESES_BLOQUEO_EXCLUIDOS · COSTOS_NEGOCIO_TIPICOS (+740) · AHORROS_AYUDAN (+50) | ESCENARIO_DE_CRISIS · MESES_BLOQUEO_EXCLUIDOS · DEUDAS_INFORMALES_ALTAS (+550) · INGRESOS_SIN_VERIFICAR (+490) · INGRESOS_VARIABLES (+380) · COSTOS_NO_DECLARADOS | ESCENARIO_DE_CRISIS · MESES_BLOQUEO_EXCLUIDOS · SIN_MARGEN · GASTOS_ALTOS · DEUDAS_ALTAS |

Sensitivity of Juana / Rosa to `k`, for calibration talks with Banco A: k = 1 → 1 390 / 1 030; 1.5 → 1 160 / 750; **2 → 940 / 470**; 3 → 490 / 0.

### 14.11 Acceptance tests (`src/modules/outputs/test/ceiling/`)

- `vectors.test.ts`: golden vectors bit-exact, including each counterfactual ΔC above.
- `purity.test.ts`: same inputs ⇒ same outputs and `inputs_hash`; the model file imports nothing but `intmath.ts`; floats throw (JCS).
- `tiers.test.ts`: plain self-reported income is excluded; Verified beats a conflicting self-report; downgraded ⇒ weight 0.
- `reasons.test.ts`: selection rules, the Spanish text for every code, and the rebuild-task mapping.
- `not-a-score.test.ts`: forbidden field names absent from API, portal and borrower payloads; the notice is present on all three surfaces.
- `ds5630-neutral.test.ts`: as in §14.8.
- `params-governance.test.ts`: pilot boot refuses unapproved params; activation needs two different people.

---

## 15. Internal console and access control (§1.4 G, F9, F10, NN-5) — module `console`

### 15.1 Role and permission matrix (spec §1.4 G, enforced three ways: permission guard → RLS → test)

**Spec rows**, plus the four supporting roles of §6.6:

| Role | Can see | Can't | Enforced by | Test |
|---|---|---|---|---|
| Borrower | own profile, consents, access log (`own` RLS) | — | `app_borrower` RLS `own` | `nn05` (borrower A reads 0 rows of B) |
| Gremio promoter | whether the people they helped finished signing up (`promoter_ticket_list()`: ticket no., status, date) | any personal data | no BO-B table grant; one definer function returning three columns | `promoter-view.test.ts`, `nn05` |
| Loan officer | applicants who consented to **their institution**, within that consent's scope (branch scope by default) | anyone else; bulk export | `withApplicationConsent` (E3) + RLS `lend(t)` (E4) + decryption (E5); no export route | `nn01`, `nn05` |
| Lender risk manager | consented applicants (read-only, institution-wide); portfolio-level aggregates (cells < 5 suppressed) | unconsented data | same as loan officer; dashboard queries are aggregate-only views | `nn05`, `dashboard.test.ts` |
| Verification reviewer | items in **their own** review queue (assigned to them) | search the full database | RLS clause (a) of `staff_can_access`; no search route exists | `nn05` |
| Support agent | masked data by default, for the borrower of their open support case; unmask needs a reason and is logged | export | RLS clause (b); `Masked` rendering; unmask route logs first; no download routes in the console | `nn05`, `unmask.test.ts` |
| Engineer | no production personal data; emergency access only with approval (§15.4) | standing access | no BO-B personal grant without an active grant (clause (c)) | `nn05` (0 rows without a grant) |
| Security officer | logs and alerts (audit search, alerts, incidents, findings) | change data | `app_staff` SELECT on `audit_events` only; no INSERT/UPDATE grant on any borrower table | `nn05` (every write is denied) |
| *lender_admin* | own org's users and settings | applicants | portal permissions only | `portal-roles.test.ts` |
| *field_agent* | in-person recovery attestation; signup days | browsing | `recovery_attest()` definer only | `recovery.test.ts` |
| *compliance_officer* | complaints, legal requests, gates, vendors, metrics, retained identities (via `access_logged()`) | review decisions, unmask | permission matrix | `nn05` |
| *platform_admin* | org users, lenders, API clients, settings requests | borrower data | no BO-B personal grant | `nn05` |

**Permissions** (`src/contracts/vocab.ts → Permission`, mapped to roles in `src/platform/auth/org/permissions.ts`). "SO" = security officer. Approvals and destructive actions need a fresh assertion (§6.2).

| Permission | Roles |
|---|---|
| `review.take`, `review.decide` | verification_reviewer |
| `support.case.open`, `support.unmask` | support_agent |
| `complaints.manage` | support_agent, compliance_officer |
| `recovery.attest` | field_agent (console), loan_officer (portal) |
| `emergency.request` | engineer, security_officer |
| `emergency.approve`, `emergency.post_review` | security_officer (never the requester; post-review never the requester or the approver) |
| `audit.read`, `alerts.manage`, `incidents.manage`, `findings.manage` | security_officer |
| `alerts.read` | security_officer, compliance_officer |
| `access_review.run` / `access_review.cosign` | security_officer / compliance_officer |
| `users.manage` | platform_admin |
| `users.offboard` | platform_admin, security_officer |
| `lenders.manage`, `signup_days.manage`, `ops_mode.request` | platform_admin (signup days also field_agent) |
| `settings.request` / `settings.approve` | per kind (table below) |
| `legal_requests.manage`, `vendors.manage`, `gates.evidence.add` | compliance_officer (evidence also security_officer) |
| `gates.approve` | security owner (technical gates), compliance_officer (organizational gates); never the person who added the evidence |
| `consent_archive.export` / `consent_archive.approve` | compliance_officer / security_officer |
| `metrics.view` | compliance_officer, security_officer, platform_admin |
| `system.view` (jobs, breakers, queue depths, versions; no personal data) | engineer, security_officer, platform_admin |
| `portal.applicants.view` | loan_officer, risk_manager |
| `portal.requests.create`, `portal.decisions.record`, `portal.referrals.create` | loan_officer |
| `portal.dashboard.view`, `portal.repayments.upload`, `portal.export` (only if enabled) | risk_manager |
| `portal.users.manage`, `portal.settings.request`, `portal.access_review` | lender_admin |
| `promoter.tickets` | gremio_promoter |

**Settings changes** (`settings_change_requests`; approver ≠ requester by CHECK, plus a fresh assertion):

| Kind | Requested by | Approved by |
|---|---|---|
| `lender.exports_enabled` | lender_admin | SO |
| `lender.officer_scope` | lender_admin | platform_admin |
| `api_client.cert_register` / `key_register` / `cidrs` / `webhook` | platform_admin | SO |
| `org_user.role_grant` (privileged roles) | platform_admin | SO; the security owner when the grant is `security_officer` |
| `ceiling.params_activate` | compliance_officer | SO |
| `ops.mode` | platform_admin | SO |
| `alert.threshold` | SO | compliance_officer |
| `shock_period.add`, `benchmark.activate` | compliance_officer | platform_admin |
| `consent.archive_export` (§7.14) | compliance_officer | SO |

**Separation of duties** (trigger `sod_check()` on control `org_users`, §4.7; a violating role set is impossible even through SQL):
- `engineer` never together with `verification_reviewer`, `support_agent`, `field_agent`, `compliance_officer`, `platform_admin` or `security_officer`. "Nobody can both deploy code and edit production data."
- `security_officer` never together with `verification_reviewer`, `support_agent`, `field_agent` or `platform_admin`. The watcher is never the watched.
- `platform_admin` never together with `verification_reviewer` or `support_agent`.
- `lender_admin` never together with `loan_officer` or `risk_manager`.
- Role kinds never mix across org kinds: platform roles only in the `platform` org, lender roles only in lender orgs, `gremio_promoter` only in gremio orgs.
- **Deploy side:** `tools/release-manifest.ts` records `built_by` (an org-user email) with the file hashes. Pilot boot refuses unless `built_by` is an active `engineer`, who by SoD holds no data role.

### 15.2 Console routes (`ROUTES.console.*`; console listener only, 127.0.0.1; every page `no-store`)

| Path | Method | Permission | Owner | Purpose |
|---|---|---|---|---|
| `/entrar`, `/invitacion/:token`, `/salir` | GET/POST | — | foundation | passkey login on the console origin |
| `/c/inicio` | GET | any staff | console | my work: counts for my queues, my open cases, complaints due, approvals waiting for me, open alerts (SO) |
| `/c/revisiones` | GET | `review.take` | console | the queues I belong to, with counts only |
| `/c/revisiones/tomar` | POST `{queue}` | `review.take` | console | assign the next item to me and redirect to it |
| `/c/revisiones/:itemId` | GET | `review.decide` (assigned to me) | console shell + the queue owner's `ReviewHandler` | item detail |
| `/c/revisiones/:itemId/decision` | POST | `review.decide` | console (review engine; the queue owner's `ReviewHandler.apply` runs on resolution) | first or second decision |
| `/c/revisiones/:itemId/liberar` | POST | `review.take` | console | release the item to the queue |
| `/c/revisiones/:itemId/archivo/:documentId` | GET | `review.decide` (assigned) | documents | sanitized display copy (§11.4) |
| `/c/revisiones/:itemId/imagen/:imageId` | GET | `review.decide` (assigned) | onboarding | metadata-stripped KYC image |
| `/c/soporte` | GET/POST | `support.case.open` | console | open a case with the borrower's 6-digit support code |
| `/c/soporte/casos/:caseId` | GET | `support.case.open` (own case) | console (+ `supportPanels` of modules) | masked borrower view |
| `/c/soporte/casos/:caseId/mostrar` | POST `{field, reason_code, reason_text}` | `support.unmask` + fresh | console | unmask one field (§15.3) |
| `/c/soporte/casos/:caseId/cerrar` | POST | `support.case.open` | console | close the case |
| `/c/reclamos`, `/c/reclamos/:id` | GET/POST | `complaints.manage` | console | complaints back office (§15.8) |
| `/c/recuperacion` | GET/POST | `recovery.attest` | onboarding | in-person recovery attestation (§6.1) |
| `/c/emergencia`, `/c/emergencia/nueva` | GET/POST | `emergency.request` | console | request break-glass |
| `/c/emergencia/:grantId` | GET/POST (`aprobar`, `rechazar`, `activar`, `revocar`, `revision`) | per action | console | grant lifecycle (§15.4) |
| `/c/emergencia/:grantId/ver/:borrowerId` | GET | holder of the active grant | console | read-only emergency view |
| `/c/seguridad/alertas`, `/c/seguridad/alertas/:id` | GET/POST | `alerts.read` / `alerts.manage` | console | alerts (§16) |
| `/c/seguridad/auditoria` | GET | `audit.read` | console | audit search, both planes (§15.9) |
| `/c/seguridad/auditoria/verificar` | POST | `audit.read` | console | run the chain + checkpoint verification (§18.4) |
| `/c/seguridad/incidentes`, `/c/seguridad/incidentes/:id` | GET/POST | `incidents.manage` | console | incidents, 72 h clocks, drills (§15.11) |
| `/c/seguridad/hallazgos` | GET/POST | `findings.manage` | console | pen-test and scan findings (NN-11) |
| `/c/accesos/revision`, `/c/accesos/revision/:quarter` | GET/POST | `access_review.run` / `cosign` | console | quarterly access review (§15.6) |
| `/c/usuarios`, `/c/usuarios/invitar`, `/c/usuarios/:id` | GET/POST | `users.manage` / `users.offboard` | console | staff, promoters, lender admins; offboarding (§15.7) |
| `/c/entidades`, `/c/entidades/:orgId` | GET/POST | `lenders.manage` | console | lenders, branches, API clients, certificates, keys, webhook |
| `/c/gremios`, `/c/gremios/:id/jornadas` | GET/POST | `signup_days.manage` | console | gremios and signup days |
| `/c/cambios`, `/c/cambios/:id` | GET/POST | `settings.request` / `settings.approve` | console | two-person settings changes |
| `/c/cumplimiento/archivo` | GET/POST | `consent_archive.export` / `approve` | **consent** | ASFI written-authorization archive (§7.14) |
| `/c/cumplimiento/solicitudes-legales`, `/c/cumplimiento/solicitudes-legales/:id` | GET/POST | `legal_requests.manage` | console | legal requests (§15.11) |
| `/c/cumplimiento/compuertas`, `/c/cumplimiento/compuertas/:gateId` | GET/POST | `gates.evidence.add` / `gates.approve` | console | launch gates and evidence (§21.5) |
| `/c/cumplimiento/proveedores` | GET/POST | `vendors.manage` | console | vendor register (§1.4 O) |
| `/c/cumplimiento/metricas` | GET | `metrics.view` | console | §3.3 metrics, comprehension stats (§7.18), alert counters |
| `/c/sistema` | GET | `system.view` | console | jobs, breakers, queue depths, versions |
| `/c/operacion/modo` | GET/POST | `ops_mode.request` | console | contingency mode (§3.7) |

### 15.3 Masked by default; unmask with a reason

- **Support case:** the borrower opens `/s/ayuda/soporte` → "Dale este código a la persona de soporte: **482 913**" (`SupportService.issueCode`, 10 min, single use). The agent types it at `/c/soporte` ⇒ `support_code_redeem()` (§4.6) marks the code used and opens a `support_cases` row (8 h) for that borrower only. Identity is confirmed **inside the logged-in app** (F10). Agents never ask for the PIN; banner: "Nunca pidas el PIN ni códigos. Perfil Alto nunca los pide."
- **Masked rendering** (`<Masked kind value/>`, foundation):

| Data | Masked form |
|---|---|
| name | "Juana M. Q." |
| CI | "****012 LP" |
| phone | "+591 7••• ••01" |
| amounts | "Bs •••" |
| DOB | year only |
| documents and images | never visible to support |

  Support panels are contributed by modules (`supportPanels`, §20.1): account and devices (onboarding), permissions without values (consent), profile completeness and tiers without amounts (profile), certificate status (outputs), complaints and deletion status (selfservice).
- **Unmask** (`POST …/mostrar`) needs:
  - a field key;
  - `reason_code` ∈ `verificar_identidad`, `atender_reclamo`, `corregir_datos`, `orden_legal`;
  - `reason_text` ≥ 10 characters (stored `ENC(s:audit)` in `reason_text_enc`);
  - a fresh assertion.

  The handler writes the audit event `staff.support.unmask` **first** (visible to the borrower: "Personal de soporte vio tu número de celular · motivo: atender tu reclamo RC-2026-000123"), then decrypts and renders that one value in that one response (`no-store`).
- **Limits:** 20 unmasks per agent per day. More than 10 in an hour ⇒ A19.
- **No export:** no console route produces a file with personal data except the dual-approved ASFI archive and legal-request exports (§15.11), both written to WORM and audited.

### 15.4 Break-glass emergency access (no standing access)

1. **Request** (`emergency.request`, engineer or SO):
   - `reason_code` ∈ `incident` | `investigation` | `legal_order`, and `reason_text` of 20–500 characters (CHECK);
   - `ticket_ref` = an incident code `INC-…` or a legal request id;
   - 1–25 explicit borrower ids, taken from opaque references in alerts, audit or incidents (never from a search);
   - a duration of 15–120 min.
2. **Approve** (SO ≠ requester, fresh assertion). A `legal_order` grant also needs the legal request in decision `comply`.
3. **Activate** (the requester, within 30 min of approval, fresh assertion):
   - `expires_at ≤ activated_at + 2 h` (CHECK);
   - the BO-B `emergency_access_mirror` row is written (`app_system`);
   - `org_sessions.emergency_grant_id` is set;
   - **A21 (high)** goes immediately to every SO and the security owner.
4. **Use:** a read-only, unmasked view per borrower (support panels rendered unmasked). Every page writes `staff.emergency.view`, visible to the borrower: "Personal técnico de Perfil Alto revisó tus datos por un incidente de seguridad (INC-2026-004)". A legal order may defer visibility (`visibility_hold_until` ≤ 90 days, counsel reference required).
5. **End:** `console.emergency_expire` (every minute) or a manual revoke deletes the mirror row and clears the session flag.
6. **Post-review** within 2 business days by an SO who is neither the requester nor the approver (CHECK). Overdue ⇒ A21 (variant `overdue`).

### 15.5 Review queues: assigned-only visibility and the two-person rule (F9)

- **Queues and owners:**

| Queue | Handler owner |
|---|---|
| `identity` | onboarding |
| `duplicate` | onboarding |
| `recovery` | onboarding |
| `document` | documents |
| `correction` | profile |
| `fraud` | console |

  Membership is `review_queues_for(roles)` (SQL helper, §4.2): `verification_reviewer` → all six; nobody else.
- **Take next:** `POST /c/revisiones/tomar` assigns, in one statement, the highest-priority oldest item of that queue (`awaiting_second` items first). It never picks an item where the caller is `first_reviewer_id` or a previous reviewer in a disagreement. Assignments idle for more than 30 min are released by the same statement.
- **What a reviewer sees:**
  - RLS shows reviewers only rows `assigned_to = me`. Open items expose only id, queue, priority and date, for counts.
  - There is **no search route**. Item URLs of other reviewers return 404.
  - The claim `review_item_id` enables `staff_can_access` clause (a) for that borrower only, during that request.
- **Adverse outcomes need two reviewers with equal decisions** (trigger `review_two_person()`, CHECK `second_reviewer_id <> first_reviewer_id`):

| Queue | Adverse outcomes |
|---|---|
| identity | `reject` |
| duplicate | `confirmed_duplicate` |
| document | `reject_unreadable`, `reject_forgery` |
| correction | `reject` |
| recovery | `reject` |
| fraud | `confirm` |

  Non-adverse outcomes need one reviewer. Disagreement ⇒ reopened at priority 1 with `DISAGREEMENT` (§12.5).
- **Fraud queue handler** (console):
  - It shows the flag code, severity and evidence: counts, dates, linked accounts as "Cuenta A / Cuenta B", never names.
  - `dismiss` (one reviewer) or `confirm` (two reviewers) with effect `none` | `consent_block` | `tier_downgrade` | `income_exclusion`.
  - It calls `FraudFlagService.resolve`, which emits `fraud.flag_resolved` (flags raised already confirmed, §11.6 and §12.4, emit it at once). `profile` applies `tier_downgrade` / `income_exclusion`; `consent` applies `consent_block`.

### 15.6 Quarterly access review (NN-5 verification method)

- `console.access_review_due` (daily) opens `access_reviews('2026-Q4')` on the first day of the quarter. It adds one item per org user (all orgs) and per API client, with `roles_snapshot`, `last_login_at`, `mfa_ok`, and `usage_stats` (logins, data views, unmasks, emergency grants, exports).
- **Who decides:** platform users, promoters and API clients are decided by an SO. Lender users are decided by their own `lender_admin` at `/p/admin/revision-accesos`. Nobody decides their own item (CHECK `decided_by <> subject_id`).
- **Effects:** `revoke` ⇒ immediate offboarding (§15.7); `modify` ⇒ an `org_user.role_grant` change request.
- **Completion:** every item decided ⇒ `completed_by` (SO) + `cosigned_by` (compliance officer ≠ completer, CHECK). The signed summary PDF goes to WORM `evidence` and is linked to gate `NN05`. Not completed 15 days after the quarter starts ⇒ **A24**.

### 15.7 Same-day offboarding

- **Request sources:** a lender_admin for their own org (`/p/admin/usuarios`), a platform_admin (`/c/usuarios/:id`), or an HR request recorded as `offboard_requested_at`.
- `orgAuth.offboard(userId, reason)` revokes in **one control-plane transaction**:
  - sessions and passkeys;
  - pending invites;
  - active emergency grants.

  The BO-B side (staff-device markers and emergency mirror rows, `app_system`) is a second transaction on the other database, run right after and retried by the job runner until it succeeds; sessions are already dead, so nothing usable remains in between.

  It then sets `offboarded_at` / `offboarded_by` and writes the audit event `org_user.offboarded`. The next request with an old cookie gets 401, and a passkey login fails.
- **A27 (high)** fires when a request is not completed within 24 h. The access review also reports `offboarded_at − offboard_requested_at`.

### 15.8 Complaints back office (F10; §1.6 complaint channel)

- **Identifiers:** tracking number `RC-<year>-<6-digit yearly sequence>`; public check code of 4 Crockford characters (HMAC stored).
- **Channels:** `web_public`, `web_app`, `whatsapp` (confirmed after login, §10.13.2), `in_person`, `phone`.
- **Deadlines** (AS9 defaults, business days from `holidays.bo.*.json`):
  - acknowledge +1;
  - respond +5;
  - one extension of ≤ +5 with a mandatory reason.

  `console.complaint_deadlines` raises **A26** at 80 % of each deadline and at breach.
- **States:** `pending_confirmation` → `received` → `in_progress` → `responded` → `closed`, plus `escalated` (to compliance or ASFI).
- **Actions:** acknowledge, internal note, visible note, respond, extend, close, escalate. Each is a `complaint_events` row (append-only) with `visible_to_borrower`. Visible events notify `COMPLAINT_UPDATE` ("Tu reclamo RC-2026-000123 tiene novedades. Entra a Perfil Alto para verlas.").
- **Descriptions** (`ENC(s:support)`) are decrypted only for the assigned agent or a compliance officer, with audit `support.complaint.view`.
- **Abuse complaints:** category `consent_abuse` gets priority 1 and goes to compliance, linked to the CS5 fraud flag (§7.17).
- **Closing copy:** "Si no estás de acuerdo con la respuesta, puedes acudir a la Defensoría del Consumidor Financiero de ASFI." (confirm with counsel).

### 15.9 Security officer: logs and alerts, read-only

- **Audit search** (`/c/seguridad/auditoria`):
  - filters: category, action, outcome, actor, subject id, consent id, request id, dates; both planes;
  - results show ids, codes and actor labels, never decrypted personal data;
  - reading an unmask reason text (`reason_text_enc`) is itself audited (`security.audit.reason_viewed`).
- **Alerts:** acknowledge and close with a note (control-plane metadata, not borrower data). The same goes for incidents and findings.
- **Grants (§4.6):** `app_staff` SELECT on `audit_events` when `security_officer ∈ staff_roles`; nothing else on BO-B. `nn05` asserts that every INSERT/UPDATE/DELETE by an SO-only session on every BO-B table is denied.

### 15.10 Gremio promoter view (portal `/g/*`, owner `onboarding`, §12.8)

- `/g/inicio`: today's signup day, tickets issued, completed, pending.
- `/g/fichas`: the ticket list (number, status, date).
- `/g/fichas/nueva`: issue a ticket with its QR.
- `/g/jornadas`: signup days with per-status counts.

No route returns a name, phone, CI, amount or borrower id. Tested by asserting response bodies against the persona PII strings.

### 15.11 Legal requests, incidents, launch gates, metrics

- **Legal requests** (§1.3 "improper data demands", Ley 393 exceptions):
  - every request is recorded (`legal_requests`);
  - `comply` / `partial` needs `counsel_review_ref`;
  - execution creates an export in WORM `exports` (system DEK) through a `legal_order` emergency grant;
  - the borrower is notified (`LEGAL_REQUEST_NOTICE`) unless the order defers it (`deferred_by_order`, which sets `visibility_hold_until`);
  - a rejection is recorded with its basis.
- **Incidents:**
  - `INC-<year>-<seq>`, SEV1–SEV4;
  - `regulator_due_at = users_due_at = detected_at + 72 h` (NN-12);
  - the affected selector (borrower ids or a query) yields `affected_count`;
  - Spanish notification templates come from `docs/security/incident-response-plan.md` (§23); user notices are sent through `INCIDENT_NOTICE` (a link only);
  - `console.complaint_deadlines` also watches the two 72 h clocks and raises A26 at 80 % (≈ 58 h) and at breach (§16);
  - `is_drill` marks tabletop exercises, and a drill's timeline report is the G06 / NN12 evidence.
- **Launch gates UI:** the list with status, auto-check result, evidence upload (WORM, PII-rejected, §3.4) and approval (§15.1). Mirrors `npm run gates`.
- **Metrics** (`/c/cumplimiento/metricas`): §3.3 product and security metrics computed from audit and tables, aggregates with small-cell suppression (< 5); comprehension stats (§7.18); MFA coverage (100 % by construction); revocation effect times; access-review status; patch SLAs from `security_findings` (critical 7 d, high 30 d; overdue ⇒ red).

  Exact definitions. The job `console.metrics_rollup` (`app_system`, nightly; "Recalcular" kicks it) computes them from ids, statuses and timestamps and stores **aggregates only** (cells < 5 suppressed) as control `ops_metric_entries` rows with `entered_by` NULL; staff roles cannot read borrower tables in bulk, so the page only reads those rows. Manual figures are `ops_metric_entries` rows with evidence. Queue depths for `/c/sistema` come from the same rollup.

  | Spec §3.3 metric | Computation |
  |---|---|
  | Profile completion rate | borrowers with `onboarding_step='done'` and `ProfileService.getCompleteness` = 100 % ÷ `borrower.signed_up` events, per signup cohort |
  | Time to a verified profile | `kyc_verified_at − created_at`, median and p90 per cohort (the step timestamps of §10.3 split it by screen) |
  | Share of profiles with Verified income | verified profiles whose current `income_summaries.tier_mix` ∈ {`verified`, `mixed`} ÷ verified profiles |
  | Certificates shared and verified | `certificate.issued` count; `certificate_verifications` by result and channel |
  | Decision time; approval rate vs baseline | `lender_decisions.view_to_decision_ms` median/p90 and `decided_at − opened_at`; approved ÷ final decisions vs `pilot_baselines.approval_rate_bp` |
  | Rejected → rebuilt → approved | `referrals` → active/completed `rebuild_plans` → a later `approved` decision for the same borrower |
  | Repayment reporting coverage | active loans with a `repayment_reports` row for the month ÷ active loans (target ≥ 95 %, A28) |
  | Late payments and defaults vs baseline | loans `late` > 30 days or `missed` in the period vs `pilot_baselines.late30_rate_bp` / `default_rate_bp`; `reprogrammed_ds5630` counts as neutral (§14.8) |
  | Cost per verified profile | manual monthly vendor + messaging cost ÷ profiles verified that month (KYC-check and message counts come from the DB) |
  | 100 % MFA | the G08 view `mfa_coverage` |
  | 100 % of lender calls carry a valid consent token | lender `data_access` events whose `consent_id` was effective at `occurred_at` ÷ all lender `data_access` events (must be 100 %; any miss is A12); denied calls shown separately (A23) |
  | Revocations take effect immediately | lender reads after a consent's `ended_at` (must be 0, A12), plus the time from each revocation to the first denied call when one happens; `nn01` records `revocation_effect_ms` |
  | Critical fixed ≤ 7 d, high ≤ 30 d | `security_findings`: `fixed_at` vs `due_at`, overdue in red |
  | Time to detect and respond | incidents: `detected_at` → contained → closed; alerts: `first_seen_at` → acknowledged |
  | Access reviews on schedule | `access_reviews.completed_at` vs quarter start + 15 days (A24) |
  | Phishing simulation results | manual `ops_metric_entries(metric='phishing_simulation')` |
  | Traction gates before Paraguay | verified profiles (≥ 3 000); funded loans with every month of their term reported (≥ 500); default rate vs baseline; second paying lender, ETF license or sandbox approval, revenue per profile vs cost (manual) |

### 15.12 Acceptance tests (`src/modules/console/test/`)

- `permissions.test.ts`: every route × role pair from the matrix (allowed ⇒ 200, else 404 for item routes and 403 for the rest).
- `sod.test.ts`: every conflict pair is rejected by `sod_check()` through direct SQL.
- `unmask.test.ts`: no reason ⇒ 400; the audit row precedes decryption (in the same tx); the borrower sees the entry; rate limit and A19.
- `breakglass.test.ts`: self-approval rejected; 0 rows before activation; rows visible during; 0 after expiry; A21 raised; post-review CHECK.
- `reviews.test.ts`: assigned-only visibility, no search, two-person outcomes per queue, disagreement reopen, auto-release.
- `access-review.test.ts`: item creation, no self-review, co-sign CHECK, A24 at day 16.
- `offboarding.test.ts`: one-transaction revocation, an old cookie gets 401, A27 at 24 h.
- `complaints.test.ts`: tracking number format, business-day deadlines with holidays, A26 at 80 % and breach, visible versus internal events.

---

## 16. Monitoring, alerting and fraud (§1.4 H, K; §1.3) — framework foundation, rules mostly `console`

### 16.1 Alert framework

- **Two ways to raise:**
  - **inline**, where the code sees the event (`alerts.raise({ rule, severity, dedupeKey, subject })`, §20.2), for example CS1 or a malware hit;
  - **scheduled rules** (`AlertRule` in manifests, §20.1), run by `console.alert_rules` every minute over new audit `seq`s per plane (cursor in `alert_rule_state`) or over aggregates.
- **Storage:** control `alerts`. An open alert per `(rule_code, dedupe_key)` is incremented (`count`, `last_seen_at`) instead of duplicated. Every alert is also appended to the SIEM sink (`var/siem/<plane>.jsonl`). `subject` holds ids only.
- **Thresholds** are runtime settings (`alert.<code>.*`). Changing one is a two-person `alert.threshold` request.
- **Drill:** `npm run alerts:drill` replays a synthetic trigger for every rule against an isolated in-memory platform and checks that each alert appears with the right severity and surface. The report is gate **G09** evidence.

### 16.2 Alert rules (thresholds are defaults)

| Code | Rule | Trigger and threshold | Severity | Surfaces / automatic action |
|---|---|---|---|---|
| A01 | Unusual lender volume (§1.4 E) | distinct borrowers accessed today `D > 10 × max(B, 2)` and `D ≥ 20` (B = 14-day median); hourly early warning `> 10 × max(hourly median, 1)` and `≥ 10` (§8.11) | high | SO, lender-admin banner, on-call email |
| A02 | Mass export | > 3 lender exports per user per day or > 1 000 exported rows per lender per day; > 3 borrower `data.export` per borrower per day; every ASFI or legal export (info) | high / medium / info | SO; lender admin |
| A03 | New privileged account | grant of `platform_admin`, `security_officer`, `lender_admin` or `compliance_officer`; any new platform staff account | medium | SO, security owner |
| A04 | Off-hours access | staff data access (review, support, emergency) outside 07:00–20:00 La Paz Mon–Sat or on a holiday; lender portal data views 22:00–06:00 | medium / low | SO |
| A05 | Impossible travel | two logins of one org user implying > 900 km/h, or two countries within 2 h (GeoIp, org users only) | high | SO; sessions of that user revoked |
| A05-b | Session fingerprint change | UA family changes mid-session (borrower or org) | medium | session killed; SO |
| A06 | Concurrent geos | one org user with active sessions from two countries | medium | SO (shared-account suspicion, §6.2) |
| A07 | Consent device velocity (CS1) | a device grants for ≥ 2 borrowers within 30 days | high | grant blocked; fraud flag + review |
| A08 | Signup velocity (§1.4 K) | ≥ 3 signups started per device per hour, or ≥ 20 per IP day-prefix per 10 min; ×4 during an active signup day with promoter tickets | medium | BotGuard escalates to PoW; SO |
| A09 | OTP abuse / SMS pumping | > 500 OTP sends per hour platform-wide (breaker: new signups paused; existing-account OTPs continue), or > 6 sends per number per hour | high | SO; on-call |
| A10 | Repeated failed org logins | ≥ 5 failed passkey assertions per user in 15 min, or ≥ 20 per IP prefix | medium | SO |
| A11 | Borrower PIN guessing | ≥ 10 accounts reaching lock level ≥ 2 in 1 h platform-wide (high), or ≥ 3 accounts with wrong PINs from one device in 1 h (medium) | high / medium | SO; the device is marked for review |
| A12 | Access after consent end | any `data_access` event whose consent `ended_at` < `occurred_at` (`consent.integrity_audit`) | **critical** | SO, security owner; SEV1 incident draft |
| A13 | Ledger integrity failure | chain break, checkpoint signature or segment hash mismatch, head ≠ checkpoint (hourly audit, archive job, `audit:verify`) | **critical** | SEV1 incident draft; SO |
| A14 | Webhook dead | an outbox row reaches `dead` (§8.4) | medium | SO, lender admin |
| A15 | Platform safety or dependency degraded | a breaker open > 5 min; a job failing 3 times in a row; a scanner error; a notification `blocked_by_guard` (NN-10) | medium | SO, `/c/sistema` |
| A16 | Round-trip QR suspected | `round_trip_qr` flag with severity high (§16.3) | medium | fraud queue |
| A17 | Coercion report (CS5) | any "Reportar abuso" | high | compliance + SO |
| A18 | Officer pattern (CS4) | ≥ 2 abuse reports in 30 days for one officer, or ≥ 30 % of their assisted consents revoked within 1 h of grant (min 5) | high | compliance; the lender admin is informed (no borrower data) |
| A19 | Unmask volume | > 10 unmasks per agent per hour, or > 50 per day in total | medium | SO |
| A20 | Lender authentication / IP failures | any `ip_not_allowed`; `signature_invalid` / `replay_detected` / `cert_mismatch` ≥ 20 per client in 5 min (client blocked 15 min) | high | SO, lender admin |
| A21 | Break-glass | every activation; post-review overdue (2 business days) | high | SO, security owner |
| A22 | Key age | KEK, pepper or signing key older than 365 days | medium | SO |
| A23 | Consent-denied lender calls | > 20 denials (`consent_revoked`/`expired`/`completed`, `scope_not_granted`, `purpose_mismatch`) per client per hour | medium | SO (probing or stale integration) |
| A24 | Access review overdue | the quarter's review not completed 15 days after quarter start | medium | SO, compliance |
| A25 | Malware upload | any `infected` (medium); ≥ 3 `infected`/`suspicious` per borrower or device per day (high) | medium / high | SO; uploads of that device throttled 24 h |
| A26 | Legal deadline at risk | 80 % (medium) and breach (high) of complaint SLAs (§15.8) and of incident 72 h clocks (§15.11) | medium / high | compliance, SO |
| A27 | Late offboarding | `offboard_requested_at` + 24 h passed and the user is not offboarded | high | SO, platform admin |
| A28 | Repayment reporting coverage | < 95 % of active pilot loans reported for the previous month, on day 5 and day 10 (§3.5) | medium | lender admin + risk manager banner; compliance |
| A29 | Consent on a staff device (CS2) | any attempt | high | grant blocked; SO |
| A30 | Cooling-off consent attempts (CS6) | ≥ 3 consent attempts from a `cooling_off` device in 24 h | medium | SO; possible account takeover |

Lookalike-domain and fake-WhatsApp monitoring (§1.3 impersonation) is a manual monthly check recorded in `ops_metric_entries`, not a code rule.

### 16.3 Velocity checks (consolidated; all keyed by HMACs, never plaintext)

| What | Key | Limit | Effect |
|---|---|---|---|
| Signups | device / IP day-prefix | 3 per hour / 20 per 10 min (×4 on signup days) | PoW escalation + A08 |
| OTP sends | phone / device / IP prefix / global | 6 per h and 15 per day / 10 per h / 30 per h / 500 per h | refused with "Espera un momento"; A09 |
| PIN attempts | account / device / IP prefix | lockout ladder (§6.1) / 10 per 15 min / 30 per day | lock + A11 |
| Consent grants | device | 1 borrower per device per 30 days | blocked + A07 |
| Assisted request codes | request / borrower | 5 / 10 per hour | request locked |
| Share-code lookups | officer | 20 per hour; 5 consecutive failures ⇒ 15 min cool-down | refused |
| `/verificar` | IP prefix / certificate | 30 per hour / 10 bad codes per hour | locked 1 h |
| Uploads | borrower | 10 documents per day | refused with copy |
| Lender API | client / consent | §8.7 buckets | 429 + A20 |

### 16.4 Round-trip QR detection (`profile.round_trip_scan`, nightly 01:00 and on new transactions; owner `profile`)

**Input:** the borrower's `income_transactions` (pull and statements) for the last 90 days: direction, channel, `counterparty_hmac`, `own_account_hmac`, amount, date.

1. **Bilateral cycling.** For each counterparty X, take `in_X` = QR credits from X and `out_X` = any outflow to X. X is **cycling** if all three hold:
   - `in_X ≥ Bs 500`;
   - `out_X ≥ 0.5 × in_X`;
   - matched pairs cover ≥ 50 % of `in_X`. A pair is a credit from X followed by a debit to X within 7 days, with amounts within ±10 %.

   Suspect amount = `min(in_X, out_X)`.
2. **Own-account transfers.** Credits whose `counterparty_hmac` equals one of the borrower's own `own_account_hmac` values are moves between their own accounts. They are always excluded from income (label "transferencia entre tus cuentas"). There is no fraud flag unless they recur with step 1.
3. **Rings across borrowers.** In each 30-day window, build a directed graph between borrowers: an edge A → B when a QR credit of B has a `counterparty_hmac` equal to an `own_account_hmac` of A. Strongly connected components (Tarjan) with ≥ 2 borrowers, gross flow ≥ Bs 2 000, and `|net| ≤ 20 % of gross` for every member form a **ring**. Each member's suspect amount = their inflow from the ring − their net inflow.
4. **Pasanaku pots.** A single credit ≥ 3 × the median daily QR income, from a counterparty to whom the borrower made ≥ 3 equal periodic outflows, is a pasanaku pot. It is excluded from income as "cobro de pasanaku", is not suspicious, and gets no fraud flag.
5. **Severity:** `share = suspect / QR income in the window`. 5–15 % ⇒ low; 15–30 % ⇒ medium; > 30 % or any ring ⇒ high (+ A16). Each run raises or updates one `fraud_flags(code='round_trip_qr')` with evidence `{pairs, counterparties: n, share_bp, ring_size}`, as HMACs and counts only.

**Before review (protective, not a penalty):**
- affected `data_items` get flag `round_trip_suspect` and `round_trip_excluded_enc` = the suspect amount, and the ceiling uses income minus the excluded amount;
- the borrower sees "Algunos cobros parecen ir y volver entre las mismas cuentas. No los contamos mientras los revisamos." and the reason `DATOS_EN_REVISION`;
- the lender sees the flag next to the month.

**After review:**
- `confirm` (two reviewers) ⇒ the exclusion is permanent + the tier-downgrade penalty (§16.6);
- `dismiss` ⇒ superseding rows without the exclusion.

Persona `pedro`: 40 % of his QR inflows come from two counterparties he pays back within 3 days ⇒ high ⇒ A16.

### 16.5 Self-report conflict flags (verified wins; §2.3)

| Conflict | Rule | Flag / effect |
|---|---|---|
| Declared bank loan vs pulled Banco A loan | monthly payment differs > 15 %, or a pulled loan was not declared | the self-report gets `conflict_verified` and the verified value is used; `fraud_flags(self_report_conflict, low)` |
| Statement month vs Verified month, same account | > 15 % (F13) | `conflict_verified`; the document goes to review |
| Declared savings vs pulled balance | declared > 2 × verified | `conflict_verified`; the verified value is used |
| Essentials below benchmark p10 | §10.4 | `benchmark_low`; floor applied. **Not** a conflict |

Borrower copy: "Esto no coincide con lo que nos mandó Banco A. Usamos el dato de Banco A. Si está mal, [Avisar un error]". The lender sees `flags: ["conflict_verified"]` on the value. A conflict is a **penalty** only if confirmed false and material (§16.6).

### 16.6 Penalty for false information: tier downgrade, never a fine (§1.4 K)

- **Trigger:** a fraud flag confirmed by two reviewers with effect `tier_downgrade`: `doc_forgery_suspect`; `round_trip_qr` (high); `self_report_conflict` confirmed material (≥ 30 % and repeated); `duplicate_document` confirmed.
- **Effect** (`ProfileService.applyTierDowngrade`, one transaction):
  - `borrowers.data_quality_flag='false_information_confirmed'` and `data_quality_flag_until = now + 180 d`;
  - every `document_attached` item gets a superseding row without evidence, flagged `downgraded`, so income from documents weighs 0 in the ceiling;
  - self-reported savings weigh 0;
  - ceiling reason `NIVEL_REBAJADO`;
  - lenders see `data_quality.profile_flag`;
  - the certificate excludes downgraded months.
- **Never:** fees, fines, account closure, or any change to Verified data. Consent and revocation keep working.
- **Reversal:** the flag expires automatically, or a complaint appeal is upheld by two reviewers. Both restore by superseding rows.
- **Borrower copy:** "Encontramos datos que no coincidían con la fuente. Por 6 meses, tus documentos subidos cuentan como «Declarado por ti». Tus datos verificados no cambian. Si crees que es un error, haz un reclamo."

### 16.7 Where alerts surface

| Surface | Receives |
|---|---|
| Console `/c/seguridad/alertas` (SO) | all rules; acknowledge/close with a note; links to subjects by id |
| Console home `/c/inicio` | counters by severity; compliance sees A17, A18, A24, A26, A28 |
| On-call email (`org_notifications`, template `ALERT_EMAIL`, ids only) | every `high` and `critical` |
| SIEM sink | every alert + the audit stream |
| Lender portal banner (lender admin / risk manager) | A01, A02, A14, A18 (no borrower data), A20, A28 |
| Incident draft (SEV1) | A12, A13 automatically; others by SO decision |
| `npm run gates` | G09 shows the latest drill result and the open critical alerts |

### 16.8 Acceptance tests

- `test/foundation/alerts.test.ts`: dedupe, the SIEM line, the threshold-change two-person rule.
- `src/modules/console/test/alert-rules.test.ts`: every A-code fires at threshold and not one step below; fake clock windows.
- `src/modules/profile/test/round-trip.test.ts`: pedro ⇒ high; pasanaku pot ⇒ excluded and not suspicious; own-account transfers excluded; a three-borrower ring found; no plaintext counterparty is ever stored.
- `src/modules/profile/test/conflicts.test.ts` and `downgrade.test.ts`: the §16.5 rules; the downgrade effects and their reversal.

---

## 17. Notifications (NN-10; §1.4 A, D; §1.3 impersonation) — foundation `src/platform/notify/`, templates in each module's `templates.ts`

### 17.1 Provider adapter (`MessagingProvider`, §20.3)

- **Interface:**
  - `send({ channel, toE164, text, templateId, templateVersion, idempotencyKey })` → `{ status: 'sent' | 'rejected', providerRef?, reason?: 'no_whatsapp' | 'invalid_number' | 'transient' }`;
  - `verifyInbound({ headers, rawBody })` → an inbound WhatsApp message or `null` (provider HMAC checked, timing-safe);
  - `parseReceipt(...)` → a delivery status.
- **Mock** (§1.2): numbers ending in 9 have no WhatsApp; numbers ending in 8 fail transiently once; receipts are immediate.
- **Production:** a **verified WhatsApp Business account**. OTPs use an *authentication* template; all other messages use pre-approved *utility* templates (no free text). SMS goes through an aggregator with sender id `PerfilAlto`. Real adapters refuse `is_synthetic` recipients (AS3).

### 17.2 Enqueue and dispatch

1. `notify.enqueue(tx, { templateId, params, to: { borrowerId } | { phoneE164 } /*pre-auth only*/, dedupeKey })` validates each param by kind, renders the text, runs the guard (§17.3) and inserts the `notifications` row through `notify_enqueue()` **in the caller's transaction**. The text is final at that point; nothing is rendered later.
2. After commit, `notify.dispatch` sends. Channel order is WhatsApp, then SMS:
   - OTPs fall back after 30 s or on rejection;
   - other messages fall back on rejection or after 120 s undelivered.
3. At most 6 attempts, with backoff from 10 s to 1 h. `dedupe_key` is UNIQUE, so a retry never double-sends.
4. Every message also appears in the borrower's in-app list `/s/avisos` with the same text. That is the "logged-in page".

### 17.3 The guard: static and runtime (only notification text plus a link to a logged-in page)

**Static rules** (boot validation + `test/foundation/notify-templates.test.ts`):
- A template is `{ id, version, channels, text: { whatsapp, sms }, params: Record<name, SafeParamKind> }`, registered through a manifest (§20.1).
- `SafeParamKind` is a closed union: `short_link` | `lender_name` | `date` | `time` | `tracking_no` | `otp`. `otp` is allowed **only** in `OTP_CODE`. There is no kind for names, amounts, CI, phone, free text or reasons.
- Template text may contain only `{name}` placeholders of declared params, and no literal run of more than 3 digits.
- At boot every template is rendered with the worst-case value of each kind and passed through the runtime detector. Any hit is a boot error.
- `tools/static-checks.ts` forbids calling `notify.enqueue` with anything but a `templateId` literal plus a params object literal, and forbids defining templates outside `templates.ts`.

**Per-kind value validation** (at enqueue):

| Kind | Valid value |
|---|---|
| `short_link` | `<WEB_ORIGIN>/r/<8 Crockford chars>`, created in the same tx, target `^/(s|reclamos)/…` (DB CHECK, §4.4.2) |
| `lender_name` | an exact `grantees.display_name` |
| `date` | `dd/mm` or `dd/mm/aaaa` |
| `time` | `HH:MM` |
| `tracking_no` | `^RC-\d{4}-\d{6}$` |
| `otp` | `^\d{6}$` |

**Runtime detector** (`src/platform/notify/guard.ts`). It runs on the fully rendered text, footer included, after cutting out the spans of validated `tracking_no`, `otp`, `date`, `time` and `short_link` values. It blocks:

| Pattern | Regex |
|---|---|
| money | `/\b(bs|bob|usd|\$)\.?\s*\d/i`, `/\d{1,3}([.,]\d{3})+([.,]\d{1,2})?/` |
| CI-like | `/\b\d{5,10}\s?-?\s?\d?[A-Z]{0,2}\b/` |
| phone | `/(\+?591)?\s?[67]\d{7}\b/` |
| any run | `/\d{7,}/` |
| e-mail | `/[^\s@]+@[^\s@]+\.[a-z]{2,}/i` |
| URL other than our short-link origin | `/https?:\/\/(?!<web-origin>\/r\/)/i` |
| secret words next to digits | `/\b(pin|clave|contraseña|código)\b\D{0,12}\d/i` (except in `OTP_CODE`) |

- **On a hit:** the row is stored with `status='blocked_by_guard'` and the guard's reason code (the text is replaced by `[bloqueado]`), the message is not sent, audit `notification.blocked_by_guard` (category `security`) is written, and A15 fires.
- **DB backstop:** the CHECK on `notifications.rendered_text` (§4.4.2: ≤ 640 characters, no 7+ digit run, no `bs <digit>`).
- **Short-link codes** never contain 3 or more consecutive digits (they are regenerated), so the backstop can never trip on a legitimate link.

### 17.4 Templates (Spanish; WhatsApp text; the SMS text is the GSM-7 form, ≤ 160 characters)

Every message gets the **scam footer** automatically. WhatsApp: "\n\nPerfil Alto nunca te pedirá tu PIN ni dinero." SMS: " Nunca te pediremos PIN ni dinero." For SMS the renderer transliterates to GSM-7 (á í ó ú → a i o u; «» → "; emoji removed; ñ, é, ü and ¿ are kept) and uses the short variant when the text exceeds 160 characters.

| Id (owner) | Params | WhatsApp text |
|---|---|---|
| `OTP_CODE` (foundation) | otp | "Tu código de Perfil Alto es {otp}. Vence en 5 minutos. No lo compartas con nadie, tampoco con personal de Perfil Alto ni del banco." |
| `NEW_DEVICE_ALERT` (foundation) | date, time, short_link | "Se abrió tu cuenta de Perfil Alto en un teléfono nuevo el {date} a las {time}. Si no fuiste tú, entra aquí: {short_link}" |
| `ACCOUNT_LOCKED` (foundation) | short_link | "Tu cuenta se bloqueó por varios intentos con un PIN equivocado. Si no fuiste tú, entra aquí: {short_link}" |
| `PHONE_CHANGED_OLD` (selfservice) | date, short_link | "El número de tu cuenta de Perfil Alto se cambió el {date}. Si no fuiste tú, entra aquí: {short_link}" |
| `RECOVERY_DONE` (onboarding) | date, short_link | "Recuperaste tu cuenta de Perfil Alto el {date}. Si no fuiste tú, entra aquí: {short_link}" |
| `KYC_RESULT` (onboarding) | short_link | "Ya tenemos el resultado de tu verificación de identidad. Entra para verlo: {short_link}" |
| `DOC_READY` (documents) | short_link | "Terminamos de revisar tu documento. Entra para ver el resultado: {short_link}" |
| `PULL_DONE` (profile) | short_link | "Recibimos tu historial de Banco A. Mira lo que encontramos: {short_link}" |
| `CONSENT_REQUEST` (consent) | lender_name, short_link | "{lender_name} te pide permiso para ver tus datos. Entra a tu cuenta para decidir: {short_link}" |
| `CONSENT_GRANTED` (consent) | lender_name, short_link | "Compartiste tus datos con {lender_name}. Mira tu comprobante y cómo cancelar: {short_link}" |
| `CONSENT_REVOKED` (consent) | lender_name, short_link | "Cancelaste el permiso de {lender_name}. Ya no puede ver tus datos. Comprobante: {short_link}" |
| `CONSENT_EXPIRED` (consent) | lender_name, short_link | "Venció el permiso de {lender_name}. Ya no puede ver tus datos. Detalle: {short_link}" |
| `CONSENT_COMPLETED` (consent) | lender_name, short_link | "{lender_name} registró su decisión y tu permiso terminó. Detalle: {short_link}" |
| `DATA_ACCESSED` (consent; first access immediately, then 1 per 30 min per consent) | lender_name, date, time, short_link | "{lender_name} vio los datos que compartiste, el {date} a las {time}. Detalle: {short_link}" |
| `CERTIFICATE_VERIFIED` (outputs; 1 per certificate per day) | date, short_link | "Alguien revisó tu constancia el {date}. Detalle: {short_link}" |
| `REFERRAL_OFFER` (selfservice) | lender_name, short_link | "{lender_name} te invita al plan «Mejorar mi perfil». Mira tu plan: {short_link}" |
| `REBUILD_CHECKIN` (selfservice) | short_link | "Es hora de tu revisión del mes en el plan «Mejorar mi perfil»: {short_link}" |
| `COMPLAINT_RECEIVED` (selfservice) | tracking_no, date, short_link | "Recibimos tu reclamo {tracking_no}. Te responderemos hasta el {date}. Seguimiento: {short_link}" |
| `COMPLAINT_UPDATE` (console) | tracking_no, short_link | "Tu reclamo {tracking_no} tiene novedades. Entra para verlas: {short_link}" |
| `COMPLAINT_CONFIRM` (selfservice; WhatsApp auto-reply) | short_link | "Recibimos tu mensaje. Para abrir tu reclamo, entra a tu cuenta y confírmalo aquí: {short_link}. No envíes datos personales por este chat." |
| `DELETION_SCHEDULED` (selfservice) | date, short_link | "Pediste borrar tu cuenta. Se borrará el {date}. Si cambias de idea o no fuiste tú, entra aquí: {short_link}" |
| `DELETION_DONE` (selfservice) | date | "Borramos tu cuenta de Perfil Alto el {date}. Solo guardamos lo que pide la ley." |
| `LEGAL_REQUEST_NOTICE` (console) | short_link | "Recibimos una orden de una autoridad sobre tus datos. Entra para ver el detalle: {short_link}" |
| `INCIDENT_NOTICE` (console) | short_link | "Tenemos un aviso de seguridad importante sobre tu cuenta. Entra para leerlo: {short_link}" |

Org users (e-mail via `org_notifications`; same guard, plus their own e-mail as recipient):
- `ORG_INVITE`: "Te invitaron a Perfil Alto. Activa tu cuenta con tu llave de acceso: {link} (vence en 72 h)";
- `APPROVAL_REQUESTED`: "Hay un cambio esperando tu aprobación: {link}";
- `ALERT_EMAIL`: "Alerta {code} ({severity}). Revisa la consola: {link}". Ids only, never borrower data.

### 17.5 Dev outbox

- Every message is a `notifications` row **and** a JSONL line in `var/<plane>/outbox.jsonl`: `{at, channel, to_masked:"+591 7••• ••01", template, version, text, status, provider_ref}`.
- Devtools (`:3900/outbox`, dev only) shows the outbox with clickable short links and simulates inbound WhatsApp (signed with the mock provider's HMAC).
- In tests the fake notifier exposes `t.outbox` (§21.1).

### 17.6 Receipts

| Receipt | How |
|---|---|
| Consent receipts | signed (§7.13), reached through `CONSENT_*` short links → `/s/mis-datos/recibos/:code` |
| Access receipts | `DATA_ACCESSED`, coalesced |
| Delivery receipts | set `delivered_at` |
| In-app copies | every notice is listed at `/s/avisos` |

A short link only points to a login-protected page (`/r/:code` → login → target). Opening it without the PIN reveals nothing.

### 17.7 Inbound WhatsApp

- The provider signature is verified.
- The text is stored `ENC(s:support)` in `whatsapp_inbound`, expires after 72 h, and is never echoed back.
- The only reply is `COMPLAINT_CONFIRM`. There is no chat conversation: support never discusses data over WhatsApp (F10), and account recovery is **never** possible through chat (§1.4 A).

### 17.8 Tests

- `test/nonneg/nn10-no-sensitive-data-over-messaging.test.ts` (§21.2).
- `test/foundation/notify-guard.test.ts`: every regex row with hits and near-misses; span cut-out; transliteration; footer always present; WhatsApp → SMS fallback; dedupe.

---

## 18. Audit logging and the borrower-visible access log (NN-6; §1.4 H; §1.6 "logs of access, access attempts and activities") — foundation `src/platform/audit/`

### 18.1 Event taxonomy

Every action is declared once, in a manifest (`auditActions`, §20.1) or in the foundation registry. The declaration gives its category, the required fields, the allowed `details` keys and the borrower-facing text. `AuditService.append` refuses undeclared actions, and boot validation lists them.

| Category | Actions (examples are exhaustive for the MVP) | Required fields | Visible to borrower |
|---|---|---|---|
| `auth` | `auth.borrower.signup`, `.login`, `.login_failed`, `.locked`, `.unlocked`, `.device_bound`, `.device_revoked`, `.stepup.completed`, `.stepup.failed`, `.pin_changed`, `.phone_changed`, `.recovery.completed`, `.logout`; `auth.org.login`, `.login_failed`, `.passkey_registered`, `.passkey_revoked`, `.session_revoked`, `.fresh_assertion` | actor, outcome, `ip_hmac`, `ua_family` | new device, phone/PIN change, recovery, lock |
| `consent` | `consent.granted`, `.revoked`, `.expired`, `.completed`, `.blocked` (CS1/CS2/cooling-off), `.abuse_reported`; `consent.request.created`, `.claimed`, `.declined`, `.cancelled`, `.expired`; `consent.archive.exported` | `consent_id`, `purpose_code`, `data_scopes` | yes (archive export: no) |
| `data_access` | `lender.api.applicant.view`, `.certificate.download`, `.ceiling.view`; `lender.portal.applicant.view`, `.certificate.download`, `.ceiling.view`, `.share_code.lookup`; `staff.review.view`, `.review.view_document`, `.support.view_masked`, `.support.unmask`, `.emergency.view`; `support.complaint.view`; `public.certificate.verified`; `borrower.data.export`, `borrower.certificate.download` | subject, `data_scopes`, `purpose_code`; `consent_id` for lender actors (DB CHECK, §4.4.0); `reason_code` for staff | yes (`share_code.lookup` without a consent: no) |
| `data_inflow` | `bancoa.pull.completed`, `.failed`; `repayment.report.accepted`, `.rejected`; `referral.received`; `kyc.vendor.result` | subject, `consent_id` (inbound consents) | pull, repayment report, referral |
| `lender` | `lender.decision.recorded`, `lender.referral.created`, `lender.export.created`, `lender.repayment.submitted`, `lender.baseline.entered` | `consent_id` when a borrower is involved | decision, referral |
| `document` / `kyc` | `document.uploaded`, `.processed`, `.reviewed`, `.superseded`; `kyc.check.submitted`, `.decided`, `.images.purged` | subject | uploaded, decided, purged |
| `admin` | `org_user.invited`, `.activated`, `.roles_changed`, `.offboarded`; `settings.change.requested`, `.approved`, `.rejected`, `.applied`; `emergency.requested`, `.approved`, `.denied`, `.activated`, `.expired`, `.revoked`, `.post_reviewed`; `access_review.opened`, `.item_decided`, `.completed`; `gate.evidence.added`, `gate.approved`; `legal_request.recorded`, `.decided`, `.executed`; `incident.declared`, `.updated`, `.closed` | actor; target ids | legal request (unless deferred) |
| `config` | `config.boot` (mode, versions, release manifest hash), `ceiling.params.activated`, `ops.mode.changed`, `shock_period.added`, `keys.rotated` | actor or system | no |
| `security` | `security.denied.lender` (`consent_*`, `scope_not_granted`, `purpose_mismatch`, `ip_not_allowed`, `signature_invalid`, `replay_detected`, `cert_mismatch`), `security.denied.borrower`, `security.malware.detected`, `security.alert.raised`, `security.chain.verified`, `security.chain.failed`, `security.audit.reason_viewed` | outcome `denied` or `failure` | lender attempts after revocation/expiry |
| `support` / `complaint` | `support.case.opened`, `.closed`; `complaint.created`, `.confirmed`, `.acknowledged`, `.responded`, `.extended`, `.closed`, `.escalated` | subject | complaint events marked visible |
| `notification` | `notification.blocked_by_guard` | template id | no |
| `system` | `system.breaker.opened`, `.closed`; `job.failed`; `backup.completed`; `restore_test.completed`; `deletion.executed`; `certificate.orphan_object` | — | `deletion.executed` (retained record) |

**Field rules** (`AuditService`; `src/contracts/platform.ts`):
- `details` may hold only declared keys whose values are ids, codes, counts or booleans. A value matching the NN-10 detector (§17.3) or the logger's PII key list is a programming error and throws.
- **Who** is `actor_type` + `actor_id` + `actor_org_id` + `actor_label`. The label never contains borrower personal data. Lender users: "Banco A · Ana P. · Agencia 16 de Julio". API: "Banco A (sistema)" (+ `details.actor_ref` from `X-Actor-Ref`). Staff, as shown to borrowers: a role label ("Personal de Perfil Alto (revisión de identidad)"); the staff `actor_id` stays internal.
- **What** is `action` + `data_scopes` + `resource_type` / `resource_id`.
- **When** is `occurred_at` (app clock) + `recorded_at` (DB) + `txid`.
- **Why** is `purpose_code` (lenders) or `reason_code` + `reason_text_enc` (staff).
- **Consent id** is required for every lender data access (DB CHECK).

### 18.2 Write path: logging cannot be skipped

- Data reads by lenders and staff call `recordDataAccess(tx, {...})` **before** reading. It appends the event and sets the `access_event_id` claim, and RLS `access_logged()` (§4.2) refuses rows until that event exists in the same transaction. Forgetting the call returns nothing rather than leaking.
- Public verification and borrower exports append in the same transaction as the read (§13.6, §10.7).
- Writes (consent, decisions, admin, config) append in the same transaction as the change. A rollback drops both.
- Login and denial events are appended in their own short transaction even when the request fails. Denials must never disappear with a rollback.

### 18.3 Tamper-evident storage

| Layer | Mechanism |
|---|---|
| Hash chain | per plane and ledger: BO-B `audit`, BO-B `consent`, control `audit`. `record_hash = SHA-256(prev_hash ‖ SHA-256(JCS payload))`, computed in `audit_append()` / `consent_append_*()` (SECURITY DEFINER) under the `ledger_heads` row lock, and re-checked by trigger `chain_link_check` (§4.7) |
| Immutability | no UPDATE/DELETE/TRUNCATE grants; `forbid_mutation` triggers raise even for the owner (§4.5) |
| Signed checkpoints | `ledger.checkpoint` (daily 00:05 La Paz) signs `{ledger, plane, period_date, first_seq, last_seq, record_count, head_hash, segment_sha256, prev_checkpoint_hash, created_at, key_id}` with Ed25519 `ledger` (§7.4) |
| Write-once segments | `audit.archive` (00:15) re-verifies the day, then writes `audit-archive/<plane>/<ledger>/<date>.jsonl` (each row: payload base64url, `prev_hash`, `record_hash`) and the checkpoint JSON to WORM (object lock, 10 y) |
| External witness | checkpoints are published at `/.well-known/perfilalto-checkpoints/<plane>/<ledger>/<date>.json`. `npm run lender -- witness` stores them as Banco A would (`var/mock-bancoa/witness/`), so rewriting history would also require the witness's copies |

**Residual risk, stated plainly.** PGlite's superuser can disable triggers and rewrite the current day before its checkpoint. In production the app never holds a superuser credential, and the WORM bucket is S3 Object Lock in compliance mode. `npm run audit:verify -- --demo-tamper` (dev only) performs exactly this attack, so the demo shows its detection.

**Retention:** 10 years for ledgers, checkpoints and segments (AS10). Any future purge needs two-person approval (post-MVP).

### 18.4 Verification command

`npm run audit:verify [--plane BO-B|control|all] [--ledger audit|consent|all] [--from YYYY-MM-DD] [--witness <dir>] [--json]` (`tools/audit-verify.ts`) runs nine checks:
1. Seq contiguity from 1 to head.
2. Recompute every leaf and `record_hash`, and compare `prev_hash`.
3. Parsed payload = row columns.
4. Every checkpoint: signature valid with the published `kid`; `last_seq` / `head_hash` match the row at that seq; `prev_checkpoint_hash` continuity.
5. Every WORM segment: SHA-256 = `segment_sha256`, and its rows equal the DB rows byte for byte.
6. With `--witness`, the witness's checkpoints equal ours.
7. Consent ledger: replaying the events reproduces `consent_state` exactly.
8. No lender `data_access` event falls outside the consent's active window (the A12 logic).
9. Head vs the latest checkpoint.

Exit codes: 0 = all good, with a summary (`{ledgers, records, checkpoints, last_seq}`); 1 = integrity failure naming the first failing seq and check (and raising A13 when run by the service); 2 = usage error. The console button `/c/seguridad/auditoria/verificar` runs the same code. The hourly `consent.integrity_audit` runs checks 2, 7, 8 and 9 on the last 24 h.

### 18.5 What borrowers see (`/s/mis-datos/accesos`, owner `selfservice`; data from view `borrower_access_log`)

- **Visibility:** rows with `visible_to_borrower`, after `visibility_hold_until` (legal orders only, ≤ 90 days, counsel reference required). Entries are grouped by day, newest first. `poll.js` refreshes the list every 10 s (§10.7).
- **Rendering:** `AccessLogService.render` uses each action's declared Spanish text plus scope labels (§7.6) and purpose text (§7.7).

| Action | Line (es) |
|---|---|
| `lender.portal.applicant.view` | "**Banco A** (Ana P., Agencia 16 de Julio) **vio** tus ingresos y tus deudas · 12/10/2026 10:32 · Para: evaluar tu solicitud PA-2026-000123 · Permiso: activo" |
| `lender.api.applicant.view` | "**Banco A (sistema)** vio tu identidad y tus ingresos · …" |
| `lender.decision.recorded` | "Banco A registró una decisión sobre tu solicitud PA-2026-000123" |
| `consent.request.created` | "Ana P. (Banco A) te pidió permiso el 12/10 a las 10:31" |
| `consent.granted` / `.revoked` / `.expired` | "Compartiste tus datos con Banco A hasta el 11/11/2026" / "Cancelaste el permiso de Banco A" / "Venció el permiso de Banco A" |
| `security.denied.lender` after the end | "Banco A intentó ver tus datos, pero tu permiso ya no estaba activo" |
| `staff.review.view` | "Personal de Perfil Alto (revisión de identidad) vio tus fotos del carnet · motivo: revisión de verificación" |
| `staff.support.unmask` | "Personal de soporte vio tu número de celular · motivo: atender tu reclamo RC-2026-000123" |
| `staff.emergency.view` | "Personal técnico de Perfil Alto revisó tus datos por un incidente de seguridad (INC-2026-004)" |
| `public.certificate.verified` | "Alguien revisó tu constancia CRT-7K2M… (auténtica)" |
| `bancoa.pull.completed` | "Banco A nos envió tu historial, con tu autorización" |
| `repayment.report.accepted` | "Banco A informó cómo va tu crédito en octubre" |
| `kyc.images.purged` | "Borramos las fotos de tu carnet y tu cara, como prometimos" |
| `auth.borrower.device_bound` | "Se agregó un teléfono nuevo a tu cuenta. ¿No fuiste tú? [Avisar]" |

- The access log is part of "Descargar mis datos" (§10.7) and of the ASFI archive for consent events (§7.14).

### 18.6 Application log versus audit log

- **App log** (`src/platform/logging/`): JSON lines with ids only, keys redacted (§2.4), 30 days, not tamper-evident, never shown to borrowers.
- **Audit log:** the legal and security record above.
- A static check forbids `console.log` in `src/` (only the logger).

### 18.7 Completeness tests (NN-6, §21.2)

- **Route meta-test:** every route with `dataAccess: true` (API) or `audit: 'data_access'` (pages, §20.2) is called once per persona that may call it. Each call must produce exactly one `data_access` row with all required fields, and a call that is refused must produce a `security` row.
- **RLS probe:** the same read without `recordDataAccess` returns 0 rows.
- **Spec list (§1.4 H):** logins and failed attempts, consent events, every lender and staff access, admin actions and config changes each produce their declared action.
- **Chain:** `audit:verify` passes after the whole E2E suite, and fails after `--demo-tamper`.

---

## 19. Web security baseline (§1.4 I; ASVS L2 everywhere, L3 for login, consent and cryptography; OWASP API Top 10) — foundation `src/platform/http/`, `src/platform/security/`

### 19.1 Middleware chain (every listener, in this order; built by `createApp(kind)`)

```
requestId → hostCheck (Host ∈ configured origins, else 421) → secureHeaders (fresh 128-bit CSP nonce per response)
→ bodyLimit (per route) → rateLimit (§19.6) → [api: mtlsClient → ipAllowlist → httpSignature → tokenGuard/consentGuard (E1)]
→ session (per listener cookie) → csrf (state-changing methods) → route guard (requireBorrower / requireOrgUser / …)
→ validation (route schema) → handler → errorHandler (§19.7)
```

### 19.2 Response headers

| Header | Value | Where |
|---|---|---|
| `Content-Security-Policy` | `default-src 'none'; script-src 'self' 'nonce-{n}'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; font-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'` (+ `upgrade-insecure-requests` on HTTPS) | all HTML (web, partner, console) |
| `Content-Security-Policy` | `sandbox; default-src 'none'` | display copies and PDFs served inline (§11.4) |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains; preload` (`dev:https`: `max-age=300`, §5.10) | every HTTPS response |
| `X-Content-Type-Options` | `nosniff` | all |
| `Referrer-Policy` | `no-referrer` (share codes can sit in URLs, §13.5) | all |
| `X-Frame-Options` | `DENY` (legacy browsers) | HTML |
| `Cross-Origin-Opener-Policy` / `Cross-Origin-Resource-Policy` / `Cross-Origin-Embedder-Policy` | `same-origin` / `same-origin` / `require-corp` | HTML and static |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), browsing-topics=()`; `camera=(self)` only on `/s/registro/*` capture pages and `/recuperar/verificacion` | HTML |
| `Cache-Control` | `no-store` on `/s/*`, `/p/*`, `/g/*`, `/c/*`, auth pages, `/verificar*`, `/r/*` and the API; `public, max-age=31536000, immutable` on hashed `/static/*` | per route |
| `Clear-Site-Data` | `"cache", "storage"` | logout; partner and console idle expiry |
| `Server`, `X-Powered-By` | removed | all |

JS uses only `textContent`, `setAttribute` and `createElement`, and every polled endpoint returns JSON, never an HTML fragment (§10.7), so `trusted-types 'none'` breaks nothing. A test parses every page's CSP and asserts the exact policy.

### 19.3 CSRF and session fixation

- **Three layers (§6.5):** a synchronizer token, an `Origin` check, and `Sec-Fetch-Site ∈ {same-origin, none}`. Applied to every POST/PUT/PATCH/DELETE on web, partner and console.
- **Pre-auth forms** (signup, login, recovery) bind the token to `__Host-pa_flow`, which prevents login CSRF.
- **Fixation:** session ids rotate at login and at every privilege change (step-up does not create a session; recovery and phone change rotate).
- **Logout** is POST only.
- **API:** no cookies, so CSRF does not apply (mTLS + bearer + signature).

### 19.4 Input validation (`src/platform/validation/`; every route declares `params`, `query` and `body` schemas)

- **Builders:** `v.object` (strict: unknown keys rejected), `v.string({ min, max, pattern })`, `v.enumOf`, `v.int({ min, max })`, `v.money()` (parses `1.250,50` into centavos, 0–Bs 10 000 000), `v.phoneBo()`, `v.crockford(len)`, `v.shareCode()`, `v.date()`, `v.month()`, `v.uuid()`, `v.relativePath(/^\/s\/[A-Za-z0-9\/_-]*$/)` (for `next`, so there are no open redirects).
- **Strings:** NFC-normalized, control characters stripped (newlines allowed only in long-text fields), lengths always bounded.
- **JSON:** depth ≤ 10 and arrays ≤ 1 000 items.
- **Files** go only through the upload protocol (§10.8) with magic-byte sniffing (§11.2).
- **SQL:** parameterized queries only. A static check rejects template-literal SQL with interpolations outside `src/platform/db/sql.ts`, a tagged helper that parameterizes.

### 19.5 Output encoding

- **Hono JSX** auto-escapes every interpolation (verified). `raw()` and `dangerouslySetInnerHTML` are forbidden outside `src/platform/ui/Sprite.tsx` (static check).
- **URLs in attributes** come only from route constants or `safeHref()`, which accepts relative paths and our own origins.
- **JSON** responses use `application/json; charset=utf-8`. There is no JSONP.
- **CSV** (exports, rejection lists): cells starting with `=`, `+`, `-`, `@`, tab or CR are prefixed with `'` (formula injection).
- **PDFs** are drawn with pdf-lib text operators; there is no HTML-to-PDF.
- **Messages and e-mail** are plain text that passed the guard (§17.3).

### 19.6 Rate limiting (HTTP level; business velocity limits are in §16.3)

| Scope | Limit | Store |
|---|---|---|
| Any listener, per IP day-prefix | 300 requests/min (burst 60) | in-memory LRU front (no DB write during floods) |
| Borrower session | 120 requests/min | `rate_take()` (`brw:` key) |
| Org user session | 300 requests/min | `rate_take()` (`stf:` / `lnd:` key) |
| Public complaint form | 5 per hour per IP prefix | `pub:` |
| `/verificar` | §13.6 | `pub:` |
| Lender API | §8.7 | `ctl_gateway` buckets |

`429` returns a Spanish page or problem+json, with `Retry-After`.

### 19.7 Error handling (no stack traces, no internals)

| Status | Borrower page copy (partner and console use equivalent copy) |
|---|---|
| 400 | "Revisa los datos e intenta otra vez." (field errors next to each field, `role="alert"`) |
| 401 | redirect to login with a validated `next` |
| 403 / 404 | "No encontramos esta página." Missing and unauthorized objects get the **same 404** (no existence leak) |
| 409 | "Esto ya cambió. Vuelve a cargar la página." |
| 413 | "El archivo es muy grande. El máximo es 5 MB." |
| 429 | "Muchos intentos. Espera un momento." |
| 500 | "Algo salió mal. Intenta otra vez en unos minutos. Código: req_01J9…" |

- The handler never serializes `err.message`, `err.stack` or SQL text. The API uses problem+json (§8.10).
- `AppError` codes map to user message keys (§20.8). Unknown errors are logged with the request id and become 500 or `internal_error`.
- The E2E suite scans every response body for stack-trace patterns (`/\bat .+:\d+:\d+\)/`, `node_modules`, `SELECT `) and fails on any match.

### 19.8 Body and upload limits

| Body | Limit |
|---|---|
| Forms | 16 KB |
| Upload chunk | 128 KB (§10.8) |
| Direct multipart | 5 MB |
| Repayment CSV | 1 MB (+ JWS 4 KB) |
| API JSON | 64 KB |
| `/verificar` PDF | 5 MB |
| Inbound WhatsApp webhook | 16 KB |

Anything larger gets 413 before the body is read in full. Slow-loris protection: `headersTimeout` 10 s, `requestTimeout` 60 s (uploads: 120 s per chunk).

### 19.9 Outbound calls and SSRF

- **Webhooks** go only to the URL approved by a two-person `api_client.webhook` change. HTTPS only, mTLS client cert, no redirects followed, 10 s timeout, the response body discarded after 4 KB. The resolved IP must not be private, loopback or link-local, except `127.0.0.1` for mock-bancoa in `dev`.
- **Banco A core and vendor base URLs** are fixed in config.
- **No user-supplied URL is ever fetched.**

### 19.10 Secure development and supply chain (§1.4 I)

`npm run check` = `typecheck` + `test` + `static-checks` + `secrets-scan` + `npm audit --audit-level=high`. Supporting rules:
- exact pinned versions and `ignore-scripts` (§2.4);
- `npm run release` writes the SBOM (`npm sbom --sbom-format cyclonedx` → `var/release/sbom.json`) and `var/release/manifest.json` (SHA-256 of every source file + `built_by`), signed with Ed25519. Dev uses the control-plane `ledger` key; production uses the CI signing identity. `pilot` boot verifies the manifest (§15.1);
- patch deadlines (critical 7 days, high 30 days) are tracked in `security_findings`, with overdue items shown red;
- the threat model is kept per feature (`docs/security/threat-model.md`, §23).

Organizational items: mandatory code review, DAST on staging, IaC scanning, pen tests before the pilot and after major changes, and a bug bounty after the pilot. They are tracked as gates or governance metrics.

### 19.11 OWASP ASVS 4.0.3 mapping (detail in `docs/security/asvs-mapping.md`)

| Chapter | Level | Where | Test |
|---|---|---|---|
| V1 Architecture, threat model | L2 | §0, §3, threat model doc | architecture review (gate G03) |
| V2 Authentication | **L3** | §6 (passkeys only for org users; PIN + device + OTP; Argon2id + pepper; lockout; no SMS for org) | `nn04`, `auth-*.test.ts` |
| V3 Session management | **L3** | §6.1/6.2 (256-bit tokens hashed, `__Host-`, idle/absolute, rotation, revocation, `Clear-Site-Data`) | `sessions.test.ts` |
| V4 Access control | L2 (**L3 for consent**) | §4.6 RLS deny-by-default, §7.10 E1–E8, §15 | `nn01`, `nn05`, `policy-matrix.test.ts` |
| V5 Validation, sanitization, encoding | L2 | §19.4–19.5, §11 | `validation.test.ts`, E2E XSS probes |
| V6 Stored cryptography | **L3** | §5 (AES-256-GCM with AAD, envelope KMS, blind indexes, rotation, CSPRNG only) | `nn02`, `crypto-*.test.ts` |
| V7 Errors and logging | L2 (**L3 for audit integrity**) | §18, §19.7 | `nn06`, `audit-verify` |
| V8 Data protection | L2 | §4.8 retention, `no-store`, SW rules, minimization (§12.6) | `nn07`, `sw.test.ts` |
| V9 Communication | **L3** | §5.10 TLS 1.2+/1.3, mTLS, HSTS | `tls.test.ts`, `nn02` |
| V10 Malicious code | L2 | §19.10, static checks, `ignore-scripts` | `static-checks`, `secrets-scan` |
| V11 Business logic | L2 (**L3 for consent**) | §7 (step-up bound to draft hash, single-use proofs, cooling-off), §16.3 velocity | `nn08`, `consent-*.test.ts` |
| V12 Files and resources | L2 | §10.8, §11 | `documents` tests |
| V13 API and web services | L2 | §8 (FAPI-aligned, RFC 9421, idempotency, problem+json) | `api-*.test.ts`, OpenAPI contract test |
| V14 Configuration | L2 | §3.6 boot refusals, §5.11, §19.2 headers | `boot.test.ts`, `headers.test.ts` |

### 19.12 OWASP API Security Top 10 (2023)

| Risk | Control |
|---|---|
| API1 Broken object-level authorization | consent-bound tokens + RLS `lend(t)` + per-applicant id under the token's consent; unknown and unconsented ids get the same 404 (§8.3) |
| API2 Broken authentication | mTLS `tls_client_auth` + sender-constrained 300 s tokens + RFC 9421 signatures with nonces (§6.3, §8.5) |
| API3 Broken object-property-level authorization | providers return only consented scopes; keys of unconsented scopes are absent; responses are validated against OpenAPI with `additionalProperties: false` |
| API4 Unrestricted resource consumption | §8.7 buckets, body limits, pagination caps, reads per consent per hour |
| API5 Broken function-level authorization | route registry: each route declares `auth`, `purpose`, `scopes` (E2); reporting tokens cannot call consent routes |
| API6 Unrestricted access to sensitive business flows | per-lender volume alert A01, consent-denied spike A23, decisions limited to consent purpose |
| API7 SSRF | §19.9 (no user URLs; webhook allowlist) |
| API8 Security misconfiguration | boot validation, exact headers, TLS config tests, no debug endpoints outside `dev` |
| API9 Improper inventory management | `/v0` only, OpenAPI in `docs/lender/`, the route registry dumps the inventory at boot; a test fails on any undocumented route |
| API10 Unsafe consumption of APIs | Banco A and vendor responses validated by schema, timeouts and breakers (§3.7), webhook receivers verify our signature |

---

## 20. Cross-module contracts — the complete `src/contracts/` (foundation-owned; frozen after Phase A)

### 20.0 Rules

- **Files:** `primitives.ts`, `vocab.ts`, `module.ts`, `http.ts`, `platform.ts`, `adapters.ts`, `services.ts`, `events.ts`, `routes.ts`, `errors.ts`, `personas.ts`, plus `fakes/`.
- **Imports:** contracts import only each other and **type-only** symbols from `hono` / `hono/jsx`. Runtime content is limited to constants, the tiny pure helpers `route()` / `href()`, and the error classes.
- **Ownership:** every interface in `services.ts` has exactly one owner module (`SERVICE_OWNERS`). Every route constant has one owner (`RouteDef.owner`). Registering another owner's route, or providing another owner's service, is a boot error.
- **Transactions:** a method that takes `tx` runs under the **caller's** role and claims. RLS then decides what it sees (`own`, `lend`, `stf`, `sys`). A method without `tx` opens its own transactions. The comment on each method names the role it expects.
- **Payload hygiene:** domain-event payloads, alert subjects and audit `details` carry **ids, codes, counts and booleans only**. Never names, amounts, phones, CI or free text.
- **Normative:** where §0–19 show an excerpt of a contract (e.g. `Kms` in §5.2, `ApiRouteDef` in §8.1), this section is the complete, normative version.
- **System transactions from requests:** a request handler may open an `app_system` transaction only through `platform.system(label, fn)` (§20.2), where `label` is a string literal from `SYSTEM_TX_ALLOWLIST[<own module>]` (`vocab.ts`, §20.6; mirrored in §24.2). The module-bound `platform` in `ModuleContext` rejects any other label at run time, and the static check rejects any other call site. The certificate tx 2 (§13.4) is an example. Platform services that document "without tx: opens its own app_system tx" (`ReviewService.open`, `FraudFlagService.raise`) need no label.

### 20.1 `module.ts` — what a module contributes

```ts
// src/contracts/module.ts
import type { MiddlewareHandler, Context } from 'hono';
import type { Child } from 'hono/jsx';
import type { AppEnv, BorrowerCtx, OrgUserCtx, ApiRouteDef, PageRouteMeta } from './http.ts';
import type { PlatformServices, Tx, PlaneHandle, ControlPlaneHandle, Logger, Clock } from './platform.ts';
import type { Services, ServiceFactories } from './services.ts';
import type { DomainEventName, DomainEvent } from './events.ts';
import type { RouteDef } from './routes.ts';
import type {
  ReviewQueue, ScopeType, ScopeTier, OutboundScope, NotificationTemplateId, SafeParamKind, AuditCategory,
  AlertCode, AlertSeverity, GateId, ModuleKey,
} from './vocab.ts';
import type { BorrowerId, LenderId, ConsentId, ApplicantId, OrgUserId, Uuid, ReviewItemId } from './primitives.ts';
import type { PERSONAS, BorrowerPersonaKey } from './personas.ts';

export type View = Child;                                     // Hono JSX output

/** One per module: src/modules/<key>/index.ts → `export const manifest: ModuleManifest`. */
export interface ModuleManifest {
  key: ModuleKey;
  title: string;
  specRefs: readonly string[];                                // e.g. ['§1.4 F', 'F2', 'NN-9']
  /** Page routes per app kind. Every path must be a ROUTES constant owned by this module (boot check). */
  routes: Partial<Record<'web' | 'partner' | 'console', RouteRegistrar>>;
  /** Lender API v0 routes (deny-by-default declarations, §8.1). Only `lender` provides these. */
  apiRoutes?: readonly ApiRouteDef[];
  /** Implementations of the services this module owns (SERVICE_OWNERS, §20.4). */
  services?: Partial<ServiceFactories>;
  jobs?: readonly JobDef[];
  eventHandlers?: readonly EventHandlerDef[];
  reviewHandlers?: readonly ReviewHandler[];
  scopedDataProviders?: readonly ScopedDataProvider[];
  homeCards?: readonly HomeCardProvider[];
  supportPanels?: readonly SupportPanelProvider[];
  notificationTemplates?: readonly NotificationTemplate[];
  auditActions?: readonly AuditActionDef[];
  alertRules?: readonly AlertRule[];
  gateChecks?: readonly GateCheck[];
  dataRights?: DataRightsContributor;
  seed?: SeedHook;
  /** Dev-only routes on the devtools listener (127.0.0.1, LAUNCH_MODE=dev), mounted under /m/<key>. */
  devtools?: RouteRegistrar;
}

/** Registers routes through the foundation builder, which records metadata (route inventory, audit flags, guards). */
export type RouteRegistrar = (r: RouteBuilder, ctx: ModuleContext) => void;
export type Handler = MiddlewareHandler<AppEnv>;
export interface RouteBuilder {
  get(route: RouteDef, meta: PageRouteMeta, ...handlers: Handler[]): void;
  post(route: RouteDef, meta: PageRouteMeta, ...handlers: Handler[]): void;
  patch(route: RouteDef, meta: PageRouteMeta, ...handlers: Handler[]): void;
  head(route: RouteDef, meta: PageRouteMeta, ...handlers: Handler[]): void;
  /** Serves files from src/modules/<key>/static at /static/m/<key>/ (hashed names). */
  static(): void;
}
export interface ModuleContext {
  key: ModuleKey;
  platform: PlatformServices;
  services: Services;                                         // real or fake, resolved by the registry
  log: Logger;
  config: Readonly<Record<string, unknown>>;                  // the module's `modules.<key>.*` config subtree
}

// ── jobs ──────────────────────────────────────────────────────────────────────────────────────────
export type Every = `${number}s` | `${number}m` | `${number}h`;
export type JobSchedule =
  | { every: Every }
  | { cron: string }                                          // 5-field cron, America/La_Paz
  | { onEvent: readonly DomainEventName[]; debounce?: Every } // per-subject debounce
  | { queue: true; every: Every };                            // polls DB state (e.g. documents.process)
export interface JobDef {
  name: string;                                               // '<module key>.<name>' (boot check: prefix = owner), unique; §3.5 table
  schedule: JobSchedule;
  plane: 'data' | 'control';
  runKey(ctx: { now: Date; event?: DomainEvent }): string;    // job_runs(job, run_key) idempotency
  run(ctx: JobContext): Promise<JobResult>;
  timeoutMs?: number;                                         // default 60 000
}
export interface JobContext {
  runKey: string; now: Date; signal: AbortSignal; event?: DomainEvent;
  plane: PlaneHandle; control: ControlPlaneHandle;
  platform: PlatformServices; services: Services; log: Logger;
}
export interface JobResult { stats?: Readonly<Record<string, number>> }

// ── domain events ─────────────────────────────────────────────────────────────────────────────────
export interface EventHandlerDef<N extends DomainEventName = DomainEventName> {
  id: string;                                                 // '<key>.<handler>' → event_consumers.handler
  event: N;
  handle(ev: DomainEvent<N>, ctx: EventContext): Promise<void>;   // idempotent by ev.event_id
}
export interface EventContext { tx: Tx /* app_system */; platform: PlatformServices; services: Services; log: Logger; now: Date }

// ── review queues (§15.5) ─────────────────────────────────────────────────────────────────────────
export interface ReviewOutcomeDef { code: string; adverse: boolean; labelEs: string; reasonCodes?: readonly string[] }
export interface ReviewItemView {
  id: ReviewItemId; queue: ReviewQueue; subjectType: string; subjectId: Uuid; borrowerId: BorrowerId;
  priority: number; reasonCodes: readonly string[];
  status: 'open' | 'assigned' | 'awaiting_second' | 'resolved';
  firstDecision: { reviewerId: OrgUserId; outcome: string; at: Date } | null;
  slaDueAt: Date | null; createdAt: Date;
}
export interface ReviewRenderCtx {
  tx: Tx;                                                     // app_staff; claim review_item_id set; access already logged
  item: ReviewItemView; staff: OrgUserCtx; step: 'first' | 'second';
  platform: PlatformServices; services: Services; c: Context<AppEnv>;
}
export interface ReviewApplyCtx {
  tx: Tx;                                                     // app_system; called once, when the item resolves
  item: ReviewItemView; outcome: string; reasonCode: string | null;
  reviewers: readonly OrgUserId[];                            // 1 (non-adverse) or 2 equal decisions (adverse)
  platform: PlatformServices; services: Services;
}
export interface ReviewHandler {
  queue: ReviewQueue;
  outcomes: readonly ReviewOutcomeDef[];                      // adverse ⇒ two-person (trigger review_two_person)
  render(ctx: ReviewRenderCtx): Promise<View>;
  apply(ctx: ReviewApplyCtx): Promise<void>;                  // effects: e.g. write borrower_identity, emit events
  assets?: RouteRegistrar;                                    // e.g. ROUTES.console.reviewDocument / reviewImage
}

// ── lender reads (§7.10 E6) ───────────────────────────────────────────────────────────────────────
export interface LenderReadCtx {
  tx: Tx;                                                     // app_lender; claims consent_id + access_event_id set
  lenderId: LenderId; consentId: ConsentId; borrowerId: BorrowerId; applicantId: ApplicantId;
  scopes: readonly OutboundScope[];                           // consent ∩ route ∩ requested
  channel: 'api' | 'portal';
  query: { termMonths?: number; annualRatePpm?: number };     // ceiling only
  platform: PlatformServices; services: Services;
}
export interface ScopedSection {
  scopeType: ScopeType;
  json: Readonly<Record<string, unknown>>;                    // exact §8.3 shape for this key
  tiers: readonly ScopeTier[];
  flags: readonly string[];
}
export interface ScopedDataProvider {
  scopeType: ScopeType;                                       // identity→onboarding; income/obligations/essentials/business→profile; ceiling/certificate→outputs
  read(ctx: LenderReadCtx): Promise<ScopedSection | null>;    // null ⇒ "Todavía no tiene este dato"
  renderPortal(section: ScopedSection): View;                 // one row block of the §9.4 page; TierBadge on every value
}

// ── borrower home (§10.2) and console support (§15.3) ─────────────────────────────────────────────
export interface BorrowerPageCtx { tx: Tx /* app_borrower */; borrower: BorrowerCtx; c: Context<AppEnv>; platform: PlatformServices; services: Services }
export interface HomeCardProvider {
  id: string;
  slot: 1 | 2 | 3 | 4 | 5;    // 1 pending action · 2 active permissions · 3 profile · 4 outputs/plan · 5 notices
  order: number;
  render(ctx: BorrowerPageCtx): Promise<View | null>;
}
export interface SupportField { key: string; labelEs: string; kind: 'name' | 'ci' | 'phone' | 'amount' | 'dob' | 'text' }
export interface SupportPanelCtx {
  tx: Tx;                                                     // app_staff; support_case_id or emergency_grant_id claim
  borrowerId: BorrowerId; staff: OrgUserCtx; mode: 'masked' | 'emergency';
  unmasked: ReadonlySet<string>;                              // field keys unmasked (and already audited) for this response
  platform: PlatformServices; services: Services;
}
export interface SupportPanelProvider {
  id: string; order: number;
  fields: readonly SupportField[];                            // only these can be unmasked
  render(ctx: SupportPanelCtx): Promise<View | null>;
}

// ── notifications (§17) ───────────────────────────────────────────────────────────────────────────
export interface NotificationTemplate {
  id: NotificationTemplateId;
  version: number;
  channels: readonly ('whatsapp' | 'sms')[];
  params: Readonly<Record<string, SafeParamKind>>;
  text: { whatsapp: string; sms: string; smsShort?: string }; // placeholders {name}; footer appended by foundation
  coalesce?: { windowMinutes: number; key: readonly string[] };   // e.g. DATA_ACCESSED: 30 min per consent
}

// ── audit (§18.1) ─────────────────────────────────────────────────────────────────────────────────
export type AuditAction = `${string}.${string}`;
export interface AuditActionDef {
  action: AuditAction;
  category: AuditCategory;
  visibleToBorrower: boolean;
  requires: readonly ('subject' | 'consent_id' | 'data_scopes' | 'purpose_code' | 'reason_code' | 'resource')[];
  detailKeys: readonly string[];                              // allowed `details` keys (ids/codes/counts)
  borrowerTextEs?: string;                                    // '{actor} vio {scopes} · {when} · Para: {purpose}'
}

// ── alerts (§16) ──────────────────────────────────────────────────────────────────────────────────
export interface AlertHit { dedupeKey: string; subject: Readonly<Record<string, string>>; severity?: AlertSeverity }
export interface AlertRuleContext {
  now: Date; thresholds: Readonly<Record<string, number>>;
  plane: PlaneHandle; control: ControlPlaneHandle;
  cursor: unknown; setCursor(c: unknown): void;               // alert_rule_state
  platform: PlatformServices;
}
export interface AlertRule {
  code: AlertCode;
  title: string;
  defaultSeverity: AlertSeverity;
  thresholds: Readonly<Record<string, number>>;               // defaults; runtime_settings alert.<code>.* override
  every: '1m' | '5m' | '1h' | '1d';
  evaluate(ctx: AlertRuleContext): Promise<readonly AlertHit[]>;
}

// ── launch gates (§21.5) ──────────────────────────────────────────────────────────────────────────
export interface GateCheckResult { pass: boolean; summary: Readonly<Record<string, string | number | boolean>> }
export interface GateCheck { gateId: GateId; title: string; run(ctx: { platform: PlatformServices; services: Services; now: Date }): Promise<GateCheckResult> }

// ── data rights: F5 download and delete (§10.7, §10.13.3) ─────────────────────────────────────────
export interface ExportSection { section: string; data: unknown /* JSON-safe, JCS-compatible */; pdfLinesEs?: readonly string[] }
export interface EraseReport { rowsDeleted: Readonly<Record<string, number>>; objectsDeleted: number; retained: readonly string[] }
export interface DataRightsContributor {
  section: string;                                            // key inside perfilalto.export.v1
  export(tx: Tx /* app_borrower */, borrowerId: BorrowerId): Promise<ExportSection>;
  eraseStep: 3 | 4 | 5 | 6;                                   // deletion-executor step it belongs to (§10.13.3)
  erase(tx: Tx /* app_system */, borrowerId: BorrowerId): Promise<EraseReport>;   // idempotent
}

// ── seeds (§22.2) ─────────────────────────────────────────────────────────────────────────────────
export interface SeedContext {
  personas: typeof PERSONAS;
  plane: PlaneHandle; control: ControlPlaneHandle; clock: Clock;
  platform: PlatformServices; services: Services;
  system<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;                                  // app_system
  asBorrower<T>(persona: BorrowerPersonaKey, fn: (tx: Tx, b: BorrowerCtx) => Promise<T>): Promise<T>;
}
export type SeedHook = (ctx: SeedContext) => Promise<void>;
```

### 20.2 `http.ts` and `platform.ts` — request contexts and the platform services modules may use

```ts
// src/contracts/http.ts
import type { Context, MiddlewareHandler } from 'hono';
import type { Claims, Tx } from './platform.ts';
import type { AuditAction, ScopedSection, LenderReadCtx } from './module.ts';
import type { RouteDef } from './routes.ts';
import type { ProblemCode } from './errors.ts';
import type {
  BorrowerStatus, OnboardingStep, KycStatus, StepUpAction, OrgKind, OrgRole, Permission, ScopeToken, OutboundScope, PurposeCode,
} from './vocab.ts';
import type { RequestId, BorrowerId, OrgUserId, OrgId, LenderId, ConsentId, Uuid, PlaneId } from './primitives.ts';

export type AppKind = 'web' | 'partner' | 'console' | 'api' | 'devtools';

export interface AppEnv {
  Variables: {
    requestId: RequestId; appKind: AppKind; nonce: string; now: Date; plane: PlaneId;
    csrfToken?: string; flowId?: Uuid;
    borrower?: BorrowerCtx; stepUp?: StepUpProof;
    orgUser?: OrgUserCtx;
    apiClient?: ApiClientCtx; token?: AccessTokenCtx;
  };
}

export interface BorrowerCtx {
  borrowerId: BorrowerId; sessionId: Uuid; deviceId: Uuid;
  status: BorrowerStatus; onboardingStep: OnboardingStep; kycStatus: KycStatus;
  device: { status: 'trusted' | 'cooling_off'; firstDevice: boolean; consentCapableAt: Date; staffMarked: boolean };
  consentHoldUntil: Date | null;
  authMethod: 'pin' | 'passkey' | 'otp+pin';
  phoneHint: string;                                         // '***01'
  isSynthetic: boolean;
  /** Claims for withRole('app_borrower', …): borrower_id, session_id, device_id, actor_type, request_id (+ proofs). */
  claims(extra?: { step_up_id?: Uuid; pin_proof_id?: Uuid }): Claims;
}
export interface StepUpProof { id: Uuid; action: StepUpAction; actionHashHex: string; completedAt: Date; otpChannel: 'whatsapp' | 'sms' }

export interface OrgUserCtx {
  orgUserId: OrgUserId; orgId: OrgId; orgKind: OrgKind; roles: readonly OrgRole[]; branchId: Uuid | null;
  app: 'partner' | 'console'; sessionId: Uuid; freshAssertionAt: Date; emergencyGrantId: Uuid | null;
  securityOwner: boolean;
  displayLabel: string;                                      // 'Ana P.' (actor_label; never borrower data)
  officerCode: string | null;
  can(p: Permission): boolean;
  /** app_lender / app_staff (BO-B) or ctl_org (control) claims for this user. */
  claims(extra?: { review_item_id?: Uuid; support_case_id?: Uuid; emergency_grant_id?: Uuid; consent_id?: ConsentId }): Claims;
}

export interface ApiClientCtx { apiClientId: Uuid; clientId: string; lenderId: LenderId; plane: PlaneId; x5tS256: string; keyId: string; actorRef: string | null }
export interface AccessTokenCtx {
  tokenId: Uuid; type: 'consent' | 'reporting'; consentId: ConsentId | null;
  scopes: readonly ScopeToken[]; purpose: PurposeCode; applicationRef: string | null; expiresAt: Date;
}

/** Metadata recorded for every page route (route inventory, guards, NN-6 meta-test). */
export interface PageRouteMeta {
  guard: 'public' | 'pre_auth' | 'borrower' | 'borrower_consent_capable' | 'org';
  permission?: Permission;                                   // required when guard = 'org'
  audit?: 'data_access' | 'none';                            // 'data_access' ⇒ the handler must call audit.recordDataAccess
  schema?: { params?: unknown; query?: unknown; body?: unknown };   // `v.*` schemas (src/platform/validation)
  bodyLimitBytes?: number;                                   // default 16 384
}

/** Lender API v0 route declaration (§8.1); `path` must equal a ROUTES.api.* path. */
export interface ApiRouteDef {
  method: 'GET' | 'POST';
  path: RouteDef['path'];
  auth: 'consent' | 'reporting' | 'token_endpoint' | 'public_metadata';
  purpose?: PurposeCode;                                     // required for 'consent' | 'reporting'
  scopes?: readonly ScopeToken[] | 'any-granted';
  dataAccess: boolean;                                       // true ⇒ ctx.recordAccess before provider reads (RLS enforces)
  idempotent?: boolean;                                      // POST ⇒ Idempotency-Key required
  bodyLimitBytes?: number;                                   // default 65 536
  handler: (ctx: ApiContext) => Promise<ApiResult>;
}
export interface ApiContext {
  c: Context<AppEnv>; client: ApiClientCtx; token: AccessTokenCtx;
  purpose: PurposeCode; applicationRef: string | null; interactionId: string; idempotencyKey: string | null;
  params: Readonly<Record<string, string>>; query: Readonly<Record<string, string>>; body: unknown;   // already validated
  /** One app_lender transaction per request, with lender_id, actor and consent_id claims. */
  tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  recordAccess(tx: Tx, action: AuditAction, scopesReturned: readonly OutboundScope[], resource?: { type: string; id: string }): Promise<Uuid>;
  /** Runs the scoped-data providers for `scopes` ∩ token scopes (E6). */
  readSections(tx: Tx, scopes: readonly OutboundScope[], query?: LenderReadCtx['query']): Promise<readonly ScopedSection[]>;
}
export type ApiResult =
  | { status: 200 | 201 | 202; body: unknown; headers?: Readonly<Record<string, string>> }
  | { status: 400 | 401 | 403 | 404 | 409 | 422 | 429; problem: ProblemCode; detail?: string };

export type GuardMiddleware = MiddlewareHandler<AppEnv>;    // requireBorrower(), requireStepUp(…), … (§6.4)
```

```ts
// src/contracts/platform.ts
import type { Context } from 'hono';
import type { AppEnv, OrgUserCtx } from './http.ts';
import type { View, AuditAction, ReviewItemView, DataRightsContributor, GateCheckResult, ScopedSection, LenderReadCtx } from './module.ts';
import type { Kms, ObjectStore, BucketName, HmacKeyName } from './adapters.ts';
import type { DomainEventName, DomainEventPayload } from './events.ts';
import type {
  ModuleKey, ActorType, PurposeCode, OutboundScope, ReviewQueue, FraudFlagCode, FraudEffect, AlertCode, AlertSeverity,
  NotificationTemplateId, OrgNotificationTemplateId, SettingsChangeKind, GateId, LegalTextKind, OrgRole, PinProofPurpose,
  AcquisitionChannel, UploadPurpose, ShockKind,
} from './vocab.ts';
import type {
  Uuid, BorrowerId, OrgUserId, OrgId, LenderId, ConsentId, ApplicationId, ApplicantId, UploadId, ReviewItemId, PlaneId,
  IsoDate, YearMonth, CertificatePublicId,
} from './primitives.ts';

// ── database ──────────────────────────────────────────────────────────────────────────────────────
export type DbRole = 'app_auth' | 'app_borrower' | 'app_lender' | 'app_staff' | 'app_public' | 'app_system'
  | 'ctl_public' | 'ctl_org' | 'ctl_gateway' | 'ctl_system';
/** Set once per transaction with set_config(…, true) (§4.2). `now` is accepted only outside pilot. */
export interface Claims {
  request_id: string; now?: string;
  flow_id?: string; borrower_id?: string; session_id?: string; device_id?: string; step_up_id?: string; pin_proof_id?: string;
  actor_type?: 'borrower' | 'lender_user' | 'api_client' | 'staff' | 'public' | 'system'; actor_id?: string;
  lender_id?: string; consent_id?: string; access_event_id?: string;
  staff_id?: string; staff_roles?: string; review_item_id?: string; support_case_id?: string; emergency_grant_id?: string;
  promoter_user_id?: string; job?: string;
  org_user_id?: string; org_id?: string; org_kind?: string; roles?: string; api_client_id?: string;
}
export interface SqlStatement { readonly text: string; readonly values: readonly unknown[] }   // built only by the `sql` tag
export interface Tx {
  readonly role: DbRole; readonly plane: PlaneId | 'control';
  query<R = Record<string, unknown>>(q: SqlStatement): Promise<readonly R[]>;
  one<R = Record<string, unknown>>(q: SqlStatement): Promise<R>;                 // exactly one row, else throws
  maybeOne<R = Record<string, unknown>>(q: SqlStatement): Promise<R | null>;
  execute(q: SqlStatement): Promise<{ rowCount: number }>;
  setClaim(name: 'access_event_id' | 'consent_id' | 'review_item_id', value: string): Promise<void>;   // only these mid-tx
  afterCommit(fn: () => void): void;
}
/** Nesting on one plane ⇒ NestedTransactionError; > 2 s ⇒ watchdog (§2.4). */
export interface Db { withRole<T>(role: DbRole, claims: Claims, fn: (tx: Tx) => Promise<T>): Promise<T> }
export interface PlaneHandle { readonly id: PlaneId; readonly db: Db; readonly kms: Kms; readonly objects: ObjectStore }
export interface ControlPlaneHandle { readonly id: 'control'; readonly db: Db; readonly kms: Kms; readonly objects: ObjectStore }
export interface PlaneRegistry { get(id: PlaneId): PlaneHandle; enabled(): readonly PlaneId[]; webPlane(): PlaneHandle }

// ── basics ────────────────────────────────────────────────────────────────────────────────────────
export interface Clock { now(): Date; today(): IsoDate }                    // America/La_Paz calendar
export interface Logger {
  debug(event: string, ids?: Readonly<Record<string, unknown>>): void;
  info(event: string, ids?: Readonly<Record<string, unknown>>): void;
  warn(event: string, ids?: Readonly<Record<string, unknown>>): void;
  error(event: string, ids?: Readonly<Record<string, unknown>>, err?: unknown): void;   // redacting (§2.4)
}
export interface IdService {
  uuid(): Uuid;                                                // UUIDv7
  trackingNo(tx: Tx): Promise<string>;                         // 'RC-2026-000123'
  applicationRef(tx: Tx): Promise<string>;                     // 'PA-2026-000123'
  certificatePublicId(): CertificatePublicId;                  // 'CRT-' + 10 Crockford
  shareCode(): string;                                         // 'XXXX-XXXX'
  shortCode(): string;                                         // 8 Crockford, never ≥ 3 consecutive digits (§17.3)
  applicantId(lenderId: LenderId, borrowerId: BorrowerId): ApplicantId;
}

// ── crypto (§5) ───────────────────────────────────────────────────────────────────────────────────
export type SystemKeyPurpose = 'otp' | 'notify' | 'audit' | 'idem' | 'archive' | 'exports' | 'retention' | 'support' | 'staging';
export type KeyOwner = { borrowerId: BorrowerId } | { system: SystemKeyPurpose };
export interface FieldRef { table: string; column: string; rowId: string; owner: KeyOwner }
export interface FieldCrypto {
  seal(tx: Tx, ref: FieldRef, value: unknown): Promise<Buffer>;
  open<T = unknown>(tx: Tx, ref: FieldRef, ciphertext: Buffer): Promise<T>;    // KeyUnavailableError when the role cannot read the DEK (E5)
  sealObject(tx: Tx, o: { bucket: BucketName; key: string; owner: KeyOwner; plaintext: Uint8Array }):
    Promise<{ ciphertext: Uint8Array; sha256Hex: string; dekWrapped: Buffer }>;
  openObject(tx: Tx, o: { bucket: BucketName; key: string; owner: KeyOwner; ciphertext: Uint8Array; sha256Hex: string; dekWrapped: Buffer }):
    Promise<Uint8Array>;                                       // IntegrityError on hash mismatch
  bidx(kind: HmacKeyName, value: string, version?: number): Buffer;
  codeHmac(purpose: string, code: string): Buffer;            // §5.7: the only way to hash OTP, request, share, support and complaint codes
  jcs(value: unknown): Buffer;                                 // NonCanonicalNumberError on floats
  sha256(data: Uint8Array): Buffer;
}

// ── audit (§18) ───────────────────────────────────────────────────────────────────────────────────
export interface AuditEventInput {
  action: AuditAction; outcome: 'success' | 'denied' | 'failure';
  actor: { type: ActorType; id?: string; orgId?: string; label?: string };
  subjectBorrowerId?: BorrowerId; consentId?: ConsentId; purposeCode?: PurposeCode; dataScopes?: readonly string[];
  resource?: { type: string; id: string }; reasonCode?: string; reasonText?: string;   // reasonText sealed ENC(s:audit)
  visibleToBorrower?: boolean; visibilityHoldUntil?: Date;
  details?: Readonly<Record<string, string | number | boolean | null>>;
  ipHmac?: Buffer; uaFamily?: string;
}
export interface AuditService {
  append(tx: Tx, ev: AuditEventInput): Promise<{ eventId: Uuid; seq: number }>;
  appendDetached(plane: PlaneId | 'control', ev: AuditEventInput): Promise<{ eventId: Uuid; seq: number }>;
  /** append + tx.setClaim('access_event_id'): required before any lender or staff personal-data read. */
  recordDataAccess(tx: Tx, ev: AuditEventInput & { dataScopes: readonly string[] }): Promise<Uuid>;
}
export interface AccessLogEntry {
  seq: number; occurredAt: Date; actorType: ActorType; actorLabel: string; action: AuditAction;
  dataScopes: readonly string[]; purposeCode: PurposeCode | null; consentId: ConsentId | null; resourceType: string | null;
}
export interface AccessLogService {
  list(tx: Tx /* app_borrower */, opts: { afterSeq?: number; limit: number }): Promise<readonly AccessLogEntry[]>;
  render(entries: readonly AccessLogEntry[]): View;
  toLines(entries: readonly AccessLogEntry[]): readonly { seq: number; dayEs: string; lineEs: string }[];   // plain-text JSON feed (§10.7)
}

// ── notifications, events, jobs, uploads (§17, §3.5, §10.8) ───────────────────────────────────────
export interface NotifyService {
  enqueue(tx: Tx, msg: {
    templateId: NotificationTemplateId; params: Readonly<Record<string, string>>;
    to: { borrowerId: BorrowerId } | { phoneE164: string };   // phoneE164 only before an account exists
    dedupeKey: string;
  }): Promise<{ notificationId: Uuid; status: 'queued' | 'blocked_by_guard' }>;
  shortLink(tx: Tx, borrowerId: BorrowerId | null, targetPath: string): Promise<string>;   // `${webOrigin}/r/<code>`
  enqueueOrg(msg: { templateId: OrgNotificationTemplateId; toOrgUserId: OrgUserId; params: Readonly<Record<string, string>> }): Promise<void>;
  /** Pass-through to MessagingProvider.verifyInbound for the selfservice WhatsApp hook (§17.7). */
  verifyInbound(c: Context<AppEnv>): Promise<{ fromE164: string; text: string; providerRef: string; receivedAt: string } | null>;
}
export interface EventBus { emit<N extends DomainEventName>(tx: Tx, name: N, payload: DomainEventPayload<N>): Promise<Uuid> }
export interface JobsService { kick(jobName: string): void }
export interface UploadService {
  /** Outside any transaction: decrypts and assembles the chunks, re-checks SHA-256 and the sniffed type. */
  readAssembled(uploadId: UploadId, owner: BorrowerId):
    Promise<{ bytes: Uint8Array; sha256Hex: string; sniffedType: 'application/pdf' | 'image/jpeg' | 'image/png'; size: number; purpose: UploadPurpose }>;
  markConsumed(tx: Tx, uploadId: UploadId): Promise<void>;
}

// ── reviews, fraud, alerts (§15.5, §16) ──────────────────────────────────────────────────────────
export interface ReviewService {
  /** Without tx: opens its own app_system tx. review_one_open ⇒ returns the already-open item. */
  open(input: { queue: ReviewQueue; subjectType: string; subjectId: Uuid; borrowerId: BorrowerId; priority: 1 | 2 | 3 | 4 | 5;
    reasonCodes: readonly string[]; slaBusinessDays?: number }, tx?: Tx): Promise<ReviewItemId>;
  get(tx: Tx, id: ReviewItemId): Promise<ReviewItemView | null>;
}
export interface FraudFlagService {
  raise(input: { borrowerId: BorrowerId; code: FraudFlagCode; severity: 'low' | 'medium' | 'high';
    evidence: Readonly<Record<string, string | number | boolean>>;   // ids, counts, HMAC refs only
    confirmed?: boolean;                                       // already decided by two reviewers
    effect?: FraudEffect; openReview?: boolean },              // default openReview = severity ≥ medium
    tx?: Tx /* app_system */): Promise<{ flagId: Uuid; reviewItemId: ReviewItemId | null }>;   // confirmed ⇒ emits fraud.flag_resolved
  /** Called by the console's `fraud` review handler; emits fraud.flag_resolved. */
  resolve(tx: Tx /* app_system */, flagId: Uuid, input: { status: 'confirmed' | 'dismissed'; effect: FraudEffect; reviewers: readonly OrgUserId[] }): Promise<void>;
}
export interface AlertService {
  raise(a: { rule: AlertCode; severity: AlertSeverity; dedupeKey: string; subject: Readonly<Record<string, string>>; plane?: PlaneId }): Promise<void>;
}

// ── settings, gates, legal texts, reference data ─────────────────────────────────────────────────
export interface SettingsService {
  get<T = unknown>(key: string): T;
  request(by: OrgUserCtx, kind: SettingsChangeKind, targetRef: string, payload: unknown): Promise<Uuid>;
  approve(by: OrgUserCtx, requestId: Uuid): Promise<void>;     // approver ≠ requester (CHECK) + fresh assertion
  reject(by: OrgUserCtx, requestId: Uuid, note: string): Promise<void>;
  onApplied(kind: SettingsChangeKind, fn: (req: { id: Uuid; targetRef: string; payload: unknown }) => Promise<void>): void;
}
export interface GateStatusRow {
  id: GateId; titleEs: string; kind: 'organizational' | 'technical' | 'hybrid'; blocking: boolean;
  status: 'open' | 'in_progress' | 'evidence_submitted' | 'approved'; autoCheck: GateCheckResult | null; evidenceCount: number;
}
export interface GatesService {
  evaluate(): Promise<{ go: boolean; rows: readonly GateStatusRow[] }>;
  addEvidence(by: OrgUserCtx, gateId: GateId, e: { kind: 'document' | 'report' | 'test_run' | 'signed_letter' | 'screenshot' | 'link';
    title: string; bytes?: Uint8Array; link?: string; note?: string }): Promise<Uuid>;   // PII scan rejects (§3.4)
  approve(by: OrgUserCtx, gateId: GateId): Promise<void>;
}
export interface LegalTextVersion {
  id: Uuid; kind: LegalTextKind; version: string; title: string; summary: unknown; bodyMd: string; bodySha256Hex: string;
  audioEsRef: string | null; audioAyRef: string | null; effectiveFrom: Date; changeSummary: string; approvedRef: string | null;
}
export interface LegalTextService {
  current(kind: LegalTextKind): LegalTextVersion;
  get(kind: LegalTextKind, version: string): LegalTextVersion | null;
  history(kind: LegalTextKind): readonly LegalTextVersion[];
}
export interface GranteeRef {
  lenderId: LenderId; code: string; displayName: string;
  defaultRequest: { required: readonly OutboundScope[]; optional: readonly OutboundScope[] }; webhookEnabled: boolean;
}
export interface ShockPeriod { code: string; nameEs: string; kind: ShockKind; startDate: IsoDate; endDate: IsoDate; params: Readonly<Record<string, number>>; approvedRef: string | null }
export interface BenchmarkRow { version: string; category: 'food' | 'transport' | 'utilities' | 'school_per_student' | 'rent' | 'health';
  hhMin: number; hhMax: number; p10Centavos: number; p50Centavos: number; p90Centavos: number }
export interface ReferenceDataService {
  grantee(lenderId: LenderId): GranteeRef;
  granteeByCode(code: string): GranteeRef;
  branch(branchId: Uuid): { id: Uuid; lenderId: LenderId; code: string; name: string };
  gremio(gremioId: Uuid): { id: Uuid; code: string; name: string; marketName: string };
  benchmarks(version?: string): readonly BenchmarkRow[];
  shockPeriods(): readonly ShockPeriod[];
  shockFor(month: YearMonth): ShockPeriod | null;
  isBusinessDay(d: IsoDate): boolean;
  addBusinessDays(from: Date, n: number): Date;
}

// ── borrower and org authentication primitives (§6; pages owned by onboarding / selfservice) ──────
export type OtpPurpose = 'signup' | 'login_new_device' | 'step_up' | 'phone_change' | 'recovery';
export interface PinService {
  /** Charge-first verification outside transactions (§5.5); success writes a single-use pin_proofs row. */
  verify(c: Context<AppEnv>, input: { pin: string; purpose: PinProofPurpose; borrowerId?: BorrowerId /* pre-session login */ }):
    Promise<{ ok: true; pinProofId: Uuid } | { ok: false; reason: 'wrong_pin' | 'locked' | 'requires_recovery'; attemptsLeft?: number; lockedUntil?: Date }>;
}
export interface DeviceView { id: Uuid; label: string | null; status: 'cooling_off' | 'trusted' | 'revoked'; boundAt: Date; consentCapableAt: Date; current: boolean; hasPasskey: boolean }
export interface BorrowerAuthService {
  pin: PinService;
  otp: {
    send(c: Context<AppEnv>, input: { purpose: OtpPurpose; phoneE164?: string; borrowerId?: BorrowerId; flowId?: Uuid; stepUpId?: Uuid }):
      Promise<{ challengeId: Uuid; channel: 'whatsapp' | 'sms' } | { refused: 'rate_limited' | 'breaker_open' }>;
    verify(c: Context<AppEnv>, challengeId: Uuid, code: string): Promise<{ ok: true } | { ok: false; reason: 'wrong' | 'expired' | 'too_many' }>;
  };
  flows: {
    start(c: Context<AppEnv>, kind: 'signup' | 'login_new_device' | 'recovery' | 'phone_change',
      input: { phoneE164: string; acquisition?: { channel: AcquisitionChannel; ref: string | null } }): Promise<{ flowId: Uuid }>;
    completeSignup(c: Context<AppEnv>, flowId: Uuid, pin: string): Promise<{ borrowerId: BorrowerId }>;   // borrower, DEK, PIN, first device, session
    completeNewDeviceLogin(c: Context<AppEnv>, flowId: Uuid, pin: string): Promise<{ borrowerId: BorrowerId }>;   // cooling_off 24 h + NEW_DEVICE_ALERT
  };
  loginKnownDevice(c: Context<AppEnv>, input: { borrowerId: BorrowerId; pin: string } | { passkeyResponse: unknown }):
    Promise<{ ok: true } | { ok: false; reason: 'wrong_pin' | 'locked' | 'requires_recovery' | 'passkey_invalid' }>;
  recovery: { complete(c: Context<AppEnv>, recoveryCaseId: Uuid, newPin: string): Promise<void> };   // revokes old devices/sessions/passkeys; hold 24 h
  phone: { begin(c: Context<AppEnv>, newPhoneE164: string): Promise<{ phoneChangeId: Uuid }>; confirm(c: Context<AppEnv>, phoneChangeId: Uuid, otpCode: string): Promise<void> };
  changePin(c: Context<AppEnv>, newPin: string): Promise<void>;                       // after step-up pin.change
  devices: { list(tx: Tx): Promise<readonly DeviceView[]>; revoke(tx: Tx, deviceId: Uuid, reason: string): Promise<void>; forgetThisPhone(c: Context<AppEnv>): Promise<void> };
  passkeys: { registrationOptions(c: Context<AppEnv>): Promise<unknown>; register(c: Context<AppEnv>, response: unknown): Promise<void> };   // after step-up passkey.register
  sessions: { revokeAll(tx: Tx, borrowerId: BorrowerId, reason: string, exceptSessionId?: Uuid): Promise<number> };
}
export interface OrgAuthService {
  invite(by: OrgUserCtx, input: { orgId: OrgId; email: string; roles: readonly OrgRole[]; branchId?: Uuid }): Promise<{ inviteId: Uuid } | { changeRequestId: Uuid }>;
  requestOffboarding(userId: OrgUserId, by: OrgUserCtx): Promise<void>;              // sets offboard_requested_at
  offboard(userId: OrgUserId, reason: string, by: OrgUserCtx): Promise<void>;        // control tx, then BO-B tx (§15.7)
  revokeSessions(userId: OrgUserId, by: OrgUserCtx): Promise<number>;
}

// ── lender access (§7.10 E3/E6) ──────────────────────────────────────────────────────────────────
export interface ApplicationAccessCtx {
  tx: Tx;                                                      // app_lender, consent_id claim set
  applicationId: ApplicationId; consentId: ConsentId; borrowerId: BorrowerId; applicantId: ApplicantId; lenderId: LenderId;
  scopes: readonly OutboundScope[]; purpose: PurposeCode; applicationRef: string; consentExpiresAt: Date;
  recordAccess(action: AuditAction, scopes: readonly OutboundScope[]): Promise<Uuid>;
  readSections(scopes: readonly OutboundScope[], query?: LenderReadCtx['query']): Promise<readonly ScopedSection[]>;
}
export interface LenderAccessService {
  /** E3: loan_officer (branch scope) or risk_manager of the consent's lender, consent effective — otherwise 404. */
  withApplicationConsent<T>(c: Context<AppEnv>, applicationId: ApplicationId, fn: (a: ApplicationAccessCtx) => Promise<T>): Promise<T>;
}

// ── the aggregate handed to every module ──────────────────────────────────────────────────────────
export interface PlatformServices {
  config: { launchMode: 'dev' | 'staging' | 'pilot'; webOrigin: string; partnerOrigin: string; consoleOrigin: string; apiBaseUrl: string };
  planes: PlaneRegistry; control: ControlPlaneHandle;
  clock: Clock; ids: IdService; log: Logger; crypto: FieldCrypto;
  audit: AuditService; accessLog: AccessLogService;
  notify: NotifyService; events: EventBus; jobs: JobsService; uploads: UploadService;
  reviews: ReviewService; fraud: FraudFlagService; alerts: AlertService;
  settings: SettingsService; gates: GatesService; legal: LegalTextService; reference: ReferenceDataService;
  borrowerAuth: BorrowerAuthService; orgAuth: OrgAuthService; lenderAccess: LenderAccessService;
  dataRights: { contributors(): readonly { module: ModuleKey; contributor: DataRightsContributor }[] };
  /** The only way a request handler opens app_system; `label` ∈ SYSTEM_TX_ALLOWLIST[module] (§20.0, §24.2), also the `job` claim. */
  system<T>(label: string, fn: (tx: Tx) => Promise<T>, plane?: PlaneId): Promise<T>;
}
```

### 20.3 `adapters.ts` — external systems (mocks in §1.2; production replacements behind the same interfaces)

```ts
// src/contracts/adapters.ts
import type { LivenessMode, ScanVerdict } from './vocab.ts';
import type { PlaneId, IdentityCheckId, IsoDate } from './primitives.ts';

// ── KMS / HSM (§5.2) ──────────────────────────────────────────────────────────────────────────────
export type KeyPurpose = 'borrower' | 'otp' | 'notify' | 'audit' | 'idem' | 'archive' | 'exports' | 'retention' | 'support'
  | 'staging' | 'object' | 'upload';
export type HmacKeyName = 'ci' | 'phone' | 'device' | 'counterparty' | 'codes' | 'ip' | 'session';
export type SigningKeyName = 'ledger' | 'webhook';
export interface WrapContext { kind: 'borrower' | 'system' | 'object'; ownerId: string; version: number }
export interface Kms {
  readonly plane: PlaneId | 'control';
  generateDataKey(purpose: KeyPurpose, ctx: WrapContext): Promise<{ plaintext: Buffer; wrapped: Buffer; kekVersion: number }>;
  unwrap(wrapped: Buffer, ctx: WrapContext, kekVersion: number): Promise<Buffer>;
  rewrap(wrapped: Buffer, ctx: WrapContext, fromKekVersion: number): Promise<{ wrapped: Buffer; kekVersion: number }>;
  hmac(key: HmacKeyName, data: Uint8Array, opts?: { version?: number; day?: string }): Buffer;
  sign(key: SigningKeyName, data: Uint8Array): { signature: Buffer; keyId: string };
  verify(keyId: string, data: Uint8Array, signature: Uint8Array): boolean;
  publicJwks(): { keys: Array<{ kty: 'OKP'; crv: 'Ed25519'; x: string; kid: string; use: 'sig' }> };
  pinPepper(version?: number): { version: number; secret: Buffer };
  keyAges(): readonly { name: string; version: number; createdAt: Date }[];          // keys.rotation_check (A22)
}

// ── write-once object storage (§3.4) ──────────────────────────────────────────────────────────────
export type BucketName = 'documents' | 'display' | 'kyc-raw' | 'certificates' | 'audit-archive' | 'exports'
  | 'repayment-files' | 'uploads-staging' | 'evidence';
export interface ObjectMeta {
  sha256Hex: string /* plaintext */; contentType: string; retainUntil?: string; legalHold?: boolean; deleteAfter?: string;
  /** base64url of FieldCrypto.sealObject().dekWrapped when the owning row has no DEK column (§3.4) */
  dekWrapped?: string;
}
export interface ObjectStore {
  put(bucket: BucketName, key: string, ciphertext: Uint8Array, meta: ObjectMeta): Promise<void>;   // ObjectExistsError if present
  get(bucket: BucketName, key: string): Promise<{ ciphertext: Uint8Array; meta: ObjectMeta }>;
  exists(bucket: BucketName, key: string): Promise<boolean>;
  delete(bucket: BucketName, key: string): Promise<void>;          // ObjectLockedError while retainUntil > now or legalHold
  setLegalHold(bucket: BucketName, key: string, on: boolean): Promise<void>;
  list(bucket: BucketName, prefix: string): AsyncIterable<string>;
}

// ── identity verification (§12.2) ─────────────────────────────────────────────────────────────────
export type LivenessPrompt = 'turn_left' | 'turn_right' | 'look_up' | 'smile' | 'blink_twice';
export interface KycImage { kind: 'ci_front' | 'ci_back' | 'selfie' | 'liveness_frame'; contentType: 'image/jpeg' | 'image/png'; bytes: Uint8Array }
export interface KycSubmitRequest {
  checkId: IdentityCheckId; purpose: 'onboarding' | 'recovery'; livenessMode: LivenessMode; images: readonly KycImage[];
  /** Honored only by the mock and only when KYC_PROVIDER=mock and LAUNCH_MODE≠pilot (§1.2). */
  mock?: { scenario?: string; identity?: string };
}
export interface KycVendorResult {
  status: 'done'; vendorRef: string;
  document: { result: 'authentic' | 'suspicious' | 'unreadable'; score: number };
  liveness: { result: 'pass' | 'fail' | 'inconclusive'; score: number };
  face: { result: 'match' | 'no_match' | 'inconclusive'; score: number };
  risk: 'low' | 'high';
  extracted: { fullName: string; ci: { number: string; complement: string | null; expedition: string }; dob: IsoDate; expiry: IsoDate | null } | null;
  faceClusterId: string | null;                                // vendor face-search cluster; stored only as HMAC
}
export interface KycVendor {
  readonly name: string;
  submit(req: KycSubmitRequest): Promise<{ vendorRef: string }>;                     // timeout 20 s (§3.7)
  getResult(vendorRef: string): Promise<KycVendorResult | { status: 'pending' }>;
  requestActiveChallenge(vendorRef: string): Promise<{ challengeId: string; prompts: readonly LivenessPrompt[] }>;
  submitActive(vendorRef: string, challengeId: string, frames: readonly KycImage[]): Promise<void>;
  matchFace(probeVendorRef: string, enrolledVendorRef: string): Promise<{ result: 'match' | 'no_match' | 'inconclusive'; score: number }>;   // recovery 1:1
  deleteMedia(vendorRef: string): Promise<{ deletedAt: string }>;                   // called by onboarding.kyc_purge_raw
}
/** Seam only (SEGIP / Ciudadanía Digital); no implementation in the MVP (§1.4). */
export interface IdentityAuthority { readonly available: false }

// ── Banco A core: QR and account history pull (§7.15) ───────────────────────────────────────────
export interface BancoAAuthorizationProof {
  consent_id: string; text_version: string; text_sha256: string; granted_at: string;
  receipt: { payload_b64url: string; signature_b64url: string; key_id: string };      // our signed consent receipt
}
export type BancoAPullResult =
  | { status: 'not_a_client' }
  | { status: 'ok'; responseSha256Hex: string;
      accounts: readonly { accountRef: string; kind: 'savings' | 'current' | 'wallet'; balanceCentavos: number }[];
      transactions: readonly { accountRef: string; date: IsoDate; amountCentavos: number; direction: 'in' | 'out';
        channel: 'qr' | 'transfer' | 'cash' | 'card' | 'other'; counterpartyRef: string; ownAccount: boolean }[];
      loans: readonly { loanRef: string; monthlyPaymentCentavos: number; remainingInstallments: number; status: 'current' | 'late' | 'reprogrammed' }[] };
export interface BancoACore {
  pull(req: { authorization: BancoAAuthorizationProof; ciNumber: string; months: 12 }): Promise<BancoAPullResult>;   // timeout 10 s
}

// ── messaging (§17.1) ────────────────────────────────────────────────────────────────────────────
export interface OutboundMessage { channel: 'whatsapp' | 'sms'; toE164: string; text: string; templateId: string; templateVersion: number; idempotencyKey: string }
export interface InboundWhatsApp { fromE164: string; text: string; providerRef: string; receivedAt: string }
export interface MessagingProvider {
  readonly name: string;
  readonly channels: readonly ('whatsapp' | 'sms')[];
  send(msg: OutboundMessage): Promise<{ status: 'sent'; providerRef: string } | { status: 'rejected'; reason: 'no_whatsapp' | 'invalid_number' | 'transient' }>;   // timeout 5 s
  verifyInbound(req: { headers: Readonly<Record<string, string>>; rawBody: Uint8Array }): InboundWhatsApp | null;
  parseReceipt(req: { headers: Readonly<Record<string, string>>; rawBody: Uint8Array }): { providerRef: string; status: 'delivered' | 'failed' } | null;
}

// ── PDF signing (§13.4) ──────────────────────────────────────────────────────────────────────────
export interface SignatureProvider {
  readonly kind: 'dev_p12' | 'agetic' | 'private_certifier';
  sign(pdfWithPlaceholder: Uint8Array): Promise<{ signedPdf: Uint8Array; signerCertFingerprint: string; certified: boolean }>;   // timeout 10 s
}

// ── malware scanning (§11.3) ─────────────────────────────────────────────────────────────────────
export interface MalwareScanner {
  readonly name: string;
  scan(bytes: Uint8Array, declared: { contentType: 'application/pdf' | 'image/jpeg' | 'image/png' }): Promise<{ verdict: ScanVerdict; signatures: readonly string[] }>;
}

// ── security telemetry ────────────────────────────────────────────────────────────────────────────
export interface SiemRecord { at: string; plane: PlaneId | 'control'; kind: 'alert' | 'audit'; code: string; severity?: string; subject: Readonly<Record<string, string>> }
export interface SiemSink { write(r: SiemRecord): Promise<void> }
export interface GeoIp { lookup(ip: string): { country: string; city: string; coords: readonly [number, number] } | null }   // org users only
export interface BotGuard {
  renderToken(formId: string): string;                         // HMAC, valid 3 s – 2 h
  check(input: { formId: string; renderToken: string; honeypot: string | undefined; pow?: string }):
    { ok: true } | { ok: false; reason: 'honeypot' | 'too_fast' | 'expired' | 'pow_required' | 'pow_invalid' };
  powChallenge(): { challenge: string; difficultyBits: number } | null;   // null while escalation is off
}

// ── future seams ──────────────────────────────────────────────────────────────────────────────────
export interface PasanakuDataSource { status(): Promise<'not_connected'> }          // Sommos (§26)
export interface OrgIdentityProvider {                                              // Banco A OIDC federation (§6.2)
  authenticate(callback: { code: string; state: string }): Promise<{ subject: string; email: string; amr: readonly string[] }>;
}
```

### 20.4 `services.ts` — every cross-module service (one owner each)

```ts
// src/contracts/services.ts
import type { Tx } from './platform.ts';
import type { BorrowerCtx, OrgUserCtx } from './http.ts';
import type { ModuleContext } from './module.ts';
import type {
  ModuleKey, KycStatus, Tier, Evidence, DataSource, DataItemFlag, DocumentKind, ConsentDirection, ConsentStatus, PurposeCode,
  ScopeToken, OutboundScope, CertificateStatus, CeilingComputedFor, CeilingReasonCode, DecisionReasonCode, ApplicationStatus,
  BusinessType, ObligationKind, HousingMode,
} from './vocab.ts';
import type {
  Uuid, BorrowerId, ConsentId, DocumentId, IdentityCheckId, CertificateId, CertificatePublicId, ApplicationId, LenderId,
  UploadId, IsoDate, YearMonth,
} from './primitives.ts';

// ── onboarding ────────────────────────────────────────────────────────────────────────────────────
export interface IdentityStatusView { kycStatus: KycStatus; verifiedAt: Date | null; isAdult: boolean | null; openReview: boolean }
export interface VerifiedIdentity {
  fullName: string; ci: { number: string; complement: string | null; expedition: string }; dob: IsoDate | null;
  nit: string | null;                                          // always null for app_lender (column not granted, §4.6)
  verifiedAt: Date; identityCheckId: IdentityCheckId; tier: 'verified'; source: 'kyc_vendor';
}
export interface HolderSummary { fullName: string; initials: string /* 'J. M. Q.' */; ciMasked: string /* '****012 LP' */; ciLast3: string; verifiedAt: IsoDate }
export interface IdentityService {
  getStatus(tx: Tx, borrowerId: BorrowerId): Promise<IdentityStatusView>;
  /** Decrypts: app_borrower (own), app_lender (lend('identity')), app_staff (stf), app_system. */
  getVerifiedIdentity(tx: Tx, borrowerId: BorrowerId): Promise<VerifiedIdentity | null>;
  getHolderSummary(tx: Tx, borrowerId: BorrowerId): Promise<HolderSummary | null>;          // certificate snapshot (§13.2)
}

// ── documents ─────────────────────────────────────────────────────────────────────────────────────
export interface DocumentStatusView {
  documentId: DocumentId; kind: DocumentKind; uploadedAt: Date;
  status: 'processing' | 'usable' | 'unusable' | 'superseded' | 'shredded';
  scanStatus: 'pending' | 'clean' | 'infected' | 'suspicious' | 'error';
  forensicsStatus: 'pending' | 'pass' | 'warn' | 'fail' | 'warn_accepted' | 'rejected';
  parseStatus: 'pending' | 'parsed' | 'not_applicable' | 'unsupported' | 'failed' | 'timeout';
  periodStart: IsoDate | null; periodEnd: IsoDate | null;
  integrityCode: string;                                       // first 16 hex chars of sha256, grouped (§11.10)
  copyKey: 'processing' | 'usable' | 'in_review' | 'unsupported' | 'unusable_security' | 'rejected';
}
export interface ParsedStatement {
  parserId: string; parserVersion: string; period: { start: IsoDate; end: IsoDate };
  accountRefLast4: string | null; holderName: string | null;
  openingBalanceCentavos: number | null; closingBalanceCentavos: number | null;
  printedTotals: { qrCreditsCentavos: number | null; qrCreditCount: number | null; creditsCentavos: number | null; debitsCentavos: number | null };
  transactions: readonly { date: IsoDate; direction: 'in' | 'out'; channel: 'qr' | 'transfer' | 'cash' | 'card' | 'other'; amountCentavos: number; counterpartyHmacHex: string | null }[];
  months: readonly { month: YearMonth; qrInCentavos: number; qrInCount: number; otherInCentavos: number }[];
}
export interface DocumentService {
  /** Own transactions: read the assembled upload → seal → WORM put → insert `documents` (app_borrower) → kick documents.process. */
  consumeUpload(borrower: BorrowerCtx, input: { uploadId: UploadId; kind: DocumentKind; declaredIssuer?: string }):
    Promise<{ documentId: DocumentId; duplicateOfOwn: boolean }>;
  getStatus(tx: Tx, documentId: DocumentId): Promise<DocumentStatusView | null>;
  listForBorrower(tx: Tx, borrowerId: BorrowerId): Promise<readonly DocumentStatusView[]>;
  readParse(tx: Tx /* app_system */, documentId: DocumentId): Promise<ParsedStatement | null>;
  evidenceInfo(tx: Tx, documentId: DocumentId): Promise<{ sha256Hex: string; eligible: boolean }>;   // §11.1 eligibility
}

// ── profile ───────────────────────────────────────────────────────────────────────────────────────
export interface IncomeMonthView {
  month: YearMonth; centavos: number; tier: Tier; evidence: Evidence | null; source: DataSource; verifiedAt: Date | null;
  shockPeriodCode: string | null; flags: readonly DataItemFlag[]; sourceDocumentId: DocumentId | null;
}
export interface IncomeSummaryView {
  summaryId: Uuid; algoVersion: 'income-summary-v1';
  medianCentavos: number; meanCentavos: number;
  best: { month: YearMonth; centavos: number }; worst: { month: YearMonth; centavos: number };
  cv: string; variationEs: 'poco' | 'bastante' | 'mucho';
  monthsUsed: number; excludedShockMonths: readonly YearMonth[];
  tierMix: 'verified' | 'mixed' | 'self_reported_doc';
  months: readonly IncomeMonthView[]; inputsHashHex: string; computedAt: Date;
}
/** §14.7 inputs object without model_version/params_version (outputs adds them). */
export interface CeilingInputs {
  asOf: IsoDate;
  income: { summaryId: Uuid; months: readonly { month: YearMonth; shock: boolean;
    items: readonly { id: Uuid; centavos: number; tier: Tier; evidence: Evidence | null; downgraded: boolean }[] }[] };
  business: { type: BusinessType; costs: { id: Uuid; centavos: number; tier: Tier } | null };
  essentials: { id: Uuid; householdSize: number; housingMode: HousingMode; benchmarkVersion: string;
    amounts: { rent: number; food: number; school: number; transport: number; utilities: number; health: number } } | null;
  obligations: readonly { id: Uuid; kind: ObligationKind; formality: 'formal' | 'informal'; monthlyEquivCentavos: number; tier: Tier }[];
  savings: readonly { id: Uuid; centavos: number; tier: Tier }[];
  flags: { dataQualityFlag: 'none' | 'false_information_confirmed'; itemsInReview: number };
}
export interface ProfileService {
  getIncomeSummary(tx: Tx, borrowerId: BorrowerId): Promise<IncomeSummaryView | null>;   // own / lend('income') / stf / sys
  getCeilingInputs(tx: Tx /* app_system */, borrowerId: BorrowerId): Promise<CeilingInputs>;
  getCompleteness(tx: Tx /* app_borrower */, borrowerId: BorrowerId):
    Promise<{ percent: number; verified: number; selfReported: number; missing: readonly ('income' | 'obligations' | 'essentials' | 'business')[] }>;
  applyTierDowngrade(tx: Tx /* app_system */, borrowerId: BorrowerId, input: { flagId: Uuid; until: Date }): Promise<void>;   // §16.6
  liftTierDowngrade(tx: Tx /* app_system */, borrowerId: BorrowerId, input: { reason: 'expired' | 'appeal_upheld' }): Promise<void>;
}

// ── consent ───────────────────────────────────────────────────────────────────────────────────────
export interface EffectiveConsent {
  consentId: ConsentId; borrowerId: BorrowerId; lenderId: LenderId; direction: ConsentDirection; purpose: PurposeCode;
  applicationRef: string | null; scopes: readonly ScopeToken[]; grantedAt: Date; expiresAt: Date; parentConsentId: ConsentId | null;
}
export interface ConsentSummary {
  consentId: ConsentId; lenderDisplayName: string; purpose: PurposeCode; status: ConsentStatus;
  grantedAt: Date; expiresAt: Date; endedAt: Date | null; scopes: readonly ScopeToken[];
  children: readonly { consentId: ConsentId; purpose: PurposeCode; status: ConsentStatus }[];
}
export interface ConsentRequestCreate {
  mode: 'assisted' | 'remote'; applicationRef: string; branchId: Uuid | null;
  items: readonly { scope: OutboundScope; selected: boolean }[];   // required items are forced on (§7.6)
  target?: { phoneE164: string } | { shareCode: string } | { borrowerId: BorrowerId };   // targeted ⇒ only that borrower can claim
}
export interface ConsentService {
  getEffective(tx: Tx, consentId: ConsentId): Promise<EffectiveConsent | null>;    // active ∧ expires_at > now, read every time (no cache)
  listForBorrower(tx: Tx /* app_borrower */, borrowerId: BorrowerId): Promise<readonly ConsentSummary[]>;
  hasEffectiveChild(tx: Tx, parentConsentId: ConsentId, purpose: 'repayment_reporting' | 'rebuild_referral'): Promise<ConsentId | null>;
  createRequest(tx: Tx /* app_lender */, by: OrgUserCtx, input: ConsentRequestCreate):
    Promise<{ requestId: Uuid; code: string /* 6 digits, shown once */; qrUrl: string; expiresAt: Date }>;
  getRequestStatus(tx: Tx /* app_lender */, requestId: Uuid):
    Promise<{ status: 'pending' | 'claimed' | 'granted' | 'declined' | 'expired' | 'cancelled'; claimerHint: string | null; consentId: ConsentId | null }>;
  cancelRequest(tx: Tx /* app_lender */, requestId: Uuid): Promise<void>;
  revokeAllForDeletion(tx: Tx /* app_system */, borrowerId: BorrowerId): Promise<number>;        // reason account_deletion
  pauseAll(tx: Tx /* app_system */, borrowerId: BorrowerId): Promise<number>;                    // "Pausar todo", reason device_compromise
  applyConsentBlock(tx: Tx /* app_system */, borrowerId: BorrowerId, input: { flagId: Uuid; until: Date }): Promise<void>;   // sets consent_hold_until
}
export interface ShareCodeService {
  /** Two rows, one plaintext code: certificate_verify + lender_lookup (§13.5). */
  issueForCertificate(tx: Tx /* app_system */, borrowerId: BorrowerId, certificateId: CertificateId, expiresAt: Date): Promise<{ code: string }>;
  showForCertificate(tx: Tx /* app_borrower */, certificateId: CertificateId): Promise<{ code: string; expiresAt: Date } | null>;   // decrypts code_enc
  rotateForCertificate(tx: Tx /* app_borrower */, certificateId: CertificateId): Promise<{ code: string }>;
  revokeForCertificate(tx: Tx, certificateId: CertificateId): Promise<void>;
  /** share_code_resolve(): server-only answer; unknown ≡ not found (no enumeration). */
  resolveForLender(tx: Tx /* app_lender */, code: string): Promise<{ borrowerId: BorrowerId; applicationId: ApplicationId | null } | null>;
}

// ── outputs ───────────────────────────────────────────────────────────────────────────────────────
export interface CertificateMeta {
  certificateId: CertificateId; publicId: CertificatePublicId; version: number; status: CertificateStatus;
  issuedAt: Date; expiresAt: Date; snapshotHashHex: string; pdfSha256Hex: string;
  signer: 'dev_p12' | 'agetic' | 'private_certifier'; certified: boolean; verifyUrl: string;
}
export interface CertificateService {
  readActive(tx: Tx, borrowerId: BorrowerId): Promise<CertificateMeta | null>;     // own / lend('certificate') / stf
  readPdf(tx: Tx, certificateId: CertificateId): Promise<Uint8Array>;              // same roles; IntegrityError on mismatch
}
export interface CeilingAmount { termMonths: number; annualRate: string /* '0.18' */; maxAmountCentavos: number }
export interface CeilingReason { code: CeilingReasonCode; textEs: string; impactCentavos?: number }
export interface CeilingView {
  ceilingResultId: Uuid; maxInstallmentCentavos: number; amounts: readonly CeilingAmount[]; reasons: readonly CeilingReason[];
  inputTiers: { income: string; essentials: string; obligations: string; savings: string };
  modelVersion: string; paramsVersion: string; inputsHashHex: string; computedAt: Date;
  noticeEs: 'Esto no es un puntaje. La decisión es de la entidad.';
}
export interface CeilingService {
  ensureCurrent(borrowerId: BorrowerId, computedFor: CeilingComputedFor): Promise<{ ceilingResultId: Uuid; recomputed: boolean }>;   // own app_system tx
  read(tx: Tx, borrowerId: BorrowerId, opts?: { termMonths?: number; annualRatePpm?: number }): Promise<CeilingView | null>;   // own / lend('ceiling') / stf
  amounts(maxInstallmentCentavos: number, termMonths: readonly number[], annualRatePpm: number): readonly CeilingAmount[];   // pure, §14.4 step 11
}

// ── lender ────────────────────────────────────────────────────────────────────────────────────────
export interface ReferralContext {
  referralId: Uuid; lenderId: LenderId; lenderDisplayName: string; applicationId: ApplicationId;
  reasonCodes: readonly DecisionReasonCode[]; requestedInstallmentCentavos: number | null; decidedAt: Date;
}
export interface MyApplicationView { applicationRef: string; lenderDisplayName: string; status: ApplicationStatus; openedAt: Date; decidedAt: Date | null }
export interface LenderService {
  getReferralContext(tx: Tx /* app_system */, referralId: Uuid): Promise<ReferralContext | null>;
  listMyApplications(tx: Tx /* app_borrower, view my_applications */, borrowerId: BorrowerId): Promise<readonly MyApplicationView[]>;
}

// ── console ───────────────────────────────────────────────────────────────────────────────────────
export interface SupportService {
  issueCode(tx: Tx /* app_borrower */, borrowerId: BorrowerId): Promise<{ code: string /* 6 digits, shown once */; expiresAt: Date }>;
}

// ── selfservice ───────────────────────────────────────────────────────────────────────────────────
export interface ComplaintService {
  /** CS5 "Reportar abuso" (§7.17): same transaction as the revoke. */
  createFromAbuseReport(tx: Tx /* app_borrower */, input: { borrowerId: BorrowerId; consentId: ConsentId; requestId: Uuid | null }):
    Promise<{ complaintId: Uuid; trackingNo: string; responseDueAt: Date }>;
}

// ── registry ──────────────────────────────────────────────────────────────────────────────────────
export interface Services {
  identity: IdentityService; documents: DocumentService; profile: ProfileService;
  consent: ConsentService; shareCodes: ShareCodeService;
  certificates: CertificateService; ceiling: CeilingService;
  lender: LenderService; support: SupportService; complaints: ComplaintService;
}
export const SERVICE_OWNERS: { readonly [K in keyof Services]: ModuleKey } = {
  identity: 'onboarding', documents: 'documents', profile: 'profile', consent: 'consent', shareCodes: 'consent',
  certificates: 'outputs', ceiling: 'outputs', lender: 'lender', support: 'console', complaints: 'selfservice',
};
export type ServiceFactories = { [K in keyof Services]: (ctx: ModuleContext) => Services[K] };
```

### 20.5 `events.ts` — domain events (transactional outbox `domain_events`; payloads are ids, codes and counts only)

```ts
// src/contracts/events.ts
import type {
  ModuleKey, OnboardingStep, KycFinalDecision, ConsentDirection, PurposeCode, ScopeToken, ScopeType, ConsentEndReason,
  Decision, DecisionReasonCode, RepaymentStatus, ReviewQueue, FraudFlagCode, FraudEffect, ComplaintCategory, ComplaintChannel,
  VerifyResult, AcquisitionChannel,
} from './vocab.ts';
import type { Uuid, IsoDateTime, YearMonth } from './primitives.ts';

export interface DomainEventMap {
  'borrower.signed_up':               { borrower_id: Uuid; acquisition_channel: AcquisitionChannel; promoter_ticket_id: Uuid | null };
  'borrower.onboarding_step_changed': { borrower_id: Uuid; step: OnboardingStep };
  'borrower.device_bound':            { borrower_id: Uuid; device_id: Uuid; first_device: boolean };
  'borrower.phone_changed':           { borrower_id: Uuid };
  'borrower.recovered':               { borrower_id: Uuid; recovery_case_id: Uuid };
  'borrower.deletion_scheduled':      { borrower_id: Uuid; deletion_request_id: Uuid };
  'borrower.deletion_cancelled':      { borrower_id: Uuid; deletion_request_id: Uuid };
  'borrower.deleted':                 { borrower_id: Uuid };
  'identity.decided':                 { borrower_id: Uuid; identity_check_id: Uuid; decision: KycFinalDecision | 'review'; decided_by: 'auto' | 'review' };
  'document.processed':               { borrower_id: Uuid; document_id: Uuid; status: 'usable' | 'unusable'; forensics_status: string; parse_status: string };
  'document.parsed':                  { borrower_id: Uuid; document_id: Uuid; evidence_eligible: boolean };
  'document.reviewed':                { borrower_id: Uuid; document_id: Uuid; outcome: 'accept' | 'reject_unreadable' | 'reject_forgery' };
  'bancoa.pull_completed':          { borrower_id: Uuid; pull_id: Uuid; status: 'succeeded' | 'failed' | 'not_a_client' };
  'income.changed':                   { borrower_id: Uuid; source: 'bancoa_pull' | 'statement_upload' | 'self_report' | 'review'; months: readonly YearMonth[] };
  'profile.changed':                  { borrower_id: Uuid; changed_scopes: readonly ScopeType[] };
  'consent.granted':                  { consent_id: Uuid; borrower_id: Uuid; lender_id: Uuid; direction: ConsentDirection; purpose_code: PurposeCode;
                                        parent_consent_id: Uuid | null; scope_tokens: readonly ScopeToken[]; application_ref: string | null; request_id: Uuid | null };
  'consent.revoked':                  { consent_id: Uuid; borrower_id: Uuid; lender_id: Uuid; purpose_code: PurposeCode; reason_code: ConsentEndReason };
  'consent.expired':                  { consent_id: Uuid; borrower_id: Uuid; lender_id: Uuid; purpose_code: PurposeCode };
  'consent.completed':                { consent_id: Uuid; borrower_id: Uuid; lender_id: Uuid; purpose_code: PurposeCode; reason_code: ConsentEndReason };
  'consent.request_created':          { request_id: Uuid; lender_id: Uuid; mode: 'assisted' | 'remote'; targeted: boolean };
  'consent.abuse_reported':           { consent_id: Uuid; borrower_id: Uuid; lender_id: Uuid; officer_user_id: Uuid | null; complaint_id: Uuid };
  'certificate.issued':               { borrower_id: Uuid; certificate_id: Uuid; version: number };
  'certificate.revoked':              { borrower_id: Uuid; certificate_id: Uuid };
  'certificate.verified':             { borrower_id: Uuid; certificate_id: Uuid; result: VerifyResult };
  'ceiling.computed':                 { borrower_id: Uuid; ceiling_result_id: Uuid };
  'ceiling.params_activated':         { params_version: string };
  'lender.application_opened':        { application_id: Uuid; consent_id: Uuid; borrower_id: Uuid; lender_id: Uuid };
  'lender.decision_recorded':         { application_id: Uuid; decision_id: Uuid; consent_id: Uuid; borrower_id: Uuid; lender_id: Uuid;
                                        decision: Decision; reason_code: DecisionReasonCode };
  'loan.created':                     { loan_id: Uuid; borrower_id: Uuid; lender_id: Uuid; reporting_consent_id: Uuid | null };
  'repayment.reported':               { loan_id: Uuid; borrower_id: Uuid; lender_id: Uuid; period: YearMonth; status: RepaymentStatus };
  'referral.created':                 { referral_id: Uuid; borrower_id: Uuid; lender_id: Uuid; application_id: Uuid };
  'review.resolved':                  { review_item_id: Uuid; queue: ReviewQueue; subject_type: string; subject_id: Uuid; borrower_id: Uuid; outcome: string };
  'fraud.flag_raised':                { flag_id: Uuid; borrower_id: Uuid; code: FraudFlagCode; severity: 'low' | 'medium' | 'high' };
  'fraud.flag_resolved':              { flag_id: Uuid; borrower_id: Uuid; code: FraudFlagCode; status: 'confirmed' | 'dismissed'; effect: FraudEffect };
  'complaint.created':                { complaint_id: Uuid; borrower_id: Uuid | null; category: ComplaintCategory; channel: ComplaintChannel };
  'rebuild.plan_started':             { plan_id: Uuid; borrower_id: Uuid; origin: 'referral' | 'self' };
  'rebuild.checkin_completed':        { plan_id: Uuid; borrower_id: Uuid; month: YearMonth };
}
export type DomainEventName = keyof DomainEventMap;
export type DomainEventPayload<N extends DomainEventName> = DomainEventMap[N];
export interface DomainEvent<N extends DomainEventName = DomainEventName> {
  event_id: Uuid; seq: number; name: N; payload: DomainEventMap[N]; occurred_at: IsoDateTime;
}
/** Who may emit each event (boot check + static check on events.emit call sites). */
export const EVENT_PRODUCERS: { readonly [N in DomainEventName]: ModuleKey | 'foundation' } = {
  'borrower.signed_up': 'foundation', 'borrower.onboarding_step_changed': 'onboarding', 'borrower.device_bound': 'foundation',
  'borrower.phone_changed': 'foundation', 'borrower.recovered': 'foundation', 'borrower.deletion_scheduled': 'selfservice',
  'borrower.deletion_cancelled': 'selfservice', 'borrower.deleted': 'selfservice', 'identity.decided': 'onboarding',
  'document.processed': 'documents', 'document.parsed': 'documents', 'document.reviewed': 'documents',
  'bancoa.pull_completed': 'profile', 'income.changed': 'profile', 'profile.changed': 'profile',
  'consent.granted': 'consent', 'consent.revoked': 'consent', 'consent.expired': 'consent', 'consent.completed': 'consent',
  'consent.request_created': 'consent', 'consent.abuse_reported': 'consent',
  'certificate.issued': 'outputs', 'certificate.revoked': 'outputs', 'certificate.verified': 'outputs',
  'ceiling.computed': 'outputs', 'ceiling.params_activated': 'outputs',
  'lender.application_opened': 'lender', 'lender.decision_recorded': 'lender', 'loan.created': 'lender',
  'repayment.reported': 'lender', 'referral.created': 'lender',
  'review.resolved': 'foundation', 'fraud.flag_raised': 'foundation', 'fraud.flag_resolved': 'foundation',
  'complaint.created': 'selfservice', 'rebuild.plan_started': 'selfservice', 'rebuild.checkin_completed': 'selfservice',
};
```

Main subscriptions (each handler is idempotent by `event_id`, `app_system`):

| Event | Handler (module) | Effect |
|---|---|---|
| `consent.granted` (loan_evaluation) | lender `lender.open_application` | insert `loan_applications` + `lender_applicant_ids`; flip the claimed `consent_requests` row to `granted`; `lender.application_opened` |
| `consent.granted` (with `certificate:signed`) | outputs `outputs.auto_certificate` | issue a certificate (§13.4), reason `consent_grant` |
| `consent.granted` (bancoa_data_pull) | profile `profile.start_pull` | create `bancoa_pulls` and run the pull job |
| `consent.revoked` / `.expired` (bancoa_data_pull) | profile `profile.stop_refresh` | stop monthly refreshes |
| `document.parsed` | profile `profile.ingest_statement` | `income_transactions` + `data_items` + recompute the summary ⇒ `income.changed` |
| `document.reviewed` (accept) | profile `profile.upgrade_evidence` | superseding rows with `document_attached` |
| `income.changed` / `profile.changed` | outputs `outputs.ceiling_recompute` (debounced 2 min), consent `consent.profile_updated_debounce` | ceiling; `profile.updated` webhooks (E7) |
| `fraud.flag_resolved` | profile (`tier_downgrade`, `income_exclusion`), consent (`consent_block`) | §16.6 |
| `referral.created` | selfservice `selfservice.offer_plan` | `REFERRAL_OFFER` + plan draft |
| `lender.decision_recorded` | selfservice `selfservice.rebuild_progress` | plan progress if a plan is active |
| `identity.decided` | onboarding `onboarding.promoter_status` | `promoter_tickets.status_cached` |
| `consent.request_created` (targeted) | consent `consent.notify_request` | `CONSENT_REQUEST` to the target borrower (the lender never sees who it is) |
| `borrower.deleted` | every module's `dataRights` already ran (§10.13.3); console `console.close_cases` | close support cases |

### 20.6 `primitives.ts` and `vocab.ts` — ids, closed vocabularies, codes

```ts
// src/contracts/primitives.ts
declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };
export type Uuid = Brand<string, 'Uuid'>;                       // UUIDv7, lowercase
export type BorrowerId = Uuid; export type OrgUserId = Uuid; export type OrgId = Uuid; export type LenderId = Uuid;   // lender = control orgs.id = grantees.lender_id
export type ConsentId = Uuid; export type DocumentId = Uuid; export type IdentityCheckId = Uuid; export type CertificateId = Uuid;
export type ApplicationId = Uuid; export type ReviewItemId = Uuid; export type UploadId = Uuid;
export type CertificatePublicId = Brand<string, 'CertificatePublicId'>;   // 'CRT-' + 10 Crockford
export type ApplicantId = Brand<string, 'ApplicantId'>;                   // 'apl_' + 26 chars
export type RequestId = Brand<string, 'RequestId'>;                       // 'req_' + 26 chars
export type IsoDateTime = Brand<string, 'IsoDateTime'>;                   // RFC 3339 UTC with ms (§5.8)
export type IsoDate = Brand<string, 'IsoDate'>;                           // YYYY-MM-DD, La Paz calendar
export type YearMonth = Brand<string, 'YearMonth'>;                       // YYYY-MM
export interface Money { readonly centavos: number }                      // integer, never float (§2.4)
export type PlaneId = 'BO-B' | 'BO-A' | 'PY-B';                           // only BO-B enabled; BO-A test-only (§3.3)
```

```ts
// src/contracts/vocab.ts
export type ModuleKey = 'onboarding' | 'documents' | 'profile' | 'consent' | 'outputs' | 'lender' | 'console' | 'selfservice';
export const MODULE_KEYS: readonly ModuleKey[] = ['onboarding', 'documents', 'profile', 'consent', 'outputs', 'lender', 'console', 'selfservice'];   // registry + seed order

// ── tiers and scopes (§2.3, §7.6) ─────────────────────────────────────────────────────────────────
export type Tier = 'verified' | 'self_reported' | 'third_party';
export type ScopeTier = Tier | 'derived' | 'signed';
export type Evidence = 'document_attached';
export type ScopeType = 'identity' | 'income' | 'obligations' | 'essentials' | 'business' | 'ceiling' | 'certificate';
export type OutboundScope = 'identity:verified' | 'income:verified' | 'income:self_reported' | 'obligations:self_reported'
  | 'obligations:verified' | 'essentials:self_reported' | 'business:self_reported' | 'ceiling:derived' | 'certificate:signed';
export type InboundScope = 'repayments:report' | 'referral:create' | 'bancoa_pull:read';
export type ScopeToken = OutboundScope | InboundScope;
export type IconName = 'id-card' | 'qr' | 'paperclip' | 'people' | 'bank' | 'house' | 'store' | 'calculator' | 'file-check'
  | 'chart' | 'sprout' | 'shield' | 'lock' | 'phone' | 'trash' | 'download' | 'alert' | 'check' | 'clock' | 'speaker';
export interface ScopeDef { labelEs: string; tierLabelEs: string; icon: IconName;
  bancoaDefault: 'required' | 'required_if_available' | 'optional_on' | 'optional_off' | 'separate_screen' }
export const SCOPES: { readonly [S in ScopeToken]: ScopeDef } = {
  'identity:verified':         { labelEs: 'Tus datos de identidad (nombre y número de carnet)', tierLabelEs: 'Verificado', icon: 'id-card', bancoaDefault: 'required' },
  'income:verified':           { labelEs: 'Tus ingresos por QR de los últimos 6 meses', tierLabelEs: 'Verificado', icon: 'qr', bancoaDefault: 'required_if_available' },
  'income:self_reported':      { labelEs: 'Tus ingresos de los extractos que subiste', tierLabelEs: 'Declarado, con documento', icon: 'paperclip', bancoaDefault: 'optional_on' },
  'obligations:self_reported': { labelEs: 'Las deudas que declaraste', tierLabelEs: 'Declarado por ti', icon: 'people', bancoaDefault: 'required' },
  'obligations:verified':      { labelEs: 'Tus créditos en Banco A (datos del banco)', tierLabelEs: 'Verificado', icon: 'bank', bancoaDefault: 'optional_on' },
  'essentials:self_reported':  { labelEs: 'Tus gastos de la casa', tierLabelEs: 'Declarado por ti', icon: 'house', bancoaDefault: 'required' },
  'business:self_reported':    { labelEs: 'Tu tipo de negocio y tu mercado o gremio', tierLabelEs: 'Declarado por ti', icon: 'store', bancoaDefault: 'optional_on' },
  'ceiling:derived':           { labelEs: 'Tu cuota máxima segura (la calcula Perfil Alto)', tierLabelEs: 'Calculado', icon: 'calculator', bancoaDefault: 'required' },
  'certificate:signed':        { labelEs: 'Tu constancia de ingresos firmada', tierLabelEs: 'Firmado', icon: 'file-check', bancoaDefault: 'optional_off' },
  'repayments:report':         { labelEs: 'Autorizo a Banco A a contarnos cómo pago mi crédito, si me lo dan', tierLabelEs: '', icon: 'chart', bancoaDefault: 'optional_off' },
  'referral:create':           { labelEs: 'Si no me aprueban, Banco A puede enviarme al plan «Mejorar mi perfil»', tierLabelEs: '', icon: 'sprout', bancoaDefault: 'optional_off' },
  'bancoa_pull:read':        { labelEs: 'Tus cobros por QR y los datos de tu cuenta en Banco A', tierLabelEs: 'Verificado', icon: 'bank', bancoaDefault: 'separate_screen' },
};
export const TIER_LABELS_ES = { verified: 'Verificado', self_reported: 'Declarado por ti', self_reported_doc: 'Declarado, con documento',
  third_party: 'Referencia externa', derived: 'Calculado por Perfil Alto', signed: 'Firmado digitalmente' } as const;

// ── consent (§7) ──────────────────────────────────────────────────────────────────────────────────
export type PurposeCode = 'loan_evaluation' | 'repayment_reporting' | 'rebuild_referral' | 'bancoa_data_pull';
export type ConsentDirection = 'outbound' | 'inbound';
export type ConsentEventType = 'granted' | 'revoked' | 'expired' | 'completed';
export type ConsentStatus = 'active' | 'revoked' | 'expired' | 'completed';
export type ConsentEndReason = 'borrower_request' | 'abuse_report' | 'account_deletion' | 'device_compromise' | 'expiry'
  | 'final_decision' | 'loan_closed' | 'no_loan' | 'referral_created';
export type ConsentTextKind = 'consent_loan_evaluation' | 'consent_repayment_reporting' | 'consent_rebuild_referral' | 'auth_bancoa_pull';
export type LegalTextKind = ConsentTextKind | 'terms' | 'privacy' | 'data_rights';
export type StepUpAction = 'consent.grant' | 'pull.authorize' | 'phone.change' | 'certificate.download' | 'data.export'
  | 'account.delete' | 'pin.change' | 'passkey.register';
export type PinProofPurpose = 'consent.revoke' | 'step_up' | 'pin.change' | 'deletion.cancel';
export type CoercionSignal = 'CS1' | 'CS2' | 'CS3' | 'CS4' | 'CS5' | 'CS6';

// ── borrower, identity, documents, profile ────────────────────────────────────────────────────────
export type BorrowerStatus = 'onboarding' | 'active' | 'under_review' | 'restricted' | 'locked' | 'deletion_pending' | 'deleted';
export type OnboardingStep = 'pin' | 'ci_front' | 'ci_back' | 'selfie' | 'liveness' | 'kyc_wait' | 'kyc_result' | 'basic_info' | 'done';
export type KycStatus = 'not_started' | 'pending' | 'verified' | 'review' | 'retry' | 'rejected';
export type KycOutcome = 'verified' | 'review' | 'retry';
export type KycFinalDecision = 'verified' | 'rejected' | 'retry';
export type LivenessMode = 'passive' | 'active';
export type KycRiskReason = 'VENDOR_HIGH_RISK' | 'DEVICE_REUSED' | 'IP_VELOCITY' | 'PRIOR_LIVENESS_FAIL' | 'RECOVERY_LIVENESS' | 'RECENT_PHONE_CHANGE';
export type IdentityReviewReason = 'LOW_FACE_SCORE' | 'LOW_DOC_SCORE' | 'DOC_SUSPICIOUS' | 'LIVENESS_FAILED_TWICE' | 'VENDOR_TIMEOUT'
  | 'UNDERAGE' | 'CI_EXPIRED' | 'DUPLICATE_CI' | 'DUPLICATE_FACE' | 'DUPLICATE_PHONE' | 'DUPLICATE_DEVICE' | 'DISAGREEMENT';
export type IdentityRejectReason = 'REJ_DOC_FAKE' | 'REJ_FACE_MISMATCH' | 'REJ_SPOOF' | 'REJ_UNDERAGE' | 'REJ_DUPLICATE';
export type AcquisitionChannel = 'officer' | 'gremio_day' | 'whatsapp_link' | 'poster_qr' | 'direct';
export type BusinessType = 'abarrotes' | 'comida_preparada' | 'ropa_textiles' | 'verduras_frutas' | 'carne_pollo' | 'servicios' | 'artesania' | 'otro';
export type UploadPurpose = 'kyc_ci_front' | 'kyc_ci_back' | 'kyc_selfie' | 'kyc_liveness_frame' | 'document';
export type DocumentKind = 'bank_statement' | 'wallet_statement' | 'obligation_evidence' | 'other';
export type ScanVerdict = 'clean' | 'infected' | 'suspicious' | 'error';
export type ForensicCheckCode = 'F01' | 'F02' | 'F03' | 'F04' | 'F05' | 'F06' | 'F07' | 'F08' | 'F09' | 'F10' | 'F11' | 'F12' | 'F13' | 'F14';
export type ForensicResult = 'pass' | 'warn' | 'fail' | 'n/a';
export type DataItemType = 'income.qr_month' | 'income.other_month' | 'savings.balance' | 'business.costs_month';
export type DataSource = 'bancoa_pull' | 'statement_upload' | 'self_report' | 'benchmark' | 'computed';
export type DataItemFlag = 'conflict_verified' | 'round_trip_suspect' | 'benchmark_low' | 'borrower_flagged' | 'downgraded';
export type ObligationKind = 'pasanaku' | 'supplier_credit' | 'family_loan' | 'informal_lender' | 'bank_loan' | 'other';
export type Frequency = 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'irregular';
export const FREQUENCY_MULTIPLIER: { readonly [F in Exclude<Frequency, 'irregular'>]: readonly [number, number] } =
  { daily: [26, 1], weekly: [52, 12], biweekly: [26, 12], monthly: [1, 1] };          // numerator, denominator (§10.4)
export type HousingMode = 'rent' | 'anticretico' | 'own' | 'family';
export type ShockKind = 'blockade' | 'inflation' | 'other';
export type DataQualityFlag = 'none' | 'false_information_confirmed';

// ── outputs (§13, §14) ────────────────────────────────────────────────────────────────────────────
export type CertificateStatus = 'active' | 'expired' | 'revoked' | 'superseded' | 'shredded';
export type VerifyResult = 'authentic' | 'expired' | 'revoked' | 'superseded' | 'not_verified' | 'locked';
export type CeilingComputedFor = 'borrower_view' | 'lender_request' | 'certificate' | 'rebuild' | 'recompute';
export type RebuildTaskCode = 'keep_qr_collection' | 'monthly_checkin' | 'update_obligations' | 'reduce_informal_debt'
  | 'connect_bancoa' | 'upload_statements' | 'build_savings' | 'check_essentials';
export interface CeilingReasonDef { kind: 'context' | 'terminal' | 'limiting' | 'positive' | 'info'; textEs: string; rebuild: readonly RebuildTaskCode[] }
export const CEILING_REASONS = {
  ESCENARIO_DE_CRISIS:     { kind: 'context',  textEs: 'Calculamos como si viniera una crisis dos veces peor que los bloqueos de 2026.', rebuild: [] },
  MESES_BLOQUEO_EXCLUIDOS: { kind: 'context',  textEs: 'No usamos {meses} para tu ingreso normal. No te perjudican.', rebuild: [] },
  DATOS_INSUFICIENTES:     { kind: 'terminal', textEs: 'Necesitamos al menos 3 meses de ingresos verificados o con documento.', rebuild: ['connect_bancoa', 'upload_statements', 'keep_qr_collection'] },
  SIN_MARGEN:              { kind: 'terminal', textEs: 'Hoy tus gastos y deudas son iguales o mayores que lo que te queda de tus ventas.', rebuild: ['check_essentials', 'update_obligations'] },
  DEUDAS_INFORMALES_ALTAS: { kind: 'limiting', textEs: 'Tus deudas informales (prestamista, familia, proveedor, pasanaku) son altas para tu ingreso.', rebuild: ['reduce_informal_debt', 'update_obligations'] },
  DEUDAS_ALTAS:            { kind: 'limiting', textEs: 'Tus pagos de deudas ocupan mucho de tu ingreso.', rebuild: ['update_obligations'] },
  INGRESOS_SIN_VERIFICAR:  { kind: 'limiting', textEs: 'Parte de tus ingresos no está confirmada en la fuente, por eso cuenta un poco menos.', rebuild: ['connect_bancoa'] },
  INGRESOS_VARIABLES:      { kind: 'limiting', textEs: 'Tus ingresos cambian bastante de mes a mes.', rebuild: ['keep_qr_collection', 'build_savings'] },
  CRISIS_PROPIA_FUERTE:    { kind: 'limiting', textEs: 'En los bloqueos tus ventas bajaron más que el promedio. Por eso calculamos una crisis más fuerte, para cuidarte.', rebuild: ['build_savings'] },
  COSTOS_NEGOCIO_TIPICOS:  { kind: 'limiting', textEs: 'Usamos el costo típico de tu tipo de negocio, porque es mayor que el que declaraste.', rebuild: ['check_essentials'] },
  GASTOS_BAJO_REFERENCIA:  { kind: 'limiting', textEs: 'Algunos gastos de tu casa parecen bajos; usamos la referencia.', rebuild: ['check_essentials'] },
  GASTOS_ALTOS:            { kind: 'limiting', textEs: 'Los gastos de tu casa ocupan casi todo lo que te queda de tus ventas.', rebuild: ['check_essentials'] },
  AHORROS_AYUDAN:          { kind: 'positive', textEs: 'Tus ahorros para emergencias ayudan.', rebuild: [] },
  NIVEL_REBAJADO:          { kind: 'info',     textEs: 'Por datos que no coincidían, tus documentos cuentan como «Declarado por ti» hasta el {fecha}.', rebuild: ['monthly_checkin', 'connect_bancoa'] },
  DATOS_EN_REVISION:       { kind: 'info',     textEs: 'Algunos datos están en revisión. El cálculo puede cambiar.', rebuild: ['monthly_checkin'] },
  POCOS_MESES:             { kind: 'info',     textEs: 'Tenemos pocos meses de ingresos. Con 6 meses el cálculo es más justo.', rebuild: ['keep_qr_collection', 'upload_statements'] },
  COSTOS_NO_DECLARADOS:    { kind: 'info',     textEs: 'No nos dijiste los costos de tu negocio; usamos un costo típico.', rebuild: ['check_essentials'] },
} as const satisfies Record<string, CeilingReasonDef>;
export type CeilingReasonCode = keyof typeof CEILING_REASONS;

// ── lender (§9.5, §8.14) ──────────────────────────────────────────────────────────────────────────
export type Decision = 'approved' | 'rejected' | 'needs_info';
export interface DecisionReasonDef { decision: Decision; labelEs: string; rebuild: readonly RebuildTaskCode[] }
export const DECISION_REASONS = {
  APR_STANDARD:          { decision: 'approved',   labelEs: 'Aprobado según lo pedido', rebuild: [] },
  APR_REDUCED_AMOUNT:    { decision: 'approved',   labelEs: 'Aprobado por un monto menor', rebuild: [] },
  APR_WITH_GUARANTOR:    { decision: 'approved',   labelEs: 'Aprobado con garante', rebuild: [] },
  REJ_CAPACITY:          { decision: 'rejected',   labelEs: 'Capacidad de pago insuficiente', rebuild: ['keep_qr_collection', 'update_obligations', 'build_savings'] },
  REJ_OVER_INDEBTED:     { decision: 'rejected',   labelEs: 'Muchas deudas actuales', rebuild: ['reduce_informal_debt', 'update_obligations'] },
  REJ_INCOME_UNVERIFIED: { decision: 'rejected',   labelEs: 'Ingresos sin verificar', rebuild: ['connect_bancoa', 'upload_statements'] },
  REJ_IDENTITY:          { decision: 'rejected',   labelEs: 'Problema de identidad', rebuild: [] },
  REJ_EXTERNAL_HISTORY:  { decision: 'rejected',   labelEs: 'Historial en otras fuentes de la entidad', rebuild: ['keep_qr_collection', 'monthly_checkin'] },
  REJ_POLICY:            { decision: 'rejected',   labelEs: 'Fuera de la política de la entidad', rebuild: ['monthly_checkin'] },
  REJ_OTHER:             { decision: 'rejected',   labelEs: 'Otro motivo', rebuild: ['monthly_checkin'] },
  NI_MORE_INCOME_MONTHS: { decision: 'needs_info', labelEs: 'Necesitamos más meses de ingresos', rebuild: [] },
  NI_DOCUMENTS:          { decision: 'needs_info', labelEs: 'Necesitamos documentos', rebuild: [] },
  NI_GUARANTOR:          { decision: 'needs_info', labelEs: 'Necesitamos un garante', rebuild: [] },
  NI_VISIT:              { decision: 'needs_info', labelEs: 'Necesitamos visitar el negocio', rebuild: [] },
  NI_OTHER:              { decision: 'needs_info', labelEs: 'Otro', rebuild: [] },
} as const satisfies Record<string, DecisionReasonDef>;
export type DecisionReasonCode = keyof typeof DECISION_REASONS;
export type RepaymentStatus = 'on_time' | 'late' | 'missed' | 'reprogrammed_ds5630' | 'paid_off';
export type ApplicationOrigin = 'borrower_initiated' | 'assisted' | 'remote';
export type ApplicationStatus = 'open' | 'approved' | 'rejected' | 'needs_info' | 'withdrawn';

// ── org roles, permissions, separation of duties (§6.6, §15.1) ────────────────────────────────────
export type OrgKind = 'platform' | 'lender' | 'gremio';
export type LenderRole = 'loan_officer' | 'risk_manager' | 'lender_admin';
export type PlatformRole = 'verification_reviewer' | 'support_agent' | 'field_agent' | 'engineer' | 'security_officer' | 'compliance_officer' | 'platform_admin';
export type OrgRole = LenderRole | 'gremio_promoter' | PlatformRole;
export const ROLES_BY_KIND: { readonly [K in OrgKind]: readonly OrgRole[] } = {
  platform: ['verification_reviewer', 'support_agent', 'field_agent', 'engineer', 'security_officer', 'compliance_officer', 'platform_admin'],
  lender: ['loan_officer', 'risk_manager', 'lender_admin'],
  gremio: ['gremio_promoter'],
};
export type Permission =
  | 'review.take' | 'review.decide' | 'support.case.open' | 'support.unmask' | 'complaints.manage' | 'recovery.attest'
  | 'emergency.request' | 'emergency.approve' | 'emergency.post_review'
  | 'audit.read' | 'alerts.read' | 'alerts.manage' | 'incidents.manage' | 'findings.manage'
  | 'access_review.run' | 'access_review.cosign' | 'users.manage' | 'users.offboard' | 'lenders.manage' | 'signup_days.manage'
  | 'ops_mode.request' | 'settings.request' | 'settings.approve' | 'legal_requests.manage' | 'vendors.manage'
  | 'gates.evidence.add' | 'gates.approve' | 'consent_archive.export' | 'consent_archive.approve' | 'metrics.view' | 'system.view'
  | 'portal.applicants.view' | 'portal.requests.create' | 'portal.decisions.record' | 'portal.referrals.create'
  | 'portal.dashboard.view' | 'portal.repayments.upload' | 'portal.export' | 'portal.users.manage' | 'portal.settings.request'
  | 'portal.access_review' | 'promoter.tickets';
export const ROLE_PERMISSIONS: { readonly [R in OrgRole]: readonly Permission[] } = {
  loan_officer: ['portal.applicants.view', 'portal.requests.create', 'portal.decisions.record', 'portal.referrals.create', 'recovery.attest'],
  risk_manager: ['portal.applicants.view', 'portal.dashboard.view', 'portal.repayments.upload', 'portal.export'],
  lender_admin: ['portal.users.manage', 'portal.settings.request', 'portal.access_review', 'settings.request'],
  gremio_promoter: ['promoter.tickets'],
  verification_reviewer: ['review.take', 'review.decide'],
  support_agent: ['support.case.open', 'support.unmask', 'complaints.manage'],
  field_agent: ['recovery.attest', 'signup_days.manage'],
  engineer: ['emergency.request', 'system.view'],
  security_officer: ['emergency.request', 'emergency.approve', 'emergency.post_review', 'audit.read', 'alerts.read', 'alerts.manage',
    'incidents.manage', 'findings.manage', 'access_review.run', 'users.offboard', 'settings.request', 'settings.approve',
    'gates.evidence.add', 'gates.approve', 'consent_archive.approve', 'metrics.view', 'system.view'],
  compliance_officer: ['complaints.manage', 'alerts.read', 'access_review.cosign', 'settings.request', 'settings.approve',
    'legal_requests.manage', 'vendors.manage', 'gates.evidence.add', 'gates.approve', 'consent_archive.export', 'metrics.view'],
  platform_admin: ['users.manage', 'users.offboard', 'lenders.manage', 'signup_days.manage', 'ops_mode.request', 'settings.request',
    'settings.approve', 'metrics.view', 'system.view'],
};
/** Enforced by sod_check() (control DB) and by a unit test over this table (§15.1). */
export const SOD_CONFLICTS: readonly (readonly [OrgRole, OrgRole])[] = [
  ['engineer', 'verification_reviewer'], ['engineer', 'support_agent'], ['engineer', 'field_agent'], ['engineer', 'compliance_officer'],
  ['engineer', 'platform_admin'], ['engineer', 'security_officer'],
  ['security_officer', 'verification_reviewer'], ['security_officer', 'support_agent'], ['security_officer', 'field_agent'], ['security_officer', 'platform_admin'],
  ['platform_admin', 'verification_reviewer'], ['platform_admin', 'support_agent'],
  ['lender_admin', 'loan_officer'], ['lender_admin', 'risk_manager'],
];
export type SettingsChangeKind = 'lender.exports_enabled' | 'lender.officer_scope' | 'api_client.cert_register' | 'api_client.cidrs'
  | 'api_client.webhook' | 'api_client.key_register' | 'org_user.role_grant' | 'ceiling.params_activate' | 'ops.mode'
  | 'shock_period.add' | 'alert.threshold' | 'benchmark.activate' | 'consent.archive_export';

// ── reviews, fraud, alerts, gates (§15, §16, §21.5) ───────────────────────────────────────────────
export type ReviewQueue = 'identity' | 'document' | 'fraud' | 'duplicate' | 'correction' | 'recovery';
export type FraudFlagCode = 'round_trip_qr' | 'self_report_conflict' | 'device_velocity' | 'consent_device_velocity' | 'signup_velocity'
  | 'duplicate_identity' | 'duplicate_document' | 'coercion_report' | 'doc_forgery_suspect' | 'rushed_consent' | 'officer_pattern';
export type FraudEffect = 'none' | 'consent_block' | 'tier_downgrade' | 'income_exclusion';
export type AlertCode = 'A01' | 'A02' | 'A03' | 'A04' | 'A05' | 'A05-b' | 'A06' | 'A07' | 'A08' | 'A09' | 'A10' | 'A11' | 'A12' | 'A13'
  | 'A14' | 'A15' | 'A16' | 'A17' | 'A18' | 'A19' | 'A20' | 'A21' | 'A22' | 'A23' | 'A24' | 'A25' | 'A26' | 'A27' | 'A28' | 'A29' | 'A30';
export type AlertSeverity = 'info' | 'low' | 'medium' | 'high' | 'critical';
export type GateId = 'G01' | 'G02' | 'G03' | 'G04' | 'G05' | 'G06' | 'G07' | 'G08' | 'G09' | 'G10' | 'G11'
  | 'NN01' | 'NN02' | 'NN03' | 'NN04' | 'NN05' | 'NN06' | 'NN07' | 'NN08' | 'NN09' | 'NN10' | 'NN11' | 'NN12';
/** The only app_system transactions a request handler may open: platform.system(label, fn) (§20.0, §24.2). */
export const SYSTEM_TX_ALLOWLIST: { readonly [K in ModuleKey]: readonly string[] } = {
  onboarding: ['onboarding.identity_check_create', 'onboarding.vendor_result_record', 'onboarding.identity_auto_verify',
    'onboarding.duplicate_case_open', 'onboarding.promoter_ticket_issue', 'onboarding.promoter_ticket_status', 'onboarding.pause_all'],
  documents: [],
  profile: ['profile.correction_open'],
  consent: [],
  outputs: ['outputs.certificate_store', 'outputs.ceiling_ensure_current'],
  lender: [],
  console: ['console.emergency_mirror', 'console.signup_days', 'console.reference_sync'],
  selfservice: ['selfservice.whatsapp_inbound', 'selfservice.deletion_revoke_all', 'selfservice.rebuild_self_enroll'],
};

// ── notifications (§17) ───────────────────────────────────────────────────────────────────────────
export type SafeParamKind = 'short_link' | 'lender_name' | 'date' | 'time' | 'tracking_no' | 'otp';
export type NotificationTemplateId = 'OTP_CODE' | 'NEW_DEVICE_ALERT' | 'ACCOUNT_LOCKED' | 'PHONE_CHANGED_OLD' | 'RECOVERY_DONE'
  | 'KYC_RESULT' | 'DOC_READY' | 'PULL_DONE' | 'CONSENT_REQUEST' | 'CONSENT_GRANTED' | 'CONSENT_REVOKED' | 'CONSENT_EXPIRED'
  | 'CONSENT_COMPLETED' | 'DATA_ACCESSED' | 'CERTIFICATE_VERIFIED' | 'REFERRAL_OFFER' | 'REBUILD_CHECKIN' | 'COMPLAINT_RECEIVED'
  | 'COMPLAINT_UPDATE' | 'COMPLAINT_CONFIRM' | 'DELETION_SCHEDULED' | 'DELETION_DONE' | 'LEGAL_REQUEST_NOTICE' | 'INCIDENT_NOTICE';
export type OrgNotificationTemplateId = 'ORG_INVITE' | 'APPROVAL_REQUESTED' | 'ALERT_EMAIL';

// ── audit (§18) and complaints (§15.8) ────────────────────────────────────────────────────────────
export type AuditCategory = 'auth' | 'consent' | 'data_access' | 'data_inflow' | 'admin' | 'config' | 'security' | 'document'
  | 'kyc' | 'lender' | 'support' | 'complaint' | 'notification' | 'system';
export type ActorType = 'borrower' | 'lender_user' | 'api_client' | 'staff' | 'promoter' | 'public' | 'system';
export type ComplaintChannel = 'web_public' | 'web_app' | 'whatsapp' | 'in_person' | 'phone';
export type ComplaintCategory = 'consent_abuse' | 'data_error' | 'access_problem' | 'fraud_scam' | 'lender_conduct' | 'privacy' | 'service' | 'other';
export type ComplaintStatus = 'pending_confirmation' | 'received' | 'in_progress' | 'responded' | 'closed' | 'escalated';

// ── static-check patterns (§1.4, §4.1) ────────────────────────────────────────────────────────────
/** Both are tested against single WORDS: the static checks remove accents (NFD), split camelCase, then split on [^A-Za-z]+.
 *  So `template_id` (lat), `years_operating` (rating), `downgraded` (grade) and `traceability` (race) are not hits. */
export const FORBIDDEN_ATTRIBUTE_WORD = /^(etni|ethnic|idioma|language|lengua|relig|politic|protest|raza|gender|sexo|ubicaci|geoloc)|^(race|races|gps|lat|lng|latitude|longitude)$/i;
export const FORBIDDEN_OUTWARD_WORD = /^(scores?|scoring|ratings?|grades?|probabilit(y|ies)|ranks?|ranking|percentiles?)$/i;
```

### 20.7 `routes.ts` — every path, with its app and owner (§9.1, §10.1, §15.2, §8.3)

```ts
// src/contracts/routes.ts
import type { AppKind } from './http.ts';
import type { ModuleKey } from './vocab.ts';

export type RouteOwner = ModuleKey | 'foundation';
export interface RouteDef<P extends string = string> { readonly app: AppKind; readonly path: P; readonly owner: RouteOwner }
const r = <P extends string>(app: AppKind, path: P, owner: RouteOwner): RouteDef<P> => ({ app, path, owner });

export const ROUTES = {
  web: {
    // public
    home: r('web', '/', 'selfservice'), howItWorks: r('web', '/como-funciona', 'selfservice'), security: r('web', '/seguridad', 'selfservice'),
    forLenders: r('web', '/entidades', 'selfservice'), help: r('web', '/ayuda', 'selfservice'),
    verify: r('web', '/verificar', 'outputs'), verifyCertificate: r('web', '/verificar/:certificateId', 'outputs'),
    complaintsPublic: r('web', '/reclamos', 'selfservice'), complaintsTrack: r('web', '/reclamos/seguimiento', 'selfservice'),
    legalIndex: r('web', '/legal', 'selfservice'), legalKind: r('web', '/legal/:kind', 'selfservice'), legalVersion: r('web', '/legal/:kind/:version', 'selfservice'),
    offline: r('web', '/offline', 'foundation'), shortLink: r('web', '/r/:code', 'foundation'),
    ledgerKeys: r('web', '/.well-known/perfilalto-ledger-keys.json', 'foundation'),
    checkpoints: r('web', '/.well-known/perfilalto-checkpoints/:plane/:ledger/:date', 'foundation'),
    manifest: r('web', '/manifest.webmanifest', 'foundation'), sw: r('web', '/sw.js', 'foundation'), static: r('web', '/static/*', 'foundation'),
    hookWhatsapp: r('web', '/hooks/whatsapp', 'selfservice'), hookReceipts: r('web', '/hooks/mensajes', 'foundation'),
    // pre-session
    signup: r('web', '/crear', 'onboarding'), signupCode: r('web', '/crear/codigo', 'onboarding'), signupPin: r('web', '/crear/pin', 'onboarding'),
    login: r('web', '/entrar', 'onboarding'), loginCode: r('web', '/entrar/codigo', 'onboarding'), loginPin: r('web', '/entrar/pin', 'onboarding'),
    loginPasskey: r('web', '/entrar/huella', 'onboarding'), loginPause: r('web', '/entrar/pausar', 'onboarding'),
    recover: r('web', '/recuperar', 'onboarding'), recoverCode: r('web', '/recuperar/codigo', 'onboarding'),
    recoverVerification: r('web', '/recuperar/verificacion', 'onboarding'), recoverPin: r('web', '/recuperar/pin', 'onboarding'),
    logout: r('web', '/salir', 'foundation'), staffMarker: r('web', '/_marcar-equipo', 'foundation'),
    // logged in (/s/…)
    sHome: r('web', '/s/inicio', 'selfservice'),
    kycCiFront: r('web', '/s/registro/ci-frente', 'onboarding'), kycCiBack: r('web', '/s/registro/ci-reverso', 'onboarding'),
    kycSelfie: r('web', '/s/registro/selfie', 'onboarding'), kycLiveness: r('web', '/s/registro/prueba-de-vida', 'onboarding'),
    kycWaiting: r('web', '/s/registro/verificando', 'onboarding'), kycStatus: r('web', '/s/registro/estado', 'onboarding'),
    kycResult: r('web', '/s/registro/resultado', 'onboarding'), basicInfo: r('web', '/s/registro/datos', 'onboarding'),
    profile: r('web', '/s/perfil', 'profile'), income: r('web', '/s/perfil/ingresos', 'profile'),
    incomeBancoA: r('web', '/s/perfil/ingresos/bancoa', 'profile'),
    incomeUpload: r('web', '/s/perfil/ingresos/subir', 'documents'), incomeDocument: r('web', '/s/perfil/ingresos/documentos/:id', 'documents'),
    incomeSummary: r('web', '/s/perfil/ingresos/resumen', 'profile'),
    debts: r('web', '/s/perfil/deudas', 'profile'), debtNew: r('web', '/s/perfil/deudas/nueva', 'profile'), debt: r('web', '/s/perfil/deudas/:id', 'profile'),
    essentials: r('web', '/s/perfil/gastos', 'profile'), business: r('web', '/s/perfil/negocio', 'profile'), savings: r('web', '/s/perfil/ahorros', 'profile'),
    correct: r('web', '/s/perfil/corregir/:target/:id', 'profile'),
    ceiling: r('web', '/s/techo', 'outputs'),
    certificates: r('web', '/s/constancia', 'outputs'), certificate: r('web', '/s/constancia/:id', 'outputs'),
    certificateShare: r('web', '/s/constancia/:id/compartir', 'outputs'), certificateDownload: r('web', '/s/constancia/:id/descargar', 'outputs'),
    certificateRevoke: r('web', '/s/constancia/:id/anular', 'outputs'),
    share: r('web', '/s/compartir', 'consent'), shareReview: r('web', '/s/compartir/revisar/:draftId', 'consent'),
    shareCode: r('web', '/s/compartir/codigo', 'consent'), pullAuthorize: r('web', '/s/compartir/bancoa', 'consent'),
    request: r('web', '/s/solicitud/:requestId', 'consent'), shareDone: r('web', '/s/compartir/listo/:receiptCode', 'consent'),
    shareAbuse: r('web', '/s/compartir/abuso', 'consent'),
    stepUp: r('web', '/s/confirmar/:challengeId', 'foundation'),
    myData: r('web', '/s/mis-datos', 'selfservice'),
    consents: r('web', '/s/mis-datos/consentimientos', 'consent'), consent: r('web', '/s/mis-datos/consentimientos/:id', 'consent'),
    consentRevoke: r('web', '/s/mis-datos/consentimientos/:id/cancelar', 'consent'), receipt: r('web', '/s/mis-datos/recibos/:code', 'consent'),
    accessLog: r('web', '/s/mis-datos/accesos', 'selfservice'), accessLogNew: r('web', '/s/mis-datos/accesos/nuevos', 'selfservice'),
    download: r('web', '/s/mis-datos/descargar', 'selfservice'), downloadFile: r('web', '/s/mis-datos/descargar/:token', 'selfservice'),
    deleteAccount: r('web', '/s/mis-datos/borrar', 'selfservice'), devices: r('web', '/s/mis-datos/telefonos', 'selfservice'),
    phone: r('web', '/s/mis-datos/numero', 'selfservice'), pin: r('web', '/s/mis-datos/pin', 'selfservice'),
    notices: r('web', '/s/avisos', 'selfservice'),
    rebuild: r('web', '/s/mejorar', 'selfservice'), rebuildJoin: r('web', '/s/mejorar/unirme', 'selfservice'),
    rebuildCheckin: r('web', '/s/mejorar/revision/:month', 'selfservice'),
    complaints: r('web', '/s/reclamos', 'selfservice'), complaintNew: r('web', '/s/reclamos/nuevo', 'selfservice'),
    complaint: r('web', '/s/reclamos/:trackingNo', 'selfservice'), complaintConfirm: r('web', '/s/reclamos/confirmar/:ticketId', 'selfservice'),
    support: r('web', '/s/ayuda/soporte', 'selfservice'),
    uploads: r('web', '/s/subidas', 'foundation'), upload: r('web', '/s/subidas/:id', 'foundation'),
    uploadComplete: r('web', '/s/subidas/:id/completar', 'foundation'), uploadDirect: r('web', '/s/subidas/directa', 'foundation'),
  },
  partner: {
    login: r('partner', '/entrar', 'foundation'), invite: r('partner', '/invitacion/:token', 'foundation'), logout: r('partner', '/salir', 'foundation'),
    home: r('partner', '/p/inicio', 'lender'), search: r('partner', '/p/buscar', 'lender'),
    requestNew: r('partner', '/p/solicitudes/nueva', 'lender'), requestWait: r('partner', '/p/solicitudes/:id/espera', 'lender'),
    requestStatus: r('partner', '/p/solicitudes/:id/estado', 'lender'), requestCancel: r('partner', '/p/solicitudes/:id/cancelar', 'lender'),
    applicant: r('partner', '/p/clientes/:applicationId', 'lender'), applicantCeiling: r('partner', '/p/clientes/:applicationId/techo', 'lender'),
    applicantCertificate: r('partner', '/p/clientes/:applicationId/constancia.pdf', 'lender'),
    applicantDecision: r('partner', '/p/clientes/:applicationId/decision', 'lender'), applicantReferral: r('partner', '/p/clientes/:applicationId/referir', 'lender'),
    assistedSignup: r('partner', '/p/registro-asistido', 'lender'), recovery: r('partner', '/p/recuperacion', 'onboarding'),
    repayments: r('partner', '/p/reportes/pagos', 'lender'), repaymentSubmission: r('partner', '/p/reportes/pagos/:submissionId', 'lender'),
    dashboard: r('partner', '/p/panel', 'lender'), dashboardExport: r('partner', '/p/panel/exportar', 'lender'),
    adminUsers: r('partner', '/p/admin/usuarios', 'lender'), adminSettings: r('partner', '/p/admin/configuracion', 'lender'),
    adminAccessReview: r('partner', '/p/admin/revision-accesos', 'lender'),
    promoterHome: r('partner', '/g/inicio', 'onboarding'), promoterTickets: r('partner', '/g/fichas', 'onboarding'),
    promoterTicketNew: r('partner', '/g/fichas/nueva', 'onboarding'), promoterDays: r('partner', '/g/jornadas', 'onboarding'),
  },
  console: {
    login: r('console', '/entrar', 'foundation'), invite: r('console', '/invitacion/:token', 'foundation'), logout: r('console', '/salir', 'foundation'),
    home: r('console', '/c/inicio', 'console'),
    reviews: r('console', '/c/revisiones', 'console'), reviewTake: r('console', '/c/revisiones/tomar', 'console'),
    reviewItem: r('console', '/c/revisiones/:itemId', 'console'), reviewDecision: r('console', '/c/revisiones/:itemId/decision', 'console'),
    reviewRelease: r('console', '/c/revisiones/:itemId/liberar', 'console'),
    reviewDocument: r('console', '/c/revisiones/:itemId/archivo/:documentId', 'documents'),
    reviewImage: r('console', '/c/revisiones/:itemId/imagen/:imageId', 'onboarding'),
    support: r('console', '/c/soporte', 'console'), supportCase: r('console', '/c/soporte/casos/:caseId', 'console'),
    supportUnmask: r('console', '/c/soporte/casos/:caseId/mostrar', 'console'), supportClose: r('console', '/c/soporte/casos/:caseId/cerrar', 'console'),
    complaints: r('console', '/c/reclamos', 'console'), complaint: r('console', '/c/reclamos/:id', 'console'),
    recovery: r('console', '/c/recuperacion', 'onboarding'),
    emergency: r('console', '/c/emergencia', 'console'), emergencyNew: r('console', '/c/emergencia/nueva', 'console'),
    emergencyGrant: r('console', '/c/emergencia/:grantId', 'console'), emergencyAction: r('console', '/c/emergencia/:grantId/:action', 'console'),
    emergencyView: r('console', '/c/emergencia/:grantId/ver/:borrowerId', 'console'),
    alerts: r('console', '/c/seguridad/alertas', 'console'), alert: r('console', '/c/seguridad/alertas/:id', 'console'),
    audit: r('console', '/c/seguridad/auditoria', 'console'), auditVerify: r('console', '/c/seguridad/auditoria/verificar', 'console'),
    incidents: r('console', '/c/seguridad/incidentes', 'console'), incident: r('console', '/c/seguridad/incidentes/:id', 'console'),
    findings: r('console', '/c/seguridad/hallazgos', 'console'),
    accessReviews: r('console', '/c/accesos/revision', 'console'), accessReview: r('console', '/c/accesos/revision/:quarter', 'console'),
    users: r('console', '/c/usuarios', 'console'), userInvite: r('console', '/c/usuarios/invitar', 'console'), user: r('console', '/c/usuarios/:id', 'console'),
    lenders: r('console', '/c/entidades', 'console'), lender: r('console', '/c/entidades/:orgId', 'console'),
    gremios: r('console', '/c/gremios', 'console'), signupDays: r('console', '/c/gremios/:id/jornadas', 'console'),
    changes: r('console', '/c/cambios', 'console'), change: r('console', '/c/cambios/:id', 'console'),
    consentArchive: r('console', '/c/cumplimiento/archivo', 'consent'),
    legalRequests: r('console', '/c/cumplimiento/solicitudes-legales', 'console'), legalRequest: r('console', '/c/cumplimiento/solicitudes-legales/:id', 'console'),
    gates: r('console', '/c/cumplimiento/compuertas', 'console'), gate: r('console', '/c/cumplimiento/compuertas/:gateId', 'console'),
    vendors: r('console', '/c/cumplimiento/proveedores', 'console'), metrics: r('console', '/c/cumplimiento/metricas', 'console'),
    system: r('console', '/c/sistema', 'console'), opsMode: r('console', '/c/operacion/modo', 'console'),
  },
  api: {
    token: r('api', '/oauth/token', 'foundation'),
    applicant: r('api', '/v0/applicants/:ref', 'lender'), applicantCertificate: r('api', '/v0/applicants/:id/certificate', 'lender'),
    applicantCeiling: r('api', '/v0/applicants/:id/ceiling', 'lender'), applicantDecision: r('api', '/v0/applicants/:id/decision', 'lender'),
    loanRepayments: r('api', '/v0/loans/:loanId/repayments', 'lender'), referrals: r('api', '/v0/referrals', 'lender'),
    jwks: r('api', '/.well-known/jwks.json', 'foundation'), asMetadata: r('api', '/.well-known/oauth-authorization-server', 'foundation'),
  },
  devtools: {
    home: r('devtools', '/', 'foundation'), outbox: r('devtools', '/outbox', 'foundation'), clock: r('devtools', '/reloj', 'foundation'),
    personas: r('devtools', '/personas', 'foundation'), kyc: r('devtools', '/kyc', 'foundation'), webhooks: r('devtools', '/webhooks', 'foundation'),
    jobs: r('devtools', '/trabajos', 'foundation'), module: r('devtools', '/m/:key/*', 'foundation'),   // module devtools mount point
  },
} as const;

/** Builds a path from a route constant; throws on a missing parameter. Query values are URL-encoded. */
export function href(route: RouteDef, params: Readonly<Record<string, string>> = {}, query?: Readonly<Record<string, string>>): string {
  const path = route.path.replace(/:([A-Za-z]+)/g, (_m, k: string) => {
    const v = params[k]; if (v === undefined) throw new Error(`href: missing :${k} for ${route.path}`); return encodeURIComponent(v);
  });
  return query ? `${path}?${new URLSearchParams(query).toString()}` : path;
}
```
Boot checks: every route constant is served by its owner (a warning in Phase B, an error from Phase C); no module serves a constant it does not own; no two constants share `(app, method, path)`.

### 20.8 `errors.ts`

```ts
// src/contracts/errors.ts
/** Lender API problem codes (RFC 9457 `code`, §8.10) plus the OAuth token errors (§8.2). */
export type ProblemCode = 'invalid_request' | 'invalid_client' | 'invalid_grant' | 'invalid_scope' | 'invalid_token' | 'token_expired'
  | 'cert_mismatch' | 'consent_required' | 'consent_revoked' | 'consent_expired' | 'consent_completed' | 'scope_not_granted'
  | 'purpose_mismatch' | 'application_mismatch' | 'ip_not_allowed' | 'signature_invalid' | 'signature_expired' | 'replay_detected'
  | 'rate_limited' | 'idempotency_key_required' | 'idempotency_key_reuse' | 'reporting_not_authorized' | 'loan_not_found'
  | 'period_already_reported' | 'no_active_certificate' | 'not_found' | 'internal_error';
export const PROBLEM_STATUS: { readonly [C in ProblemCode]: number } = {
  invalid_request: 400, invalid_client: 401, invalid_grant: 400, invalid_scope: 400, invalid_token: 401, token_expired: 401,
  cert_mismatch: 401, consent_required: 403, consent_revoked: 403, consent_expired: 403, consent_completed: 403,
  scope_not_granted: 403, purpose_mismatch: 403, application_mismatch: 403, ip_not_allowed: 403, signature_invalid: 401,
  signature_expired: 401, replay_detected: 401, rate_limited: 429, idempotency_key_required: 400, idempotency_key_reuse: 422,
  reporting_not_authorized: 403, loan_not_found: 404, period_already_reported: 409, no_active_certificate: 404, not_found: 404,
  internal_error: 500,
};
/** Domain error codes for pages; each maps to a Spanish message key (src/platform/i18n/es.ts or the module's copy.es.ts). */
export type ErrorCode =
  | 'validation.failed' | 'csrf.invalid' | 'auth.required' | 'auth.pin_invalid' | 'auth.pin_weak' | 'auth.locked'
  | 'auth.requires_recovery' | 'auth.otp_invalid' | 'auth.otp_expired' | 'auth.otp_rate_limited' | 'auth.passkey_invalid'
  | 'auth.fresh_assertion_required' | 'stepup.required' | 'stepup.invalid'
  | 'consent.device_not_allowed' | 'consent.device_cooling_off' | 'consent.staff_device' | 'consent.device_velocity'
  | 'consent.account_on_hold' | 'consent.step_up_invalid' | 'consent.draft_changed' | 'consent.request_expired'
  | 'consent.request_code_invalid'
  | 'upload.too_large' | 'upload.bad_type' | 'upload.offset_mismatch' | 'upload.expired' | 'upload.limit_reached'
  | 'document.duplicate_own' | 'certificate.not_eligible' | 'certificate.rate_limited'
  | 'permission.denied' | 'not_found' | 'conflict' | 'rate_limited' | 'payload_too_large' | 'internal';
export type UserMessageKey = `err.${string}`;

export class AppError extends Error {
  constructor(readonly code: ErrorCode | ProblemCode, readonly httpStatus: number, readonly userMessageKey: UserMessageKey,
              readonly detail?: Readonly<Record<string, string | number | boolean>>) {
    super(code); this.name = 'AppError';
  }
}
export class ProblemError extends AppError {                      // thrown by API handlers and the gateway
  constructor(readonly problem: ProblemCode, readonly problemDetail?: string) { super(problem, PROBLEM_STATUS[problem], 'err.api'); this.name = 'ProblemError'; }
}
export class NestedTransactionError extends AppError { constructor(plane: string) { super('internal', 500, 'err.internal', { plane }); this.name = 'NestedTransactionError'; } }
export class PlaneDisabledError extends AppError { constructor(plane: string) { super('internal', 500, 'err.internal', { plane }); this.name = 'PlaneDisabledError'; } }
/** A role that cannot read the DEK (E5) sees "not found", never a crypto error. */
export class KeyUnavailableError extends AppError { constructor() { super('not_found', 404, 'err.not_found'); this.name = 'KeyUnavailableError'; } }
export class NonCanonicalNumberError extends AppError { constructor(path: string) { super('internal', 500, 'err.internal', { path }); this.name = 'NonCanonicalNumberError'; } }
/** Object hash mismatch on read (§3.4, §11.5): raises A13 through the error handler. */
export class IntegrityError extends AppError { constructor(bucket: string) { super('internal', 500, 'err.internal', { bucket }); this.name = 'IntegrityError'; } }
export class ObjectExistsError extends AppError { constructor() { super('conflict', 409, 'err.conflict'); this.name = 'ObjectExistsError'; } }
export class ObjectLockedError extends AppError { constructor() { super('conflict', 409, 'err.conflict'); this.name = 'ObjectLockedError'; } }
```

### 20.9 `personas.ts` — synthetic actors shared by every seed and test (§22.2)

```ts
// src/contracts/personas.ts   (synthetic only; the real messaging adapters refuse these numbers, AS3)
export type BorrowerPersonaKey = 'juana' | 'rosa' | 'mario' | 'pedro' | 'luis' | 'carmen' | 'elena' | 'tomas';
export type OrgPersonaKey = 'ana' | 'raul' | 'lucia' | 'marta' | 'revUno' | 'revDos' | 'sofia' | 'ivan' | 'sara' | 'teo' | 'clara' | 'pablo' | 'felix';
export const DEV_PIN = '274915';                                  // dev/test only; pilot refuses seeded data

export const PERSONAS = {
  orgs: {
    platform: { id: '0192e000-0000-7000-8000-000000000001', kind: 'platform', code: 'PERFILALTO', displayName: 'Perfil Alto' },
    bancoa: { id: '0192e001-0000-7000-8000-000000000001', kind: 'lender', code: 'BANCOA', displayName: 'Banco A',
      branches: { '16JUL': { id: '0192e0b1-0000-7000-8000-000000000001', name: 'Agencia 16 de Julio' },
                  CEJA: { id: '0192e0b1-0000-7000-8000-000000000002', name: 'Agencia Ceja' } } },
    gremio: { id: '0192e002-0000-7000-8000-000000000001', kind: 'gremio', code: 'GREMIO-DEMO-16J', displayName: 'Gremio Demo Feria 16 de Julio', market: 'Feria 16 de Julio' },
  },
  borrowers: {
    juana:  { id: '0192f0aa-0000-7000-8000-000000000001', phone: '+59170000001', ci: '9990012', exp: 'LP', fullName: 'Juana Mamani Quispe',
              business: 'comida_preparada', kycScenario: 'pass', state: 'bancoa_client_consent_active',
              applicationRef: 'PA-2026-000123', certificate: 'CRT-7K2M9QXD3F', shareCode: 'K7M2-9QXD' },
    rosa:   { id: '0192f0aa-0000-7000-8000-000000000002', phone: '+59170000002', ci: '9990027', exp: 'LP', fullName: 'Rosa Condori Lima',
              business: 'ropa_textiles', kycScenario: 'pass', state: 'statements_document_attached' },
    mario:  { id: '0192f0aa-0000-7000-8000-000000000003', phone: '+59170000003', ci: '9990035', exp: 'LP', fullName: 'Mario Huanca Apaza',
              business: 'verduras_frutas', kycScenario: 'pass', state: 'rejected_rebuild_plan' },
    pedro:  { id: '0192f0aa-0000-7000-8000-000000000004', phone: '+59170000004', ci: '9990043', exp: 'LP', fullName: 'Pedro Choque Ticona',
              business: 'abarrotes', kycScenario: 'pass', state: 'round_trip_flag_open' },
    luis:   { id: '0192f0aa-0000-7000-8000-000000000005', phone: '+59170000005', ci: '9990051', exp: 'LP', fullName: 'Luis Quispe Mamani',
              business: 'servicios', kycScenario: 'low_confidence', state: 'kyc_review_open' },
    carmen: { id: '0192f0aa-0000-7000-8000-000000000006', phone: '+59170000006', ci: '9990012', exp: 'LP', fullName: 'Carmen Flores Mamani',
              business: 'carne_pollo', kycScenario: 'duplicate_ci', state: 'duplicate_case_open' },   // extracted CI = Juana's
    elena:  { id: '0192f0aa-0000-7000-8000-000000000007', phone: '+59170000019', ci: '9990078', exp: 'LP', fullName: 'Elena Ticona Choque',
              business: 'artesania', kycScenario: 'pass', state: 'signup_sms_only' },               // ends in 9: no WhatsApp
    tomas:  { id: '0192f0aa-0000-7000-8000-000000000008', phone: '+59170000028', ci: '9990086', exp: 'LP', fullName: 'Tomás Apaza Huanca',
              business: 'abarrotes', kycScenario: 'pass', state: 'onboarding_stopped_at_ci_back' }, // ends in 8: one transient failure
  },
  orgUsers: {
    ana:    { id: '0192e0f1-0000-7000-8000-000000000001', org: 'bancoa', roles: ['loan_officer'], branch: '16JUL', label: 'Ana P.', email: 'ana.p@bancoa.example', officerCode: 'AP16JL' },
    raul:   { id: '0192e0f1-0000-7000-8000-000000000002', org: 'bancoa', roles: ['risk_manager'], label: 'Raúl R.', email: 'raul.r@bancoa.example' },
    lucia:  { id: '0192e0f1-0000-7000-8000-000000000003', org: 'bancoa', roles: ['lender_admin'], label: 'Lucía L.', email: 'lucia.l@bancoa.example' },
    marta:  { id: '0192e0f1-0000-7000-8000-000000000004', org: 'gremio', roles: ['gremio_promoter'], label: 'Marta G.', email: 'marta.g@gremio-demo.example' },
    revUno: { id: '0192e0f1-0000-7000-8000-000000000005', org: 'platform', roles: ['verification_reviewer'], label: 'Revisor 1', email: 'rev1@perfilalto.example' },
    revDos: { id: '0192e0f1-0000-7000-8000-000000000006', org: 'platform', roles: ['verification_reviewer'], label: 'Revisor 2', email: 'rev2@perfilalto.example' },
    sofia:  { id: '0192e0f1-0000-7000-8000-000000000007', org: 'platform', roles: ['support_agent'], label: 'Sofía S.', email: 'soporte1@perfilalto.example' },
    ivan:   { id: '0192e0f1-0000-7000-8000-000000000008', org: 'platform', roles: ['engineer'], label: 'Iván I.', email: 'ing1@perfilalto.example' },
    sara:   { id: '0192e0f1-0000-7000-8000-000000000009', org: 'platform', roles: ['security_officer'], securityOwner: true, label: 'Sara S.', email: 'seguridad1@perfilalto.example' },
    teo:    { id: '0192e0f1-0000-7000-8000-00000000000a', org: 'platform', roles: ['security_officer'], label: 'Teo T.', email: 'seguridad2@perfilalto.example' },
    clara:  { id: '0192e0f1-0000-7000-8000-00000000000b', org: 'platform', roles: ['compliance_officer'], label: 'Clara C.', email: 'cumplimiento@perfilalto.example' },
    pablo:  { id: '0192e0f1-0000-7000-8000-00000000000c', org: 'platform', roles: ['platform_admin'], label: 'Pablo P.', email: 'admin@perfilalto.example' },
    felix:  { id: '0192e0f1-0000-7000-8000-00000000000d', org: 'platform', roles: ['field_agent'], label: 'Félix F.', email: 'campo1@perfilalto.example' },
  },
  apiClients: {
    bancoaPilot: { clientId: 'bancoa-pilot', certCn: 'client-bancoa-pilot', requestKeyId: 'bancoa-req-2026', reportKeyId: 'bancoa-rep-2026',
      webhookUrl: 'https://localhost:3300/webhooks/perfilalto', allowedCidrs: ['127.0.0.1/32', '::1/128'] },
  },
} as const;
```

### 20.10 `fakes/` — the fakes contract

- **Files:** one fake per service in `src/contracts/fakes/<service>.fake.ts`: `identity`, `documents`, `profile`, `consent`, `shareCodes`, `certificates`, `ceiling`, `lender`, `support`, `complaints`. Plus `fakes/index.ts`:
  ```ts
  // src/contracts/fakes/index.ts (signatures; the fakes are implemented in Phase A)
  import type { Services } from '../services.ts';
  import type { Clock } from '../platform.ts';
  export interface FakeCall { service: keyof Services; method: string; args: readonly unknown[] }
  export type FakeServices = Services & { readonly calls: readonly FakeCall[]; reset(): void };
  export declare function createFakeServices(opts?: { seed?: 'personas' | 'empty'; clock?: Clock }): FakeServices;
  export class FakeRoleError extends Error {}           // a fake called with the wrong tx.role (see below)
  ```
- **Behavior:**
  - in-memory `Map`s only: no DB, no network, no file system;
  - deterministic data derived from `PERSONAS` (e.g. the `ceiling` fake returns 94 000 centavos for Juana, the `identity` fake returns her verified identity);
  - ids from a counter-based UUIDv7 on the injected clock.
- **Role assertions:** each method asserts `tx.role` against the role documented in §20.4 and throws `FakeRoleError` on a mismatch. Misuse surfaces in Phase B, not in Phase C.
- **Shared contract suites:** `test/harness/contracts/<service>.contract.ts` exports `runContract(make)`. Phase A runs every suite against its fake (`test/foundation/fakes.test.ts`). Each owner runs the same suite against its real implementation (`src/modules/<owner>/test/contract.test.ts`). A fake that passes a suite its real implementation fails is a Phase C defect.
- **Resolution:** the registry injects fakes only in tests, through `createTestPlatform({ modules, fakes: 'others' })` (§21.1). The boot check refuses any fake outside `NODE_ENV=test`, and the static check forbids importing `src/contracts/fakes/` from non-test code (§2.4).

---

## 21. Test strategy

### 21.1 Harness (`test/harness/**`, foundation)

```ts
// test/harness/createTestPlatform.ts (signature; implementation in Phase A)
export interface TestPlatformOptions {
  modules: readonly ModuleKey[] | 'all';
  fakes?: 'others' | 'none';                  // 'others': fakes for every service whose owner is not in `modules`
  planes?: readonly PlaneId[];                // default ['BO-B']; nn03 adds 'BO-A'
  seed?: 'personas' | 'none';                 // default 'personas' (§22.2)
  launchMode?: 'dev' | 'staging' | 'pilot';   // default 'dev'
  startAt?: string;                           // fake clock start, default '2026-10-12T14:00:00.000Z' (10:00 La Paz)
  listeners?: readonly AppKind[];             // all on port 0; default web, partner, console, api
}
export declare function createTestPlatform(opts: TestPlatformOptions): Promise<TestPlatform>;   // TestPlatform: the pieces in the table below
```

| Piece | Behavior |
|---|---|
| DB | in-memory PGlite per plane per test file. Migrated once per run into a snapshot (`dumpDataDir` → `var/test-cache/<plane>-<migrations sha>.tar.gz`), then each file starts from the snapshot (`loadDataDir`), so tests never share state |
| Clock | `t.clock.advance('24h')` / `t.clock.set(iso)`. Every transaction gets the `now` claim, so SQL `app_now()` follows the fake clock |
| Scheduler and events | `await t.runJobs({ names?, until? })` runs due jobs deterministically; `await t.drainEvents()` dispatches every pending domain event |
| Notifier | fake provider; `t.outbox.all()`, `t.outbox.last(phone)`; `t.outbox.otpFor(phone)` returns the last OTP code (tests only) |
| Borrower clients | `await t.asBorrower('juana', { device: 'own' | 'new' | 'staff' })` → an HTTP client with its own cookie jar (`__Host-pa_dev` per device), logged in with `DEV_PIN`; helpers `stepUp()`, `pinProof()` |
| Org clients | `await t.asOrgUser('ana')` → **software WebAuthn authenticator** (ES256 key pair via `node:crypto`, `attestation:'none'`, UV flag set, sign counter). Registration through the real invite flow; `{ uv: false }` produces rejected assertions |
| API client | `t.apiClient('bancoaPilot' | 'rogue' | 'expired')` → mTLS with test certs generated once per run by node-forge (`var/test-cache/certs/`: test CA, server, Banco A client, rogue CA + client, expired client) + RFC 9421 signer + `Idempotency-Key` |
| Admin SQL | `t.sql(plane, text, values)` through `db.unsafeAdmin()`. Tests and the harness only; the static check allows it nowhere else (§4.2) |
| Assertions | `expectAudit(t, { action, subject?, consentId? })`, `expectNoPII(body)` (fails if any persona name, CI, phone or amount string appears), `expectProblem(res, code)`, `pageWeight(res)` |

**Determinism rules:** no real network; listeners on port 0; no `setTimeout` sleeps (the fake clock drives everything); a fixed seed for the statement generator; vitest pool `forks`, parallel per file.

### 21.2 The 12 non-negotiable tests (`test/nonneg/`, written in Phase C; the foundation-level assertions they build on already pass in Phase A inside `test/foundation/**`: TLS, planes, crypto, policy matrix, notify guard, chain)

Each file name is the rule's name. Each `it()` cites the rule clause it proves.

| File | Exact assertions |
|---|---|
| `nn01-no-data-without-valid-consent.test.ts` | (1) every `/v0` route: no token ⇒ 401 `invalid_token`; a token for consent A asking for consent B's borrower ⇒ 404; a scope outside the token ⇒ 403 `scope_not_granted`; wrong `X-Purpose` ⇒ 403 `purpose_mismatch`. (2) Revoke in one request, call the API in the next tick ⇒ 403 `consent_revoked`, with `revocation_effect_ms < 50` recorded. Clock + 30 d ⇒ `consent_expired`; after a final decision ⇒ `consent_completed`. (3) Boot with a `/v0` route lacking `purpose`/`scopes` fails (E2). (4) As `app_lender` with consent A's claims, `SELECT` on every personal table for borrower B ⇒ 0 rows; with A's borrower but no `access_logged()` ⇒ 0 rows (E4). (5) Decrypting B's field as `app_lender` ⇒ `KeyUnavailableError` (E5). (6) An officer of another branch ⇒ 404 (E3). (7) Over the whole E2E run: every lender `data_access` audit row has a `consent_id` that was effective at `occurred_at` ⇒ coverage = 100 % (spec metric) |
| `nn02-encrypt-everything.test.ts` | (1) `api` negotiates `TLSv1.3`; a `maxVersion: 'TLSv1.1'` client fails on every HTTPS listener; no-cert and rogue-CA clients fail on `api`; every HTTPS web response has HSTS; only AEAD suites are offered. (2) Every column tagged `enc=b\|s` holds format byte `0x01` ciphertext in the seeded DB. (3) After the E2E run, the raw PGlite data dirs, object files and backups contain none of the persona names, CI numbers or phones (byte search). (4) Moving a ciphertext to another row or column fails the GCM tag. (5) Static check: no non-GCM cipher, no ECB, IVs from `crypto.randomBytes(12)` |
| `nn03-separate-databases-and-keys.test.ts` | as §3.3: test-only `BO-A`; no cross-plane rows; cross-plane decrypt fails; blind indexes differ; key fingerprints differ; independent chains; shared vault dir rejected; the control schema holds no borrower personal columns; BO-B holds no org credentials |
| `nn04-strong-login-for-everyone.test.ts` | (1) The route inventory has no password or SMS login for org users; a passkey with UV logs in; `uv:false` is rejected; G08 auto-check = 0 active users without a credential (100 % MFA). (2) Borrower: a session cookie replayed with another device cookie ⇒ rejected; a new device needs OTP + PIN and is `cooling_off` 24 h; every step-up action without a proof ⇒ redirect to `/s/confirmar`; revoke works with the PIN only; the lockout ladder 5 / +3 / +3 / +3; idle 15 min and absolute 12 h; logout sends `Clear-Site-Data` |
| `nn05-least-privilege-no-standing-access.test.ts` | (1) The full route × role matrix (§15.1). (2) RLS per role: the engineer reads 0 rows of every BO-B personal table without a grant; a reviewer reads only assigned items; support reads only the case's borrower, masked; the security officer's every write is denied. (3) Break-glass: self-approval rejected; access only between activation and expiry; A21 raised; post-review CHECK. (4) `sod_check()` rejects every `SOD_CONFLICTS` pair. (5) Access review: items created at quarter start, no self-review, co-sign by another person |
| `nn06-log-every-access.test.ts` | (1) The route meta-test of §18.7 (every data route ⇒ exactly one `data_access` row with who, what, when, why and consent id). (2) A read without `recordDataAccess` ⇒ 0 rows. (3) The borrower's access-log feed shows the lender access immediately after the lender request. (4) Logins, failed attempts, consent events, admin actions and config changes each produce their action. (5) `audit:verify` passes; after `--demo-tamper` it fails at the tampered seq |
| `nn07-collect-the-minimum.test.ts` | (1) Every column has inventory tags; the forbidden-attribute pattern finds nothing in columns, API/portal keys, ceiling inputs or template params. (2) Clock + 91 days: raw KYC objects gone, image DEKs NULL, `deleteMedia` called; the match result and vendor ref remain. (3) IP HMACs of the same IP differ across days. (4) Static check: no `navigator.geolocation` and no third-party script anywhere |
| `nn08-only-the-borrower-can-consent.test.ts` | (1) `has_function_privilege` on `consent_append_grant` is true only for `app_borrower`; calls as any other role ⇒ permission denied. (2) Grant without a step-up, with a step-up for another draft hash, reused, from another session or device ⇒ error. (3) Staff-marked device ⇒ blocked + A29; cooling-off device ⇒ blocked; consent hold ⇒ blocked; CS1 ⇒ blocked + A07. (4) Assisted mode: the officer's partner session cannot reach `/s/*`; the OTP goes only to the borrower's phone (outbox); the officer page never receives PIN, OTP or data before `granted` |
| `nn09-documents-hashed-write-once.test.ts` | (1) `documents.sha256` = the SHA-256 of the uploaded bytes. (2) A second WORM `put` fails; `delete` while locked fails; a tampered file ⇒ `IntegrityError`. (3) `documents.sha256` cannot be updated (`guard_columns`). (4) No path produces `verified` from an upload; a direct SQL insert is rejected by the CHECK; the API shows `self_reported` + `document_attached` and the UI "Declarado, con documento". (5) Evidence is refused while the scan is not `clean` or forensics are not `pass`/`warn_accepted` |
| `nn10-no-sensitive-data-over-messaging.test.ts` | (1) Every registered template renders with adversarial values per param kind; injected amounts, CI, phones, e-mails, URLs and names are blocked (`blocked_by_guard` + A15). (2) A direct `notifications` insert with an amount is rejected by the DB CHECK. (3) Every outbox message of the E2E run passes the detector, ends with the scam footer, and links only to `/r/<code>`. (4) `GET /r/<code>` without a session ⇒ login page with no data |
| `nn11-pen-test-gate.test.ts` | (1) With an open `high` finding in `security_findings`, `gates.evaluate()` ⇒ NO-GO and a `pilot` boot exits 78. (2) After fix + `retest_passed_at`, the NN11 auto-check passes, while the organizational G02 stays blocking until the report evidence is approved |
| `nn12-incident-response-ready.test.ts` | (1) Declaring an incident sets both due times to `detected_at + 72 h`; A26 at 80 % and at breach. (2) `INCIDENT_NOTICE` passes the guard. (3) A closed drill (`is_drill`) with its timeline report satisfies the NN12 auto-check; G06 also needs the tabletop evidence approved. (4) `docs/security/incident-response-plan.md` exists with its Spanish templates section (doc presence test) |

### 21.3 Other suites

| Suite | Location | Owner |
|---|---|---|
| Foundation unit + integration (crypto vectors, JCS, KMS, RLS matrix, policy-matrix, ledger, audit, notify guard, uploads, SW, headers, TLS, boot refusals, static checks, secrets scan) | `test/foundation/**` | foundation |
| Module tests (each section's acceptance list) + the contract suites for owned services | `src/modules/<key>/test/**` | module |
| Contract suites (fakes ≡ real implementations) | `test/harness/contracts/*.contract.ts` | foundation (suites), module (runs) |
| E2E flows: `signup-to-consent`, `assisted-consent`, `lender-decision` (≤ 1 GET + 1 POST, page ≤ 40 KB), `repayment-api-and-csv`, `revoke-three-taps`, `certificate-verify`, `rebuild-track`, `complaints`, `deletion`, `breakglass`, `contingency-mode`, `page-weight` | `test/e2e/**` | Phase C |

### 21.4 Page-weight budget test (`test/e2e/page-weight.test.ts`; per-module checks use `test/harness/pageWeight.ts`)

- It crawls every borrower page in §10.1 for each persona state that can reach it, plus the public pages.
- For each page it measures the gzip size of the HTML and of every same-origin subresource. It asserts the §10.9 budgets: HTML ≤ 20 KB, first view ≤ 60 KB total, ≤ 2 `<script>` tags, ≤ 5 requests, JS ≤ 15 KB (camera pages ≤ 20 KB), no font files, no third-party URL.
- It also checks the derived 3G time: `(bytes × 8 / 400 kbps) + 3 × 450 ms RTT ≤ 3 s` for the home page.
- Results go to `var/reports/page-weight.json`, and the worst five pages are printed.

### 21.5 Launch-gates report (`npm run gates`, `tools/gates.ts`)

```
PERFIL ALTO · LAUNCH GATES · 2026-10-12 10:00 (LAUNCH_MODE=dev)
ID    Gate                                         Kind     Block  Status              Auto-check            Evidence
G01   ASFI sandbox no-objection / counsel sign-off org      yes    open                —                     0
G02   Independent pen test, 0 open critical/high   hybrid   yes    in_progress         0 open crit/high ✓    0
…
G08   100 % MFA staff + lender users               technical yes   approved            0 without passkey ✓   1
NN01  No data leaves without valid consent         technical yes   evidence_submitted  nonneg run 7c1e… ✓    1
…
RESULT: NO-GO (14 blocking gates not approved)
```
- `--json` prints the same as JSON. Exit codes: 0 = GO, 1 = NO-GO, 2 = error.
- **Evidence:** `npm run test:nonneg -- --record` stores the vitest JSON report in WORM `evidence` (SHA-256 recorded) and links it to NN01–NN12. G07 gets its evidence from `backup:restore-test`, G09 from `alerts:drill`. Organizational gates take uploaded documents (§15.11).
- **Approval:** a gate is approved only through the console, with two people (§15.1). `pilot` boot calls the same evaluation (§3.6).

### 21.6 Commands

`npm test` runs typecheck, static checks, the secrets scan and every vitest suite except E2E. `npm run test:e2e` runs E2E. `npm run test:nonneg` runs the 12 files. `npm run test:module -- <key>` runs one module's tests plus its contract suites, which is what Phase B agents use.

---

## 22. Developer tooling and demo

### 22.1 Dependencies (exact versions, installed once in Phase A, then frozen)

Install with `npm install --save-exact --before=2026-09-28 <packages>`. Node v24.21.0 and npm 11.19 are project-local (`export PATH=$PWD/.tools/node/bin:$PATH`).

| Package | Version | Use |
|---|---|---|
| `hono` | 4.13.9 | HTTP + JSX views |
| `@hono/node-server` | 2.1.1 | listeners (`createServer: https.createServer` for TLS/mTLS) |
| `@electric-sql/pglite` | 0.5.8 | PostgreSQL 18.3 in-process, one instance per plane |
| `node-forge` | 1.4.0 | dev CA, certificates, PKCS#12; PKCS#7 verification in tests |
| `pdf-lib` | 1.17.1 | certificate PDFs, display copies, synthetic statements |
| `@signpdf/signpdf`, `@signpdf/signer-p12`, `@signpdf/placeholder-pdf-lib` | 3.3.0 each | PDF signing (`new SignPdf()`, `P12Signer`, `pdflibAddPlaceholder`) |
| `qrcode` | 1.5.4 | QR matrices (`QRCode.create`) |
| `unpdf` | 1.8.1 | PDF text extraction with positions (worker only) |
| `@simplewebauthn/server` | 14.0.3 | org passkeys and borrower passkeys |
| dev: `typescript` | 7.0.2 | `tsc --noEmit` (`allowImportingTsExtensions`) |
| dev: `tsx` | 4.23.15 | runs dev and prod |
| dev: `vitest` | 5.0.2 | tests |
| dev: `@types/node`, `@types/node-forge`, `@types/qrcode` | 24.19.0, 1.3.14, 1.5.6 | types |

Written in-house, with no dependency: validation, JCS, RFC 9421 signatures, detached JWS, UUIDv7, Crockford base32, CSV parsing, the cron parser, Argon2 and HKDF (native `node:crypto`). `.npmrc` is as in §2.4. A module that needs anything else escalates to the orchestrator (§2.3 item 9).

### 22.2 Seed personas and states (`tools/seed.ts` → each manifest's `seed(ctx)` in `MODULE_KEYS` order)

Seeds go through the real services where one exists, so the seeded data obeys the same CHECKs, RLS, ledger and audit as production. Ids are fixed (§20.9) and every row has `is_synthetic=true`.

| Persona | State after seed | Used for |
|---|---|---|
| Juana | Banco A client. KYC verified. 12 months pulled (Verified; May–Jun shock). Pasanaku + supplier credit, essentials, savings Bs 1.500, costs Bs 6.000. Ceiling Bs 940. Certificate CRT-7K2M9QXD3F v2 with share code K7M2-9QXD. **Active consent** to Banco A for PA-2026-000123 (assisted by Ana), with a `repayment_reporting` child | portal page, API calls, revoke, access log, verify |
| Rosa | not a client. KYC verified. 8 synthetic statements (Feb–Sep 2026) parsed, `document_attached`. Family loan + informal lender. Ceiling Bs 470. No consent | statements, tiers, the "Declarado, con documento" flow |
| Mario | verified pull. Ceiling Bs 0. Application rejected `REJ_CAPACITY` with a referral and an active 6-month plan | F8 rebuild |
| Pedro | client. The pull shows QR round trips. Fraud flag `round_trip_qr` (high) open | fraud queue, A16 |
| Luis | KYC `low_confidence` ⇒ identity review open | two-reviewer rule |
| Carmen | KYC `duplicate_ci` (Juana's CI) ⇒ duplicate case open | duplicates |
| Elena | phone ending in 9 ⇒ SMS only. Signed up, at `ci_front` | SMS fallback |
| Tomás | phone ending in 8. Stopped at `ci_back` | resumability, transient retry |
| Org users | Ana, Raúl, Lucía, Marta, Revisor 1/2, Sofía, Iván, Sara (security owner), Teo, Clara, Pablo, Félix (§20.9) — **invited, not yet enrolled**. `npm run setup` prints one invite link each, to enroll a real passkey (Touch ID / phone) in the browser. Tests use the software authenticator | portal and console |
| Banco A API client | `bancoa-pilot` with the dev client cert, request and report keys in `var/mock-bancoa/keys/` (Banco A's own trust domain), webhook to the mock receiver | lender CLI |
| Reference | legal texts (drafts, `approved_ref` null), benchmarks `bo-b-2026-10`, shock period `blockade-2026-05` (2026-05-04 → 2026-06-27, 55 days, depth 0.55), holidays 2026–2027, ceiling params `bo-b-2026-10-01`, launch gates G01–G11 + NN01–NN12 | everything |

### 22.3 npm scripts (all pre-wired in Phase A; module CLIs point at stub files the modules fill in)

| Script | Command | Does |
|---|---|---|
| `setup` | `tsx tools/setup.ts [--reset]` | checks Node 24; creates `var/` (0700); dev vault per plane (KEKs, HMAC keys, pepper, Ed25519, dev PKCS#12 "firma NO certificada"); dev CA + certificates (§5.1); migrations; reference content; `seed`; prints URLs and invite links. Idempotent |
| `dev` / `dev:https` / `start` | `tsx watch src/main.ts` / `… --https` / `tsx src/main.ts` | all listeners + scheduler (`LAUNCH_MODE=dev` default) |
| `seed` | `tsx tools/seed.ts [--reset]` | personas (§22.2) |
| `typecheck` | `tsc -p tsconfig.json` | `noEmit` |
| `test` / `test:e2e` / `test:nonneg` / `test:module` | vitest (§21.6) | — |
| `check` | `npm run typecheck && npm test && npm run static-checks && npm run secrets-scan && npm audit --audit-level=high` | CI gate |
| `static-checks` / `secrets-scan` | `tsx tools/static-checks.ts` / `tsx tools/secrets-scan.ts` | §2.4, §5.11 |
| `gates` | `tsx tools/gates.ts [--json]` | §21.5 |
| `audit:verify` | `tsx tools/audit-verify.ts …` | §18.4 |
| `keys:rotate` | `tsx tools/keys-rotate.ts --plane <p> --key <k>` | §5.9 |
| `backup:snapshot` / `backup:restore-test` | `tsx tools/backup.ts snapshot\|restore-test` | §3.5; restore-test writes G07 evidence |
| `docs:inventory` | `tsx tools/docs-inventory.ts` | generates `docs/privacy/data-inventory.md` (§4.1) |
| `alerts:drill` | `tsx tools/alerts-drill.ts` | G09 evidence (§16.1) |
| `release` | `tsx tools/release-manifest.ts` | manifest + SBOM (§19.10) |
| `db:gen-policies` | `tsx src/platform/db/genPolicies.ts` | §4.6 (Phase A only) |
| `lender` | `tsx tools/lender-cli/main.ts <cmd>` | §22.4 |
| `mock:bancoa` | `tsx tools/mock-bancoa/main.ts` | §22.5 |
| `gen:statement` | `tsx tools/statement-generator/main.ts …` | §11.9 |
| `receipt:verify` | `tsx src/modules/consent/cli/receipt-verify.ts <file>` | §7.13 |
| `consent:archive` | `tsx src/modules/consent/cli/archive-export.ts --from … --to … --approval <id>` | §7.14 |
| `ceiling:replay` | `tsx src/modules/outputs/cli/ceiling-replay.ts --id <id>` | §14.7 |

### 22.4 Lender CLI (`tools/lender-cli/`, owner `lender`; acts exactly as Banco A would: mTLS + RFC 9421 + idempotency)

| Command | Call |
|---|---|
| `token --consent <id> [--scope "identity:verified income:verified"]` / `token --reporting` | `POST /oauth/token` |
| `applicant <share-code\|apl_…>` | `GET /v0/applicants/{ref}` |
| `certificate <apl_…> --out constancia.pdf` | `GET …/certificate` (also verifies the PDF signature locally) |
| `ceiling <apl_…> [--term 12 --rate 0.18]` | `GET …/ceiling` |
| `decide <apl_…> --decision approved --reason APR_STANDARD --loan BCA-L-000981 --amount 10000 --term 12 --installment 920` | `POST …/decision` |
| `repay <loan_id> --period 2026-10 --status on_time\|late --days-late 12\|reprogrammed_ds5630\|…` | `POST /v0/loans/{id}/repayments` |
| `referral --applicant apl_… --ref PA-2026-000123 --reason REJ_CAPACITY` | `POST /v0/referrals` |
| `sign-csv pagos.csv` | writes `pagos.csv.jws` (§9.9) |
| `witness` | fetches and stores the daily checkpoints (§18.3) |
| `negative` | runs no cert, rogue CA, expired cert, bad signature, replayed nonce, stale `created`, wrong `X-Purpose`, revoked consent, idempotency reuse and over-limit; prints expected vs actual problem codes; exits 1 on any mismatch |

### 22.5 Mock Banco A receiver (`tools/mock-bancoa/`, owner `lender`)

- HTTPS + mTLS on `127.0.0.1:3300`. It requires our `client-perfilalto-webhooks` certificate.
- `POST /webhooks/perfilalto` verifies `Content-Digest` and the RFC 9421 signature against our JWKS (fetched over mTLS from `api`), dedupes by `id`, and appends to `var/mock-bancoa/events.jsonl`.
- `GET /` is a small log viewer. `POST /control/fail-next?status=500` makes the next delivery fail, to demo retries and A14.
- The in-process `BancoACore` mock (`src/modules/profile/bancoa/mockCore.ts`, §1.2) verifies the authorization receipt with our published ledger key, as the real bank would.

### 22.6 Devtools (`:3900`, 127.0.0.1, `LAUNCH_MODE=dev` only)

| Page | Shows / does |
|---|---|
| `/outbox` | every WhatsApp/SMS/e-mail with clickable short links; "Simular mensaje de WhatsApp entrante" |
| `/reloj` | moves the app clock (the `now` claim offset; refused in pilot) |
| `/personas` | personas, their states and invite links |
| `/kyc` | mock scenarios and how to pick them |
| `/webhooks` | webhook outbox + mock receiver log |
| `/trabajos` | "run now" for any job |
| `/m/<key>/…` | module devtools |

Devtools never displays keys, PINs or OTPs except the dev outbox text itself.

### 22.7 Demo walkthrough (≈ 20 minutes, synthetic data only)

1. **Start.** `npm run setup`, then `npm run dev` in terminal 1 and `npm run mock:bancoa` in terminal 2.
2. **Enroll staff passkeys.** Open the invite links for Ana, Revisor 1, Revisor 2 and Sara in Chrome profile "Personal".
3. **New borrower.** In Chrome profile "Cliente" (narrow window, DevTools "Slow 3G"):
   - `http://localhost:3000` → "Crear mi perfil" → `+591 70000031`;
   - the code from `:3900/outbox` → PIN;
   - CI front/back + selfie (any JPG; the scenario defaults to `pass`) → "¡Listo! Verificamos tu identidad." → basic info.
4. **Statements.** `npm run gen:statement -- --persona rosa --from 2026-02 --to 2026-09`, then upload a PDF at "Subo mis extractos". Watch "seguridad → autenticidad → lectura" and the months marked "Declarado, con documento". Repeat with `--tamper totals` ⇒ "Una persona está revisando tu documento" (F11).
5. **Verified data.** Log in as Juana (`+59170000001`, PIN `274915`): Verified income, "Mi cuota máxima segura: Bs 940" with reasons and "¿Cómo lo calculamos?".
6. **Certificate.** Juana → Mi constancia → Compartir: code `K7M2-9QXD`. In a private window, `/verificar/CRT-7K2M9QXD3F` + code ⇒ "✓ Constancia auténtica". Upload an edited PDF ⇒ "✗ El archivo NO es igual". Juana's access log shows "Alguien revisó tu constancia".
7. **Assisted consent.** Ana (`:3100`) → Nueva solicitud (asistido, PA-2026-000200) → QR + 6-digit code. Juana's window → Compartir → Tengo un código → consent screen → "Confirmar con mi PIN" → OTP from the outbox. Ana's screen: "Lo abrió J. M. (***01)…" → "Confirmado ✓" → the one-page applicant view.
8. **Staff device.** Try to confirm a consent in Ana's browser profile ⇒ "Este equipo es de un funcionario…" (CS2, A29 in the console).
9. **Decision.** Ana records "Aprobado" (`APR_STANDARD`, loan `BCA-L-000981`). The decision time is shown on `/p/panel` (log in as Raúl).
10. **API.** `npm run lender -- token --consent <id>`, then `applicant`, `ceiling`, `certificate`. `npm run lender -- repay BCA-L-000981 --period 2026-10 --status reprogrammed_ds5630` ⇒ accepted, grey and neutral on the dashboard. `npm run lender -- negative` ⇒ every denial code as expected.
11. **Revoke (≤ 3 taps).** Juana → Cancelar → PIN → "Sí, cancelar". Then `npm run lender -- applicant …` ⇒ 403 `consent_revoked`. The mock receiver logs `consent.revoked` with reason `borrower_request`.
12. **Access log.** Juana → "Quién vio mis datos" lists every Banco A view, the API views ("Banco A (sistema)") and the denied attempt after revocation.
13. **Two-person rule.** Revisor 1 → "Tomar siguiente" (Luis) → Rechazar ⇒ "Esperando segunda revisión". Revisor 2 confirms ⇒ rejected. Revisor 1 cannot be the second.
14. **Break-glass.** Iván requests access to Pedro for INC-2026-001; Sara approves; Iván activates ⇒ A21. Pedro's access log shows it. The grant expires on its own.
15. **Tamper evidence.** `npm run audit:verify` ✓, then `npm run audit:verify -- --demo-tamper` ⇒ ✗ at the tampered seq.
16. **Deletion.** Juana → Borrar mi cuenta (step-up) ⇒ consents revoked immediately. `:3900/reloj` +72 h → run `selfservice.deletion_execute` ⇒ account deleted. `audit:verify` still ✓, and the ledger and audit records remain.
17. **Gates.** `npm run gates` ⇒ **NO-GO**: the organizational gates are open. "Security gates block launch."

### 22.8 Parallel agents

As §2.4: each agent uses `VAR_DIR=var/agents/<key>` and `PORT_OFFSET=10×n` for any manual run. Tests always use in-memory DBs and port 0, so module agents never collide.

---

## 23. Documents to produce in `docs/` (each file has exactly one owner, §2.2)

Rules for every document: Spanish where field staff, borrowers, ASFI or Banco A read it; English for engineering-only material. "BORRADOR — confirmar con abogado" on every legal or regulatory statement. No real personal data, ever.

| File | Owner | Contents (brief) | Supports |
|---|---|---|---|
| `docs/privacy/data-inventory.md` | foundation (generated by `npm run docs:inventory`) | every column of both planes: purpose, retention, class, encryption, lender scope (from the §4.1 tags); every bucket (§3.4); the retention schedule (§4.8); the forbidden-attribute statement (NN-7) | NN-7 "data inventory review"; DPIA |
| `docs/security/threat-model.md` | foundation | spec §1.3 rows → concrete attack paths in this design → controls (section ref) → test name → residual risk. Plus STRIDE per listener and per data flow. A "per feature" appendix template (§1.4 I) | G03 |
| `docs/security/key-management.md` | foundation | §5 hierarchy, rotation runbook (`keys:rotate`), crypto-shredding, the dev-vault warning, the production KMS/HSM mapping | NN-2, NN-3 |
| `docs/security/asvs-mapping.md` | foundation | the §19.11 table expanded per requirement, with code and test references; the ASVS 5.0 cross-walk | §1.4 I |
| `docs/architecture.md`, `docs/CONVENTIONS.md` | foundation | §2–§3 and the information-flow diagram (sandbox dossier item 4); coding, copy and agent conventions (§2.4, §10.11) | dossier 4–5 |
| `docs/privacy/dpia-draft.md` | selfservice | description and purposes; necessity and minimization; data inventory reference; risks to borrowers (coercion, takeover, breach, exclusion, protest-area proxies) with likelihood and impact; controls; borrower rights (see, correct, download, revoke, delete) and what is kept by law; vendor transfers; residual risks; sign-off block | G03 |
| `docs/security/incident-response-plan.md` | console | roles (incident lead = security owner, communications, counsel, Banco A liaison); SEV1–SEV4 with examples; the 72 h clock (NN-12, Ley 7593 adopted voluntarily); detection sources (§16); containment playbooks (key compromise ⇒ rotate-all, lender misuse ⇒ suspend the client, insider ⇒ offboard + emergency review); evidence handling; post-incident review; tabletop schedule (before launch, then every 6 months); **Spanish templates**, below | G06, NN-12 |
| `docs/security/access-control-policy.md` | console | §15.1 matrix, SoD, break-glass, quarterly reviews, same-day offboarding, background checks | NN-5 |
| `docs/security/pentest-scope.md` | console | scope (5 listeners, mTLS API, file pipeline, consent flows, console isolation), rules of engagement, synthetic test accounts, "0 open critical/high" acceptance, retest | G02, NN-11 |
| `docs/ops/bcdr-blockade-runbook.md` | console | RPO 15 min / RTO 4 h; backup and monthly restore test (§3.5); hosting outside the area; **blockade runbook**: contingency mode (§3.7), SMS fallback, no change to legal deadlines, shock-period registration (§14.8), staff safety, communication templates | G07; dossier 11 |
| `docs/ops/orderly-exit-plan.md` | console | triggers (sandbox ended, license denied, partner exit); a 90-day timeline; borrower notices and the "Descargar mis datos" push; lender notification and revocation of all consents; data return and deletion; ledger and log retention with a custodian; ASFI reporting | dossier 12 (ASFI sandbox requirement) |
| `docs/compliance/asfi-mapping.md` | console | the spec §1.6 table → design sections → code → tests → evidence (§25 extract) | dossier 2 |
| `docs/compliance/sandbox-dossier-outline.md` | console | the 13 items of spec §3.2, each with source documents in this repo, owner and status; item 9 references the demo walkthrough (§22.7); item 13 holds the test protocol (users ≤ 500, operations, maximum amounts, duration) as placeholders | G01 |
| `docs/compliance/legal-request-policy.md` | console | Ley 393 exceptions, counsel review, logging, notifying the borrower (§15.11) | §1.3 |
| `docs/vendors/due-diligence-checklist.md`, `docs/vendors/vendor-register.md` | console | per vendor (KYC, cloud, WhatsApp, SMS, signature certifier): certifications, data location, subprocessors, breach clause, DPA, minimum data shared, yearly review date. Mirrors the `vendors` table | G10, §1.4 O |
| `docs/governance/*.md` | console | security owner designation; policy index (information security, cybersecurity, data protection, integrated risk, internal control); risk register template (monthly); training and background-check log | §1.4 P |
| `docs/launch-gates.md` | console | checklist G01–G11 + NN01–NN12: owner, evidence required, where to upload it, approver, current status (regenerated from `npm run gates -- --json`) | §1.5 |
| `docs/consent/consent-ledger.md` | consent | record format, hash chain, checkpoints, verification steps, receipts, the ASFI archive format; for Banco A compliance | §1.4 D |
| `docs/ceiling/ceiling-v0.md` | outputs | §14 in plain Spanish + the formula + parameters + worked examples + the "no es un puntaje" statement; for Banco A's risk team and counsel | §2.5, §26 |
| `docs/lender/lender-api-v0.yaml`, `docs/lender/lender-integration-guide.md` | lender | OpenAPI 3.1 (contract-tested, §8.9); mTLS onboarding, signing, webhooks, errors, sandbox credentials, the CSV format | G05 |
| `docs/field/consent-comprehension-protocol.md`, `docs/field/officer-device-policy.md`, `docs/field/market-day-playbook.md`, `docs/field/assisted-mode-guide.md` | selfservice | the field test protocol for G04 (script, three questions, pass criterion, anonymous recording); MDM, encryption, remote wipe, staff-device marker; signup-day logistics (badges, privacy screens, no paper, no photos on personal phones); the officer script "El cliente confirma en SU teléfono" | G04, G11, §1.4 M |
| `docs/test-report.md` | Phase C | NN01–NN12 results with evidence hashes, E2E results, page-weight report | NN gates |
| `docs/security/review-phase-d.md` | Phase D | security review findings and their fixes | G02 input |

**Spanish notification templates** (in `incident-response-plan.md`; messages carry only a link, NN-10):
- **WhatsApp/SMS** (`INCIDENT_NOTICE`): "Tenemos un aviso de seguridad importante sobre tu cuenta. Entra para leerlo: {link}"
- **In-app notice (behind login):** "**Aviso de seguridad.** El {fecha} detectamos {qué pasó, en palabras simples}. Los datos afectados pueden ser: {lista}. Ya hicimos esto: {medidas}. Te recomendamos: {acciones, p. ej. cambiar tu PIN}. Nunca te pediremos tu PIN ni dinero. Si tienes dudas: Reclamos y contacto, número {RC-…}."
- **Regulator (ASFI) notice, ≤ 72 h:** entity data; date and time of detection; description; categories and approximate number of affected people; likely consequences; measures taken and planned; contact point (security owner); follow-up schedule.
- **Banco A notice:** the same facts limited to the shared data, plus the consent ids affected and the action requested (for example, key rotation or a consent re-check).

---

## 24. Work breakdown

One foundation agent (Phase A), then **8 module agents in a single parallel wave** (Phase B), then integration (Phase C) and security review (Phase D). Ownership follows §2.2. Every module builds against `src/contracts/**` and the fakes, so `depends_on` below means "calls these contracts or consumes these events". It never means "waits for".

### 24.1 (a) Foundation — Phase A scope in detail

**Owned paths:**
- root config files (`package.json`, `package-lock.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `.npmrc`, `README.md`);
- `src/main.ts`, `src/platform/**`, `src/contracts/**`, `src/modules/registry.ts`;
- `db/migrations/**`, `static/**`, `content/reference/{benchmarks,shock-periods,holidays}*`;
- `tools/{setup,seed,gates,audit-verify,keys-rotate,backup,static-checks,secrets-scan,release-manifest,docs-inventory,alerts-drill}.ts`;
- `test/harness/**`, `test/foundation/**`;
- `docs/CONVENTIONS.md`, `docs/architecture.md`, `docs/security/{key-management,threat-model,asvs-mapping}.md`, `docs/privacy/data-inventory.md` (generated).
- **Stubs whose ownership transfers to the module at Phase B start:** the 8 `src/modules/<key>/index.ts` manifests; the CLI entry files `src/modules/consent/cli/{receipt-verify,archive-export}.ts` and `src/modules/outputs/cli/ceiling-replay.ts`; `tools/lender-cli/main.ts`, `tools/mock-bancoa/main.ts`, `tools/statement-generator/main.ts`. Each stub prints "pendiente: módulo <key>" and exits 2.

**Deliverables:**

1. **Config and boot** (`src/platform/config/`, `src/main.ts`): the schema; `LAUNCH_MODE`; planes (§3.3); retention (§4.8); every boot refusal (§3.6, §5.11, §15.1 release manifest); manifest validation (routes, owners, templates, jobs, audit actions, providers, services).
2. **Primitives:**
   - `clock/` (system and fake);
   - `ids/` (UUIDv7, Crockford, tracking/application refs, applicant ids, short codes with no 3-digit runs);
   - `logging/` (redacting);
   - `validation/` (§19.4);
   - `i18n/es.ts` (shared vocabulary, error messages, scam footer).
3. **Crypto and KMS** (`kms/`, `crypto/`): LocalKms with vault permission checks; AES-256-GCM seal/open with AAD (§5.3); envelope and object DEKs with crypto-shredding; blind indexes with normalizers (§5.4); Argon2id PIN with pepper and `associatedData`, outside transactions (§5.5); Ed25519; JCS (§5.8); RFC 9421 (§8.5); detached JWS (RFC 7797); HKDF day keys.
4. **Database** (`db/`):
   - the PGlite adapter + a node-postgres stub with the same interface;
   - `withRole` (claims, `SET LOCAL ROLE`, nested guard, 2 s watchdog);
   - the `sql` tag;
   - the migration runner (checksums, module escape-hatch lint);
   - `policyMatrix.ts` + `genPolicies.ts`;
   - `unsafeAdmin` (allowlisted).
5. **Migrations, control** (`db/migrations/control/`): `0001_roles`, `0002_helpers`, `0003_tables`, `0004_grants` (generated: grants + RLS policies), `0005_ledger_fns`, `0006_triggers` (`sod_check`, `forbid_mutation`, `guard_columns`), `0007_views` (`mfa_coverage` for the G08 auto-check, `access_review_status`), `0008_inventory_comments`, `0009_reference` (launch-gate rows G01–G11, NN01–NN12), `0010_checks` (a DO block that fails if any table lacks RLS or inventory tags).
6. **Migrations, BO-B** (`db/migrations/bo-b/`): `0001_roles`, `0002_helpers`, `0003_infra`, `0004_reference`, `0005_borrower_auth`, `0006_identity`, `0007_documents`, `0008_profile`, `0009_consent`, `0010_outputs`, `0011_lender`, `0012_review_support`, `0013_selfservice`, `0014_ledger_fns`, `0015_consent_fns`, `0016_access_fns`, `0017_definer_fns`, `0018_triggers`, `0019_views`, `0020_inventory_comments`, `0028_grants` and `0029_policies` (generated), `0030_checks`. Numbers 0021–0027 are reserved. The SQL objects, all from §4:
   - **helpers:** `app_claim`, `app_uuid`, `app_now`, `app_borrower_id`, `app_lender_id`, `app_staff_id`, `review_queues_for`, `access_logged`, `lender_consent_covers`, `lender_consent_active`, `staff_can_access`, `reporting_authorized`;
   - **ledger:** `chain_link_check`, `audit_append`, `checkpoint_append`;
   - **consent:** `consent_append_grant`, `consent_append_revoke`, `consent_append_completed`, `consent_append_system`, `consent_insert_internal`, `consent_project`, `consent_end_children`;
   - **definer:** `event_emit`, `notify_enqueue`, `webhook_enqueue`, `receipt_append`, `rate_take`, `idem_lookup`, `idem_store`, `share_code_resolve`, `public_verify_certificate`, `token_issue`, `token_lookup`, `consent_request_claim`, `consent_request_target`, `support_code_redeem`, `recovery_attest`, `complaint_public_create`, `complaint_public_track`, `complaint_confirm`, `ticket_link`, `promoter_ticket_list`;
   - **triggers:** `forbid_mutation`, `guard_columns`, `data_items_doc_gate`, `review_two_person`, `share_code_attempt`;
   - **views:** `borrower_access_log`, `my_identity_status`, `my_applications`, `my_repayments`.
7. **Ledgers and audit** (`ledger/`, `audit/`): `AuditService` (append, appendDetached, recordDataAccess); the action registry; `AccessLogService`; the jobs `ledger.checkpoint` and `audit.archive`; the verification library shared with `tools/audit-verify.ts` (including `--demo-tamper`).
8. **Storage and async** (`objects/`, `jobs/`, `events/`):
   - `LocalObjectStore` (WORM emulation, §3.4);
   - the scheduler (`job_runs`, cron in La Paz time, kicks);
   - `EventBus` + dispatcher (`event_consumers`);
   - the jobs `events.dispatch`, `cleanup.ephemeral`, `backup.snapshot`, `backup.restore_test`, `keys.rotation_check`.
9. **Notifications and webhooks** (`notify/`, `webhooks/`):
   - template registry, guard (§17.3), GSM-7 renderer, footer, dispatcher with fallback;
   - mock providers (§1.2), short links, dev outbox JSONL;
   - `OTP_CODE`, `NEW_DEVICE_ALERT`, `ACCOUNT_LOCKED`;
   - the webhook dispatcher (mTLS client, RFC 9421 signing, per-consent order, retries, A14), the jobs `notify.dispatch` and `webhooks.dispatch`, and the receipts hook `/hooks/mensajes`.
10. **HTTP** (`http/`, `security/`):
    - `createApp(kind)` with the §19.1 chain, `RouteBuilder` + route inventory, exact headers (§19.2), CSRF (§6.5), rate limits (§19.6), the error handler (§19.7);
    - `outbound.ts` (timeouts and breakers, §3.7);
    - BotGuard, GeoIp, waf-lite;
    - listeners (web, partner, console on 127.0.0.1, api with mTLS, devtools in dev).
11. **API gateway** (`http/api-gateway/`): client-cert mapping (`x5t#S256`); IP allowlist; signature verification with the nonce store; `/oauth/token`; `consentGuard` (E1); route registry (E2); idempotency; problem+json; metadata and JWKS; `ApiContext` (`tx`, `recordAccess`, `readSections`).
12. **Authentication:**
    - **borrowers** (`auth/borrower/`): flows, sessions, devices + the cooling-off CHECK, PIN service with the lockout ladder, OTP, step-up + the `/s/confirmar/:id` page, pin proofs, staff-device marker, passkeys, logout ("Olvidar este teléfono");
    - **org users** (`auth/org/`): invites, WebAuthn, sessions, fresh assertion, permissions (`ROLE_PERMISSIONS`), `/entrar`, `/invitacion/:token`, `/salir`, `OrgAuthService` (offboarding: one control-plane transaction, then the BO-B markers, §15.7).
13. **Shared domain engines:**
    - `uploads/` (resumable protocol, sniffing);
    - `reviews/` (`ReviewService`, take/release/decide engine, two-person orchestration, `FraudFlagService`);
    - `alerts/` (`AlertService`, sinks, rule runner, drill harness);
    - `gates/` (`GatesService`; auto-checks for G07, G08, G09, NN01–NN12 test evidence and NN11 findings);
    - `settings/` (runtime settings, two-person change requests, `onApplied`);
    - `legal/`, `reference/`, `lender-access/` (`withApplicationConsent`, the provider orchestrator);
    - the `dataRights` registry and `platform.system()` with its allowlist check.
14. **UI kit and PWA:**
    - `ui/` layouts: `LayoutPublic`, `LayoutBorrower`, `LayoutPartner`, `LayoutConsole`;
    - `ui/` components: `TierBadge`, `Masked`, `AudioButton`, `Csrf`, `Script`, `Money`, `DateTime`, `PinPad`, `Stepper`, `StatusPage`, `ErrorPage`, `Card`, `Field`, `Sprite`, `Nav` (pre-wired to `ROUTES`);
    - `pwa/` and `static/**` (`app.css` ≤ 12 KB, `icons.svg`, `poll.js`, `speak.js`, `webauthn.js`, `upload.js`, `swreg.js`, `sw.js`, the manifest, icons);
    - the `/offline`, `/r/:code` and `/.well-known/*` routes.
15. **Contracts and fakes:** all of §20, the 10 fakes, the contract suites in `test/harness/contracts/`.
16. **Tools:** the 11 foundation tools (§22.3). `setup` generates the dev vault, dev CA and certificates, runs migrations and loads reference content. `seed.ts` creates the platform-level data: orgs, branches, grantees, gremios, org-user invites, the Banco A API client with its cert and keys, reference rows and launch gates. Then it calls the module seed hooks.
17. **Harness:** `createTestPlatform` and the pieces in §21.1 (snapshotted DBs, fake clock, outbox, software WebAuthn, test certs, API client, page-weight helper, `expectNoPII`).
18. **Foundation docs:** the six files listed in §23.

**Acceptance (Phase A done when):**
- `npm run typecheck` reports 0 errors, and `npm test` passes all `test/foundation/**`. That covers: planes, TLS, crypto vectors, JCS, KMS permissions, `policy-matrix`, RLS probes, ledger chain, audit append and verify (incl. demo-tamper), notify guard and templates, uploads and sniffing, SW, headers, CSRF, rate limits, boot refusals, static checks, secrets scan, step-up, PIN lockout, device binding + cooling-off CHECK, org WebAuthn and sessions, API gateway (mTLS, signatures, nonces, idempotency, token endpoint, E1/E2), webhook signing, alerts dedupe, fakes vs contract suites.
- `npm run setup && npm run dev` boots every listener with the stub modules. The boot warning lists the route constants nobody serves yet.
- `npm run gates` prints NO-GO with every gate. `npm run audit:verify` passes on a fresh setup.

### 24.2 (b) The 8 modules (Phase B, one parallel wave)

Each module owns `src/modules/<key>/**` (layout §2.2) plus the extra paths listed. It delivers its manifest contributions and passes its acceptance tests with `fakes: 'others'`. The **`platform.system()` allowlist** names the only places where a request handler may open `app_system`.

#### onboarding — signup, login, recovery, identity verification, promoter view
- **Paths:** `src/modules/onboarding/**`
- **Depends on:** `consent` (`ConsentService.pauseAll`); foundation `borrowerAuth`, `reviews`, `fraud`, `uploads`.
- **Spec:** §1.4 A (flows), §1.4 B, F1, §1.4 G (promoter row), §1.4 M, NN-4 (borrower side), NN-7 (biometrics).
- **Deliverables:**
  - pages `ROUTES.web.signup*`, `login*` (incl. `loginPause`), `recover*`, `kyc*`, `basicInfo`, `partner.recovery`, `promoter*`, `console.recovery`, `console.reviewImage`;
  - `static/capture.js` (§12.1);
  - the mock KYC vendor + `mock/identities.ts`; the identity-check pipeline (submit, poll, decide, §12.2 thresholds); risk rules (§12.3); duplicate detection (§12.4);
  - review handlers `identity`, `duplicate`, `recovery`;
  - `IdentityService`; scoped provider `identity`;
  - jobs `onboarding.kyc_purge_raw`, `onboarding.kyc_vendor_retry`; event handler `onboarding.promoter_status`;
  - templates `KYC_RESULT`, `RECOVERY_DONE`; audit actions `kyc.*`, `auth.borrower.recovery.*`;
  - home card (slot 1: onboarding progress); support panel (account, devices, identity status, masked);
  - `dataRights` (identity, checks, images); seed (KYC states of every persona, promoter tickets, Elena and Tomás).
- **`system()` allowlist** (`SYSTEM_TX_ALLOWLIST.onboarding`): create `identity_checks` (`onboarding.identity_check_create`); record vendor results (`onboarding.vendor_result_record`); write `borrower_identity` on auto-verify (`onboarding.identity_auto_verify`); `duplicate_cases` (`onboarding.duplicate_case_open`); issue a promoter ticket from `/g/fichas/nueva` (`onboarding.promoter_ticket_issue`; `promoter_tickets` has no request-role INSERT grant) and update its status (`onboarding.promoter_ticket_status`); "Pausar todo" (`onboarding.pause_all` → `ConsentService.pauseAll`).
- **Acceptance:** §12.9 tests + `signup.test.ts` (resume after interruption at each step), `login.test.ts` (known device, new device + cooling-off, passkey), `recovery.test.ts` (in person and liveness; no console route can reset a PIN), `pause-all.test.ts`.

#### documents — upload pipeline, forensics, statement parsing
- **Paths:** `src/modules/documents/**`, `tools/statement-generator/**`
- **Depends on:** foundation `uploads`, `reviews`, `fraud`, `objects`. Emits events consumed by `profile`.
- **Spec:** §1.4 F (incoming), F2 (security), NN-9.
- **Deliverables:**
  - pages `ROUTES.web.incomeUpload`, `incomeDocument`, `console.reviewDocument`;
  - `DocumentService`; the `documents.process` job (6 steps, §11.1); the worker pool and workers (§11.8); the heuristic `MalwareScanner`;
  - sanitizer (§11.4); forensic checks F01–F14 (§11.6);
  - parser templates `banco-andino-demo`, `billetera-altiplano-demo` (§11.9);
  - review handler `document`; template `DOC_READY`; audit actions `document.*`, `security.malware.detected`;
  - `dataRights` (documents → shred, display copies → delete);
  - the statement generator with 12 tamper kinds; seed (Rosa's 8 statements through the real pipeline).
- **`system()` allowlist:** none (the pipeline runs in jobs).
- **Acceptance:** §11.11.

#### profile — income, obligations, essentials, tiers, Banco A pull, fraud signals
- **Paths:** `src/modules/profile/**`
- **Depends on:** `documents` (`readParse`, `evidenceInfo`); events from `consent` (pull authorization) and `console` (`fraud.flag_resolved`).
- **Spec:** F2, §2.3, §1.4 K, §1.4 L, §7.15 (pull execution).
- **Deliverables:**
  - pages `ROUTES.web.profile`, `income`, `incomeBancoA`, `incomeSummary`, `debts*`, `essentials`, `business`, `savings`, `correct`;
  - the `BancoACore` mock (Juana, Mario and Pedro data; receipt verification); pull + refresh jobs; ingestion handlers (§20.5);
  - `income-summary-v1`; `ProfileService`; scoped providers `income`, `obligations`, `essentials`, `business` (exact §8.3 shapes);
  - review handler `correction`; jobs `profile.summary_recompute`, `profile.bancoa_refresh`, `profile.round_trip_scan`;
  - round-trip detection (§16.4); conflicts (§16.5); downgrade effects (§16.6);
  - the Sommos `noopSource`; template `PULL_DONE`; home card (slot 3); support panel (completeness and tiers, no amounts);
  - `dataRights` (all profile tables, transactions); seed (pulls, obligations, essentials and savings of the personas).
- **`system()` allowlist** (`profile.correction_open`): when the borrower flags a Verified value, mark the item `disputed` (the borrower may update only its own `created_by='borrower'` rows) and open the `correction` review item.
- **Acceptance:**
  - `summary-vectors.test.ts` (Juana median 13 400; Rosa median 16 750, best Jul, worst Mar);
  - `tiers.test.ts` (CHECK constraints; self-report never overrides Verified);
  - `providers.test.ts` (shapes, unconsented keys absent, tier rule for `income_summaries`);
  - `wizard.test.ts` (drafts resumable, pasanaku monthly equivalent 433.33 for Bs 100 weekly, 0 when rounds left = 0);
  - `round-trip.test.ts`, `conflicts.test.ts`, `downgrade.test.ts` (§16.8);
  - `pull.test.ts` (authorization proof sent and verified; revoke stops refresh).

#### consent — the ledger, sharing, revocation, receipts, assisted handshake
- **Paths:** `src/modules/consent/**` (audio slots in `static/audio/{es,ay}/`), `content/legal/{consent-*,auth-bancoa-pull}/**`, `docs/consent/consent-ledger.md`
- **Depends on:** `selfservice` (`ComplaintService.createFromAbuseReport`); foundation ledger functions, `notify`, `webhooks`.
- **Spec:** §1.4 D, F4, F5 (permissions), NN-1 (ledger side), NN-8, §7, §2.8 (webhook events).
- **Deliverables:**
  - pages `ROUTES.web.share*`, `pullAuthorize`, `request`, `consents`, `consent`, `consentRevoke`, `receipt`, `console.consentArchive`;
  - draft building + `draft_hash`; record building (§7.2) and calls to `consent_append_*`; receipts (Ed25519); webhook enqueue with `consent_seq`;
  - jobs `consent.expire`, `consent.integrity_audit` (A12, A13), `consent.profile_updated_debounce`, `consent.requests_expire`, `consent.archive_export` (+ its `onApplied` handler); event handler `consent.notify_request`; the children lifecycle (§7.5);
  - CS1–CS6 with alerts A07, A17, A18, A29, A30; comprehension checks; `ConsentService`, `ShareCodeService`;
  - the ASFI archive export (route + CLI); `receipt:verify`; legal texts (BORRADOR) + audio slots;
  - templates `CONSENT_*`, `DATA_ACCESSED`; home cards (slot 1 pending request, slot 2 active permissions); support panel (permissions, no values); audit actions `consent.*`;
  - `dataRights` (drafts, requests; ledger retained); seed (Juana's consent + child, the assisted request history).
- **`system()` allowlist:** none (grant and revoke run as `app_borrower`; system revocations run in jobs or through `pauseAll` / `revokeAllForDeletion`, which take the caller's system tx).
- **Acceptance:**
  - `ledger.test.ts` (chain, fork rejection, projection);
  - `grant.test.ts` (every DB check of §4.7);
  - `revoke.test.ts` (≤ 3 taps, PIN only, works on cooling-off devices, immediacy < 50 ms, children revoked);
  - `expiry.test.ts`; `children.test.ts`; `receipts.test.ts` (offline verification); `webhooks.test.ts` (order, dedupe, `borrower_request` for abuse);
  - `coercion.test.ts` (CS1–CS6); `assisted.test.ts` (all §9.6 states, targeted requests, code guessing limits);
  - `purpose.test.ts`; `archive.test.ts` (manifest signature, texts, chain proof).

#### outputs — certificate, verification page, affordability ceiling
- **Paths:** `src/modules/outputs/**`, `content/reference/ceiling-params.*`, `docs/ceiling/ceiling-v0.md`
- **Depends on:** `profile` (summary, ceiling inputs), `onboarding` (holder summary), `consent` (share codes).
- **Spec:** F3, §1.4 F (outgoing), §2.5, §1.4 L.
- **Deliverables:**
  - pages `ROUTES.web.verify*`, `ceiling`, `certificate*`;
  - the issuance pipeline (§13.4); PDF layout; the dev P12 `SignatureProvider`; QR; the share screen; the use of `public_verify_certificate` and verification logging;
  - job `outputs.certificate_expire`; `CertificateService`;
  - the integer ceiling model + `intmath.ts`; `CeilingService`; job `outputs.ceiling_recompute`; reasons (§14.6); the params file; `ceiling:replay`; the `ceiling.params_activate` `onApplied` handler;
  - scoped providers `ceiling`, `certificate`; template `CERTIFICATE_VERIFIED`; home cards (slot 4); support panel (certificate status);
  - `dataRights` (certificates → shred); seed (Juana's certificate v2 + share code; ceilings).
- **`system()` allowlist:** certificate tx 2 (`outputs.certificate_store`, §13.4); `ensureCurrent` recomputes (`outputs.ceiling_ensure_current`).
- **Acceptance:** §13.9 + §14.11.

#### lender — API v0, portal, decisions, repayments, referrals, Banco A tools
- **Paths:** `src/modules/lender/**`, `tools/lender-cli/**`, `tools/mock-bancoa/**`, `docs/lender/**`
- **Depends on:** `consent` (requests, share codes, effective consent), `outputs` (certificate PDF, ceiling); providers of `onboarding`, `profile` and `outputs` through `readSections`.
- **Spec:** §1.4 E, F6, F7, F8 (referral side), §2.8, §9.
- **Deliverables:**
  - `apiRoutes` for every `/v0` route (§8.3) with E2 declarations;
  - the `lender.open_application` handler; portal pages (every lender-owned `ROUTES.partner.*`); the applicant page (§9.4) with the suggested reason;
  - decisions + `consent_append_completed` + loans; `lender_decisions.installment_enc` holds the approved installment, or the requested one when rejecting;
  - the repayment rule (§8.14), the CSV + JWS flow with WORM storage (§9.9), job `lender.reporting_coverage` (A28);
  - the dashboard (aggregates, cells < 5 suppressed, DS 5630 neutral); exports (watermark, limits, A02);
  - lender-admin pages (users through `orgAuth`, settings requests, access-review attestation);
  - `LenderService`; alert rules A01, A23; the lender CLI and the mock receiver (§22.4–22.5); the OpenAPI document + contract test; seed (Juana's application, Mario's rejection + referral, baselines).
- **`system()` allowlist:** none (writes run as `app_lender`; the application insert runs in its event handler).
- **Acceptance:**
  - `openapi.test.ts` (every response validates);
  - `api-security.test.ts` (with the `negative` CLI cases);
  - `decision.test.ts` (≤ 1 GET + 1 POST, page ≤ 40 KB, completion semantics, idempotent replay);
  - `repayments.test.ts` (all four §8.14 conditions, corrections, 409, DS 5630 neutral);
  - `csv.test.ts` (bad signature, duplicate file, row errors);
  - `exports.test.ts` (off by default, two-person enablement, watermark);
  - `referral.test.ts` (requires the child consent); `portal-roles.test.ts` (§9.2).

#### console — staff console, access control, alerts, incidents, governance docs
- **Paths:** `src/modules/console/**`, `docs/security/{incident-response-plan,access-control-policy,pentest-scope}.md`, `docs/ops/{bcdr-blockade-runbook,orderly-exit-plan}.md`, `docs/compliance/**`, `docs/vendors/**`, `docs/governance/**`, `docs/launch-gates.md`
- **Depends on:** the support panels and review handlers of every module (through manifests); foundation `reviews`, `alerts`, `gates`, `settings`, `orgAuth`.
- **Spec:** §1.4 G, H (alerts), N, O, P; F9; F10 (back office); NN-5, NN-11, NN-12.
- **Deliverables:**
  - every console-owned `ROUTES.console.*` (§15.2);
  - the review shell + `fraud` handler; support (codes → cases, masked panels, unmask); complaints back office;
  - break-glass (+ mirror and the `console.emergency_expire` job); security-officer pages; the access review (+ job);
  - users and offboarding; lenders and API clients; gremios and signup days; change approvals; legal requests; incidents; gates UI; vendors; metrics; system page; ops mode;
  - jobs `console.alert_rules`, `console.complaint_deadlines`, `console.access_review_due`, `console.emergency_expire`, `console.metrics_rollup` (§15.11 metric definitions);
  - alert rules A03–A06, A08–A11, A13, A15, A16, A19, A21, A22, A24–A27 (A20 is inline in the gateway; A07, A17, A18, A29 and A30 are raised by consent);
  - `SupportService`; templates `COMPLAINT_UPDATE`, `LEGAL_REQUEST_NOTICE`, `INCIDENT_NOTICE`; the console-owned docs of §23.
- **`system()` allowlist:** emergency mirror writes (`console.emergency_mirror`); `signup_days` rows (`console.signup_days`); the grantee and branch reference sync of `lenders.manage` (`console.reference_sync`, §4.1). (Closing support cases on `borrower.deleted` already runs in an `app_system` event handler.)
- **Acceptance:** §15.12, `alert-rules.test.ts` (§16.8), `gates-ui.test.ts`, `incidents.test.ts` (72 h clocks, drill evidence).

#### selfservice — home, Mis datos, rights, rebuild, complaints intake, public site
- **Paths:** `src/modules/selfservice/**`, `content/legal/{terms,privacy,data-rights}/**`, `docs/privacy/dpia-draft.md`, `docs/field/**`
- **Depends on:** `consent` (`listForBorrower`, `revokeAllForDeletion`), `lender` (`getReferralContext`, `listMyApplications`), `outputs` (`CeilingService` for check-ins), `profile` (completeness), `console` (`SupportService`), and every module's `dataRights`.
- **Spec:** F5 (hub, access log, download, delete, devices, number, PIN), F8, F10 (intake), §2.6, §1.4 L (rights).
- **Deliverables:**
  - public pages (Inicio, Cómo funciona, Seguridad, Entidades, Ayuda with the scam warning, Reclamos + tracking, Legal + history);
  - `/s/inicio` (home cards), Mis datos, the access log + its JSON feed, download (`perfilalto.export.v1` JSON + PDF from all contributors), deletion (request, grace period, cancel with PIN, executor job, §10.13.3);
  - devices, number and PIN pages (platform primitives); `/s/avisos`;
  - the rebuild track (plan from `ReferralContext` + the reason maps; job `selfservice.rebuild_checkins`; reapply);
  - complaints intake (public, app, the WhatsApp hook) + `ComplaintService`; the support-code page;
  - legal texts terms, privacy, data rights (BORRADOR); templates `PHONE_CHANGED_OLD`, `REFERRAL_OFFER`, `REBUILD_CHECKIN`, `COMPLAINT_RECEIVED`, `COMPLAINT_CONFIRM`, `DELETION_SCHEDULED`, `DELETION_DONE`;
  - `dataRights` (plans, complaints text); seed (Mario's plan, one complaint); the docs (DPIA draft, field docs).
- **`system()` allowlist:** the WhatsApp inbound insert (`selfservice.whatsapp_inbound`); the immediate revocation at deletion request (`selfservice.deletion_revoke_all` → `ConsentService.revokeAllForDeletion`); self-enrollment plan creation (`selfservice.rebuild_self_enroll`; `rebuild_plans` has no borrower INSERT grant). The deletion executor itself runs as a job.
- **Acceptance:**
  - `export.test.ts` (every contributor section present; schema; step-up; single-use tokens);
  - `deletion.test.ts` (every step idempotent; the retained set exactly §10.13.3; the phone can sign up again unlinked);
  - `access-log.test.ts` (an entry visible right after the access; rendering per action);
  - `rebuild.test.ts` (3 vs 6 months; task mapping; check-in recompute);
  - `complaints-intake.test.ts` (tracking number + check code; WhatsApp confirmation after login; no echo);
  - `public-pages.test.ts` (scam warning on every page, weights, legal history).

### 24.3 Definition of done (every module)

`npm run typecheck` is clean, and `npm run test:module -- <key>` passes, including the contract suites for owned services. Static checks pass (copy lint, CSP, imports). Page-weight budgets hold for owned pages. Every owned route constant is served. `npm run setup` seeds the module's persona states. Owned docs exist. Nothing outside the owned paths changed (the orchestrator diffs the path set).

### 24.4 Phase C and Phase D

- **Phase C:** wire the real services everywhere (no fakes; boot asserts it); `test/nonneg/**` (§21.2); `test/e2e/**` (§21.3); turn the "unserved route constant" boot warning into an error; `docs/test-report.md`; fix integration defects through the owning module's paths.
- **Phase D:** security review (`docs/security/review-phase-d.md`) against §19, the threat model and §25. Each finding goes to `security_findings` and is fixed in the owning module.

---

## 25. Traceability matrix (spec §0–§3.5 → design → module → test)

Test paths: `nnXX` = `test/nonneg/nnXX-*.test.ts`; `e2e:` = `test/e2e/`; `fnd:` = `test/foundation/`; `<module>:` = `src/modules/<module>/test/`.

### 25.1 Part 1: security

| Spec | Requirement | Design | Module(s) | Test(s) |
|---|---|---|---|---|
| §0 | security gates block launch; no score; no lending | §0, §1.4, §3.6, §14.1, §21.5 | foundation, outputs | `fnd:boot-refusals`, `nn11`, `outputs:not-a-score` |
| §1.1 | security as requirement #1 | §0, §23 threat model | foundation | G03 evidence |
| §1.2 NN-1 | no data leaves without a valid consent; enforced at the gateway | §7.9–7.11, §8.2, §4.2 RLS, E1–E8 | foundation (gateway, RLS), consent, lender | **`nn01`**, `consent:revoke`, `lender:api-security` |
| NN-2 | TLS 1.2+/1.3; AES-256; field-level encryption | §5.1–5.3, §5.10, §19.2 | foundation | **`nn02`**, `fnd:tls`, `fnd:crypto-vectors` |
| NN-3 | separate DBs and keys per country × profile | §0 (item 1), §3.3 | foundation | **`nn03`**, `fnd:planes` |
| NN-4 | phishing-resistant MFA for staff and lenders; PIN + device + OTP for borrowers | §6.1, §6.2, §5.5 | foundation, onboarding, selfservice | **`nn04`**, `fnd:org-webauthn`, `onboarding:login` |
| NN-5 | least privilege, no standing access, quarterly review | §4.6, §15.1–15.7 | foundation, console | **`nn05`**, `console:breakglass`, `console:access-review` |
| NN-6 | log every access in tamper-evident storage; borrower sees it | §18, §7.3–7.4, §10.7 | foundation, selfservice | **`nn06`**, `fnd:ledger-chain`, `selfservice:access-log` |
| NN-7 | collect the minimum; raw selfies deleted; no sensitive attributes | §4.1, §4.8, §12.6, §14.8 | foundation, onboarding | **`nn07`**, `onboarding:biometric-purge` |
| NN-8 | only the borrower consents, on their own phone, with their PIN | §4.7 `consent_append_grant`, §6.1 staff marker, §7.16, §7.17 | foundation, consent | **`nn08`**, `consent:grant`, `consent:assisted` |
| NN-9 | hash at upload; write-once; never "Verified" without source check | §11.5, §11.7, §4.4.5 CHECKs, §3.4 | documents, profile, foundation | **`nn09`**, `documents:worm`, `documents:tier-rule` |
| NN-10 | no sensitive data over WhatsApp/SMS | §17 | foundation (guard), every module's templates | **`nn10`**, `fnd:notify-guard` |
| NN-11 | pen test passed, 0 open critical/high | §15.11 findings, §21.5, §23 pentest scope | console, foundation (gates) | **`nn11`**; G02 evidence |
| NN-12 | incident response ready, 72 h | §15.11 incidents, §23 IR plan | console | **`nn12`**; G06 evidence |
| §1.3 identity fraud | liveness, document check, face match, duplicates, human review | §12.2–12.5 | onboarding | `onboarding:kyc-scenarios`, `onboarding:duplicates`, `onboarding:review-two-person` |
| §1.3 account takeover | device binding, PIN, OTP on new device, cooling-off, alerts | §6.1, §4.4.2 CHECK, §17.4 `NEW_DEVICE_ALERT`, A05-b, A11, A30 | foundation, onboarding | `nn04`, `fnd:device-binding` |
| §1.3 coerced consent | own-phone confirmation, plain language, revoke, receipts, report abuse, device flags | §7.11–7.18, §10.6 | consent | `consent:coercion`, `nn08` |
| §1.3 document forgery | hash, PDF forensics, QR cross-check, tiers, source pull | §11.5–11.7, F13 | documents, profile | `documents:forensics` |
| §1.3 gaming the data | verified outweighs self-reports, round-trip detection, anomaly flags, tier downgrade | §14.2 weights, §16.4–16.6 | profile, console | `profile:round-trip`, `profile:downgrade` |
| §1.3 lender misuse | consent-bound tokens, purpose, rate limits, alerts, access reviews | §7.7, §8.2, §8.7, §8.11, §15.6 | foundation, lender, console | `nn01`, `console:alert-rules` (A01, A23) |
| §1.3 insider threat | RBAC, masking, unmask reason, emergency approval, alerts | §15.1–15.5, A04, A19, A21 | console | `nn05`, `console:unmask` |
| §1.3 central breach | network isolation, KMS, vault, WAF-lite, dependency scanning, monitoring | §3.1 (console on 127.0.0.1), §5, §19.10 | foundation | `fnd:boot-refusals`, `fnd:secrets-scan`, `npm audit` |
| §1.3 impersonation scams | scam warnings everywhere, verified WhatsApp | §10.11 footer, §17.4, §16.2 note | foundation, selfservice | `nn10`, `selfservice:public-pages` |
| §1.3 improper data demands | legal-request policy, counsel review, logging | §15.11 | console | `console:legal-requests` (in `permissions.test.ts`) |
| §1.3 loss of service | light app, SMS fallback, runbook | §3.7, §10.8–10.10, §23 BC/DR | foundation, console (doc) | `e2e:contingency-mode`, `e2e:page-weight` |
| §1.3 field device loss | MDM, no data on device | §9.11, §10.10, `docs/field/officer-device-policy.md` | lender, foundation, selfservice (doc) | `fnd:sw`, G11 evidence |
| §1.4 A | borrower login, step-up, revoke easy, in-person recovery, lockout, bot protection; org SSO + MFA, named accounts, short sessions | §6.1, §6.2 | foundation, onboarding | `nn04`, `onboarding:recovery` |
| §1.4 B | KYC, two reviewers, NIT optional, biometric retention | §12 | onboarding | §12.9 tests |
| §1.4 C | TLS, AES-256, field encryption, envelope KMS, blind index, vault, rotation | §5 | foundation | `nn02`, `nn03`, `fnd:kms-perms` |
| §1.4 D | consent record, hash chain, checkpoints, deny-by-default, immediate revocation + webhook, receipts, ASFI archive, Ley 393 pull, plain Spanish, Aymara audio | §7, §10.6, §10.12 | consent, foundation | `consent:*`, `nn01`, `nn08` |
| §1.4 E | mTLS, OAuth CC + short tokens, signed requests/webhooks, IP allowlist, rate limits, idempotency, versioning, FAPI 2.0, 10× alert, portal roles, exports off + watermark, signed repayment reports | §6.3, §8, §9 | foundation, lender | `lender:*`, `fnd:api-gateway` |
| §1.4 F | upload limits, malware scan, active-content stripping, SHA-256 + WORM, forensics, tier rule; signed certificate + QR + share-code verification | §11, §13 | documents, outputs | §11.11, §13.9 |
| §1.4 G | role table, SoD, quarterly reviews, same-day offboarding | §15.1–15.7 | console, foundation | `nn05`, `console:sod`, `console:offboarding` |
| §1.4 H | log events, WORM logs, 10 y retention, alerts, borrower access log | §16, §18 | foundation, console, selfservice | `nn06`, `console:alert-rules` |
| §1.4 I | ASVS L2/L3, API Top 10, threat model per feature, SAST/deps/secrets, SBOM, synthetic data only, patch deadlines | §19, §2.4, AS3 | foundation | `npm run check`, `fnd:static-checks` |
| §1.4 J | certified cloud, separate accounts, private networks, backups, RPO 15 min / RTO 4 h | §3.1, §3.4, §3.5 backup jobs, §23 BC/DR | foundation, console (doc) | `backup:restore-test` (G07) |
| §1.4 K | duplicates, velocity, round-trip, self-report conflicts, tier downgrade | §12.4, §16.3–16.6 | onboarding, profile | `onboarding:duplicates`, `profile:round-trip`, `profile:conflicts` |
| §1.4 L | purpose limitation, data inventory, borrower rights, no selling, no sensitive attributes, DS 5630 never penalized, ceiling reasons | §7.7, §4.1, §10.7, §10.13, §14.6, §14.8 | foundation, selfservice, outputs | `nn07`, `selfservice:export`, `selfservice:deletion`, `outputs:ds5630-neutral` |
| §1.4 M | MDM, assisted mode with borrower's own phone, market-day rules | §6.1 staff marker, §7.16, §12.1, `docs/field/**` | foundation, consent, onboarding, selfservice (docs) | `nn08`, `onboarding:own-phone`, G11 |
| §1.4 N | IR plan, 72 h, tabletops, BC/DR, blockade runbook, orderly exit | §15.11, §23 | console | `nn12`, G06, G07 |
| §1.4 O | vendor due diligence, minimum data, yearly review | `vendors` table, §23 | console | G10 |
| §1.4 P | security owner, policies, risk register, training, background checks | §6.6 flag, §23 governance docs, `ops_metric_entries` | console | tracked (non-gate) |
| §1.5 | 11 launch gates | §1.3, §21.5, §15.11 | foundation (gates), console (UI) | `npm run gates`, `nn11` |
| §1.6 | encrypt stored and transmitted data | §5 | foundation | `nn02` |
| §1.6 | robust identification and authentication, auditable | §6, §18 | foundation | `nn04`, `nn06` |
| §1.6 | logs of access, attempts, activities | §18 | foundation | `nn06` |
| §1.6 | partner APIs: mutual auth, encryption, secure development, fault tolerance | §6.3, §8, §19, §3.7 breakers | foundation, lender | `fnd:api-gateway`, `fnd:tls` |
| §1.6 | partner contracts | — (Banco A agreement, Phase 0) | — | G05 evidence |
| §1.6 | complaint channel | §10.13.2, §15.8 | selfservice, console | `console:complaints`, `selfservice:complaints-intake` |
| §1.6 | free access to own records | §10.7 | selfservice | `selfservice:export` |
| §1.6 | verify identity and legal capacity | §12, §12.7 | onboarding | `onboarding:kyc-scenarios` (minor) |
| §1.6 | risk management, internal control, external audit | §23 governance | console | tracked |
| §1.6 | data protection policies | §23 DPIA, governance | selfservice, console | G03 |
| §1.6 | UIF anti-money-laundering | §26 (counsel) | — | — |
| §1.6 | Ley 393 confidentiality | §7, §15 | consent, console | `nn01`, `nn05` |
| §1.6 | prohibited: transfer without express consent | §7.10 deny-by-default | foundation, consent | `nn01` |
| §1.6 | sandbox: controls, information flow, architecture, contingency, exit, test protocol | §23 dossier outline | console | G01 |

### 25.2 Part 2: product, and Part 3: delivery

| Spec | Requirement | Design | Module(s) | Test(s) |
|---|---|---|---|---|
| §2.1 | El Alto, Profile B; acquisition via officers, gremio, WhatsApp links | §1, §3.3, §6.1 acquisition, §12.8 | onboarding | `onboarding:signup`, `onboarding:promoter-view` |
| §2.2 | MVP scope and exclusions | §1.1–1.4 | all | §24 acceptance |
| §2.3 | three tiers on every item; self-reports never override | §4.4.5 CHECKs, §7.6, §10.4, §11.7, §14.2 | profile, documents | `profile:tiers`, `nn09` |
| §2.4 F1 | signup + identity ≤ 10 min on 3G, resumable; duplicates to review; nothing on device | §10.3, §12 | onboarding | `onboarding:f1-budget`, `onboarding:signup`, `onboarding:duplicates` |
| F2 | Banco A pull or statements; obligations; essentials; see, correct, tiers; isolated parsing; value → hash | §7.15, §10.4, §11 | profile, documents | `profile:pull`, `documents:linkage`, `documents:worker-limits` |
| F3 | certificate from verified + document-attached data, 30 days, `/verificar` with share code, logged | §13 | outputs | §13.9 |
| F4 | pick lender, see what/why/how long, PIN on own phone, receipt; assisted waiting | §7.16, §10.6, §9.6 | consent, lender | `consent:assisted`, `e2e:assisted-consent` |
| F5 | consents + revoke ≤ 3 taps, access log near real time, download JSON + PDF (step-up), correct, delete | §7.11, §10.7, §10.13.3 | consent, selfservice, profile | `e2e:revoke-three-taps`, `selfservice:export`, `selfservice:deletion` |
| F6 | officer: share code / consent → profile + certificate + ceiling → decision ≤ 2 min; risk dashboard | §9.3–9.7 | lender | `e2e:lender-decision`, `lender:decision` |
| F7 | monthly repayment reports incl. `reprogrammed_ds5630`; API or signed CSV; ≥ 95 % coverage | §8.14, §9.9, A28 | lender | `lender:repayments`, `lender:csv` |
| F8 | rejected → plan 3–6 months → reapply | §9.10, §10.13.1, §14.6 | lender, selfservice | `selfservice:rebuild`, `e2e:rebuild-track` |
| F9 | review queues; two-person rule | §15.5 | console + queue owners | `console:reviews`, `onboarding:review-two-person` |
| F10 | complaint form + WhatsApp ticket confirmed after login; tracking; ASFI deadlines; support never asks for the PIN | §10.13.2, §15.3, §15.8 | selfservice, console | `e2e:complaints`, `console:complaints` |
| §2.5 | ceiling: inputs, 2× worst scenario (blockade + inflation), outputs, reasons, transparent, not a score | §14 | outputs | §14.11 |
| §2.6 | public pages; Spanish first; light on 3G; audio; Aymara test | §10.1, §10.9–10.12 | selfservice, outputs | `selfservice:public-pages`, `e2e:page-weight` |
| §2.7 | core entities | §4.9 | foundation | `fnd:policy-matrix`, inventory test |
| §2.8 | lender API v0 endpoints + webhooks + public verify | §8.3–8.4, §13.6 | lender, foundation, outputs | `lender:openapi` |
| §2.9 | architecture; BO-B only; suggested stack | §3, §1.4 | foundation | `fnd:planes`, boot tests |
| §3.1 | phased plan | §24 | orchestrator | — |
| §3.2 | sandbox dossier (13 items) | §23 dossier outline, §22.7 demo (item 9), §21 results (item 10) | console | G01 |
| §3.3 | product and security metrics; traction gates | §15.11 metrics page | console | `console:metrics` (in `permissions.test.ts` + aggregates test) |
| §3.4 | open decisions | §26 | all | config defaults tests |
| §3.5 | business risks | §26.2 | — | — |
| App. A/B | glossary, references | §0 conventions | — | — |

---

## 26. Open decisions and risks

### 26.1 Spec §3.4 open decisions: the MVP default, and how the code keeps each one configurable

| Decision (spec §3.4) | Needed by | MVP default | How it stays configurable |
|---|---|---|---|
| Show a score? | end of Phase 1 | **No score is computed, stored or shown.** This is stricter than the spec's "internal shadow score" default (§1.4) | `FORBIDDEN_OUTWARD_WORD` static test (§20.6). A future score would be a new module with its own scope token, consent text and counsel sign-off; nothing in v0 needs to change |
| Is the ceiling bureau activity? | Phase 0 (counsel) | affordability tool, shown to the borrower and (with consent) the lender, with "Esto no es un puntaje" (§14.1) | `ceiling:derived` is an ordinary scope. If counsel says "scoring", removing it from `grantees.default_request` and the consent text hides it from lenders, and the borrower keeps `/s/techo`. Runtime setting `ceiling.lenderVisible` (default true; two-person change) |
| Hosting region | Phase 0 | dev: local machine. Production: undecided | `config.planes[].region` per plane; no code assumes a region; each country is its own plane (§3.3) |
| Retention periods | Phase 0 | selfies 90 d; documents for the life of the account (lock 10 y); consents and logs 10 y; complaints 5 y; backups 35 d (§4.8) | one source, `src/platform/config/retention.ts`; legal hold overrides; jobs read it at run time |
| Bureau path (Infocred / Infocenter / own license) | before sharing across lenders | no cross-lender sharing; exactly one grantee enabled | the data model supports N grantees (`grantees`, per-lender consents); enabling a second lender = new grantee row + consent text + counsel approval |
| Banco A terms | Phase 0 | not coded (commercial) | lender-specific toggles in `orgs.settings` (exports, officer scope, reporting); pricing is outside the system |
| Sommos | Phase 1 | not connected | `PasanakuDataSource` seam (`noopSource`); pasanaku stays `self_reported` |
| KYC vendor | Phase 0 | deterministic mock | `KycVendor` adapter, `KYC_PROVIDER` config, thresholds in `kyc.thresholds`; `pilot` refuses the mock |
| Digital signature (AGETIC vs private certifier) | Phase 1 | dev PKCS#12, visibly "NO CERTIFICADA" | `SignatureProvider` + `SIGNER=dev_p12\|agetic\|private_certifier`; `certified` flag on every surface; `pilot` refuses the dev signer |
| Aymara support | Phase 2 (after gremio tests) | audio only, keyed to text versions (§10.12) | `audio_ay_ref` per legal-text version; the i18n layer is keyed by locale, so a full `ay` interface is a content addition |
| Ceiling parameters ("2× worst", blockade calibration) | Phase 1 (Banco A risk team) | placeholder set `bo-b-2026-10-01` (k = 2, 55 days at 55 %, inflation 6 %) | immutable versioned rows; two-person activation; `approved_ref` required for `pilot`; replay keeps old results reproducible (§14.3, §14.7) |
| AML (UIF) scope | Phase 0 (counsel) | no AML features | identity data already verified; if required, a new reporting module consumes events. Nothing in v0 blocks it |

**Other configurable defaults**, all marked "confirm with counsel or Banco A" in the config file:
- complaint deadlines (AS9);
- consent duration `consent.defaultDays = 30` (CHECK ≤ 90);
- certificate validity 30 d;
- the 24 h new-device cooling-off;
- lockout ladder thresholds;
- `kyc.acceptExpiredDays = 0`;
- `officer_scope = branch`;
- exports off;
- contingency-mode OTP timings (§3.7);
- every alert threshold (§16.2).

Each is a runtime setting with a two-person change, or a config value checked at boot.

### 26.2 Spec §3.5 business risks → what the design does about them

| Risk | Design response |
|---|---|
| Banco A builds this in-house (altoke already sees QR data) | Value outside Banco A's own data: statements from other banks and wallets (§11), self-reported obligations with tiers, the repayment network, and neutral N-lender support. The open API and the export format make Perfil Alto the shared standard, not a Banco A feature |
| Regulatory delays | Everything the sandbox dossier needs is generated or templated (§23); gates make readiness visible (§21.5); synthetic-only operation until approval |
| New protests or blockades | 3G-first pages, resumable flows, SMS fallback, contingency mode, shock periods that never penalize borrowers (§3.7, §10.8–10.10, §14.8), the blockade runbook |
| Low trust or low comprehension | Plain Spanish with icons and audio, borrower-only confirmation, 3-tap revoke, receipts, a visible access log, comprehension checks for G04 (§7.18, §10.11–10.12) |
| Competition (Sommos, bureaus with alternative data) | The Sommos seam (partner rather than build); a consent ledger and verification format that others can adopt |

### 26.3 Technical risks and residual concerns of this design

| Risk | Impact | Mitigation / decision |
|---|---|---|
| PGlite is a single connection, so every transaction serializes | throughput ceiling; one slow transaction stalls all | no I/O inside transactions, 2 s watchdog (§2.4); pilot-scale volumes are small; the `Db` adapter swaps to node-postgres (AS2) |
| Same-day ledger window before the daily checkpoint (superuser can rewrite today) | tamper detection is delayed ≤ 24 h | WORM segments, an external witness, hourly self-checks; production: no superuser credential + S3 Object Lock (§18.3). Could move to hourly checkpoints if counsel or ASFI prefer |
| `LocalKms` is not an HSM | key theft from the dev machine | dev only; `pilot` refuses it (§5.11) |
| `worker_threads` is weaker isolation than a separate process | a parser exploit could reach process memory | resource limits, empty env, no handles, output schema validation; production moves parsing to an isolated service (§11.8) |
| Heuristic malware scanner and mock KYC | detection quality is not production-grade | both behind adapters; `pilot` refuses the mocks (§3.6) |
| Web Speech voices may be missing on low-end Android | the audio button does nothing | falls back to pre-recorded `.opus`, or the button is hidden (§10.12); field-tested in G04 |
| `__Host-` and `Secure` cookies on `http://localhost` rely on browser localhost handling | dev-only login issues on some browsers | Chrome/Edge supported; `npm run dev:https` as the alternative (AS11) |
| Verification lock as a DoS (10 bad codes per hour) | a leaked certificate number can block verifications for 1 h | accepted, monitored on the metrics page (§13.6); the lock never affects lender lookups |
| Clearing cookies removes the device binding | the borrower goes through the new-device flow and the 24 h cooling-off | intended security behavior; the copy explains it ("Por tu seguridad, desde este teléfono nuevo…") |
| WhatsApp template approval lead times | notifications delayed at launch | templates fixed early (§17.4); SMS fallback; in-app copies always available |
| The 10-minute signup target depends on the vendor's latency on 3G | F1 "done when" at risk | async vendor call with "te avisaremos", resumable steps, the budget test (§12.9) |

## 27. Phase B MVP scope: lender underwriting and the credit memo (owner decision, 2026-12-23)

Sections 0–26 remain the full design. This section is the **scope actually built** in Phase B: the smallest slice of the
design that carries the core story, re-centered on the lender's credit analysis. It overrides §24.2 for what is built;
everything not listed here stays designed and unbuilt (the README's "Status / what's next" lists it).

### 27.1 The story

1. **Merchant profile** (minimal): Juana logs in (onboarding, §6.1) and sees her profile: 12 months of QR sales pulled
   from Banco A (verified), business costs, household expenses, debts, savings and business assets (self-reported).
2. **Consent with PIN** (§7, minimal): she shares her profile with Banco A for a loan evaluation: scopes screen →
   PIN + code (step-up) → ledger record, signed receipt, `consent.granted`. She can revoke with her PIN (≤ 3 taps).
3. **Underwriting** (new, lender portal): the application appears in Ana's inbox. The applicant page reads the
   consented sections (every read logged, E3/E6) and the **underwriting dashboard** builds the financial statements,
   the ratios against the lender's policy thresholds, the proposed terms and a stress test.
4. **PDF credit memo** (new, the centerpiece): "Descargar informe de crédito" renders a multi-page memo with the 5 Cs,
   the financial spread, the ratio table, proposed terms, the stress test, collateral, a recommendation and a final page
   with the consent record and the access log of this application.
5. **Access log** (§18.5): Juana's "Quién vio mis datos" shows every portal view and the memo download.

**Regulatory framing (pending counsel).** The spec's rule stays: Perfil Alto never computes, shows or sells a credit
score (credit-bureau activity in Bolivia). The underwriting dashboard and the memo are the **lender's own internal
assessment of its own applicant**, computed in the lender's portal from data the borrower consented to share with that
lender, shown only to that lender's authorized users, never returned to other lenders, never stored as a reusable
attribute of the borrower. Whether this framing holds under ASFI rules is marked **pending counsel**.

### 27.2 Module scope

| Module | Built (MVP) | Postponed (designed, not built) |
|---|---|---|
| onboarding | login pages, IdentityService, `identity` provider, persona seed (done) | signup, KYC capture, duplicates, recovery, promoter view |
| profile | ProfileService (income summary), providers `income`, `obligations`, `essentials`, `business` (+ assets), read-only "Mi perfil" page, persona seed (12 months for Juana, Mario, Pedro) | profile wizard and edits, corrections, round-trip and conflict detection, tier downgrade, statements |
| consent | share with Banco A (borrower-initiated), step-up, ledger grant + receipt, `consent.granted`, Mis permisos list + revoke with PIN, ConsentService (read methods) | assisted/remote requests, share codes, children, coercion signals, expiry jobs, ASFI archive |
| lender | inbox, applicant page, **underwriting engine + dashboard**, **PDF credit memo**, decision record, policy thresholds, seed (a prior Banco A loan with repayment history for Juana); dev-only "entrar como" in devtools | API v0 routes beyond the gateway, repayments upload, referrals, pilot dashboard, exports, lender CLI |
| selfservice | `/s/inicio`, Mis datos hub, access log page (+ JSON feed) | public site pages, download, deletion, rebuild track, complaints |
| documents, outputs, console | — (stubs) | everything (the memo's proposed terms replace the ceiling in this MVP) |

### 27.3 Underwriting engine (`src/modules/lender/underwriting/`, pure functions, integer centavos)

Inputs: the scoped sections the consent covers (income months, obligations, essentials, business + assets), the
lender's own repayment history for the borrower (`loans`, `repayment_reports`), the requested terms, the policy.
Every output carries the list of assumptions it used (printed on the dashboard and in the memo).

- **Income statement (monthly, last 6–12 months):** sales = QR sales (verified) + other sales (self-reported, shown
  separately); cost of sales and operating costs = max(declared business costs, typical cost ratio of the business type
  × sales) (assumption table per business type); **net business income** = sales − costs. Shock months (§14.8) are
  flagged and excluded from the "normal month" figures, never hidden.
- **Cash-flow statement (monthly):** net business income − household expenses (declared, floored at the benchmark p10)
  − existing debt service (monthly equivalent of every obligation, formal and informal) = free cash flow before the new
  loan; − proposed installment = net cash flow.
- **Balance sheet (as of today, simple):** assets = savings + inventory + equipment + vehicle (self-reported values);
  liabilities = outstanding balances of the declared debts (monthly equivalent × remaining months; assumption);
  equity = assets − liabilities.
- **Ratios:** DSCR = (net business income − household) / (existing debt service + proposed installment), on the normal
  month; debt-to-income = total debt service / sales; revenue volatility = coefficient of variation of monthly sales
  (excluding shock months); seasonality = best and worst month vs the mean; payment history = this lender's prior loans
  (share on time, worst days late, months reported).
- **Policy thresholds** (`config.modules.lender.policy`, versioned, shown with every ratio): minimum DSCR 1.25,
  maximum DTI 40 %, maximum CV 0.35, minimum stressed DSCR 1.00, minimum 6 months of sales, maximum tenor 36 months.
- **Proposed terms:** amount, tenor and annual rate from the officer (defaults from the application) → French-annuity
  installment; the maximum installment that keeps DSCR at the policy minimum, and its amount.
- **Stress test:** sales −20 % (costs that scale with sales scale too) → stressed DSCR and free cash flow.
- **Recommendation** (rules over the thresholds, the decision stays with the credit committee): all pass ⇒ approve as
  proposed; only the stress test fails or DSCR is short ⇒ approve a reduced amount (the computed maximum); missing
  months, DTI or payment history fail ⇒ decline or request more information, with the failing items listed.

### 27.4 Dashboard and memo

- **Dashboard** (`/p/clientes/:applicationId`, loan_officer of the branch or risk_manager): identity, the three
  statements, a ratio table with pass/fail against each threshold, the terms form (GET recomputes, nothing stored),
  stress test, recommendation, and the "Descargar informe de crédito" button. Each view records
  `lender.portal.applicant.view` before reading (§7.10).
- **Credit memo** (`GET /p/clientes/:applicationId/informe.pdf`: a new lender-owned constant `ROUTES.partner.applicantMemo`
  added to `routes.ts`; contracts are frozen after Phase A, so this is a recorded deviation): **pdf-lib 1.17.1** (already pinned in §22.1, pure JS, no install scripts, standard Helvetica,
  WinAnsi; no new dependency). Pages: (1) cover and summary with recommendation; (2) the 5 Cs; (3) financial spread
  (income statement, cash flow, balance sheet) with assumptions; (4) ratios vs policy, proposed terms, stress test,
  collateral; (5) consent record (ledger seq, record hash, receipt code, scopes, purpose, dates) and the access log of
  this application. Every page: "SINTÉTICO · Evaluación interna de la entidad · No es un puntaje". The download records
  `lender.memo.download` (visible to the borrower) before reading; the memo is generated on request and not stored.
- **Access log page of the memo:** the lender role cannot read `audit_events` (§4.6). One app_system label is added to
  `SYSTEM_TX_ALLOWLIST.lender` (`lender.memo_access_log`, a recorded deviation): it reads only the access events of
  this consent whose actor organization is this lender.
- **Memo language:** English (§27.6). The dashboard stays in Spanish like the rest of the portal.

### 27.5 Portfolio view (built 2026-12-23)

`/p/panel` shows ~50 synthetic merchants of Banco A's own book (deterministic generator, synthetic),
grouped into internal risk tiers by DSCR band, with expected loss = PD × LGD × EAD per tier (assumed PD/LGD, printed). Implementation: `src/modules/lender/portfolio/`
(generated in memory with a fixed seed, each merchant run through the underwriting engine; no database rows, no data access).
Internal to the lender; no tier is ever shown to the borrower or to another lender.

### 27.6 Owner decisions and demo notes

- Memo language: **English** (decided by the owner 2026-12-23). The borrower UI and the portal are Spanish by default
  and have an English display mode since 2026-12-25 (§27.7).
- The demo needs the dev clock advanced 24 h after Juana logs in on a new browser (new-device cooling-off, §6.1).

### 27.7 Display language: Spanish and English (owner decision, 2026-12-25)

The product language is Spanish (Bolivian borrowers and loan officers). The owner presents the MVP to English-speaking
readers, so every page has an **ES / EN switch** in the header.

- **Resolution:** the cookie `__Host-pa_lang` (set by the switch, 400 days) > the browser's `Accept-Language` (first
  supported tag by q) > Spanish. `GET ?lang=es|en` stores the choice and redirects (303) to the same URL without the
  parameter, so route query schemas stay strict. The switch link is relative (`?lang=en` plus the current query), so a
  403 and a 404 page stay byte-identical (§19.7). Web and partner listeners only; the API and devtools are unchanged.
- **Mechanism:** `languageMiddleware` runs each request inside an AsyncLocalStorage (`src/platform/i18n/lang.ts`). Copy
  objects made with `localized(COPY_ES, COPY_EN)` read the request's side on every property access, also through
  module-level references to nested objects. Each module keeps `copy.es.ts` (the source, linted) and adds `copy.en.ts`
  (same keys, enforced by the `Twin<>` type and a test); pages import `COPY` from `copy.ts`. Shared vocabulary and
  formats: `src/platform/i18n/index.ts` (English money `Bs 1,250.50`, dates `12 Oct 2026`, months `May 2026`).
- **Stays Spanish whatever the request language:** WhatsApp and SMS texts, the consent legal text (shown in Spanish
  with a note), every stored text (ledger purpose, step-up summary, audit rows), the devtools and the console. A stored
  Spanish text with a registered English display (`registerStoredText`, e.g. the step-up summary and access-log
  templates) is shown in English by `storedText()`. The credit memo is always English.
- Pending: a translated consent legal text needs counsel (pending counsel); until then the binding text is Spanish.

