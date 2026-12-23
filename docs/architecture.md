# Perfil Alto — architecture (MVP, El Alto pilot)

Engineering document (English). Normative detail: `docs/DESIGN.md` §2–§3. Synthetic data only until the launch gates
are approved (`npm run gates`). Sandbox dossier item 4 (information flows) is the diagram in §4 below.

## 1. Shape of the system

One Node 24 process (`src/main.ts`) runs every listener, the job scheduler and the document worker pool, because PGlite
(PostgreSQL 18 in-process) opens a data directory from one process only (`var/data/platform.lock` enforces it).

| Listener | Bind | Protocol | Serves |
|---|---|---|---|
| `web` :3000 | 0.0.0.0 | HTTP in dev, HTTPS + HSTS in staging/pilot (plain HTTP :80 only redirects) | public site, borrower app `/s/…`, short links `/r/…`, `/verificar…`, uploads, PWA, `/.well-known/perfilalto-*` |
| `partner` :3100 | 0.0.0.0 | same | lender portal `/p/…`, gremio promoter `/g/…`, org login, invites |
| `console` :3200 | **127.0.0.1** | same | staff console `/c/…` (production: VPN + MDM) |
| `api` :8443 | 0.0.0.0 | **HTTPS + mTLS always** | `/oauth/token`, `/v0/…`, JWKS and AS metadata |
| `devtools` :3900 | 127.0.0.1, `LAUNCH_MODE=dev` only | HTTP | outbox, clock, personas, KYC scenarios, webhooks, run-job buttons, `/m/<key>/…` |

`PORT_OFFSET` shifts every port; parallel agents use `VAR_DIR=var/agents/<key> PORT_OFFSET=10×n`.

## 2. Boot (§3.6)

1. `loadConfig` — `LAUNCH_MODE` ∈ dev/staging/pilot; refuses key material in env/config, vault or data inside the source tree,
   invalid planes, pilot with LocalKms / mocks / devtools / the dev signer / the test Argon2 profile (exit 78).
2. Vault → one `LocalKms` per enabled plane + control (permission-checked, distinct fingerprints).
3. One PGlite per plane → migrations (checksums; module escape-hatch lint) → object store per plane → system DEKs.
4. `createPlatform` (`src/platform/assembly/createPlatform.tsx`): reference + legal content, the edge (listeners, notify,
   borrower/org auth, API gateway, webhooks), the shared engines (alerts, settings, reference, legal, reviews, fraud, gates,
   uploads, lender access, data rights), one `ModuleContext` per module (events bound to the module as producer,
   `platform.system()` bound to its allowlist), the service registry (real factories; fakes only in tests), the scheduler with
   every job and one event dispatcher per data plane; mounts every route; validates every manifest contribution.
5. Pilot only: `gates.evaluate()` (NO-GO table + exit 78), unapproved legal texts / ceiling parameters, synthetic rows,
   release manifest (signature, file hashes, built by an active engineer).
6. Listeners → scheduler (first pass = cron catch-up). The boot warning lists route constants nobody serves yet.

## 3. Modules and the foundation

```
src/contracts/   frozen interfaces: module manifest, http contexts, platform services, cross-module services, events,
                 vocab, routes, errors, personas, adapters, fakes/ (tests only)
src/platform/    foundation runtime (config, crypto, kms, db, ledger, audit, objects, jobs, events, notify, webhooks, http,
                 security, auth, uploads, reviews, alerts, gates, settings, legal, reference, lender-access, ui, pwa,
                 devtools, assembly)
src/modules/<key>/  onboarding, documents, profile, consent, outputs, lender, console, selfservice — each contributes a
                 ModuleManifest (routes per listener, API routes, services, jobs, event handlers, review handlers,
                 scoped-data providers, home cards, support panels, templates, audit actions, alert rules, gate checks,
                 data-rights contributor, seed hook, devtools)
```

Modules never import each other: they call `ctx.services.<name>` (contracts in `src/contracts/services.ts`, one owner each),
emit and consume domain events (transactional outbox `domain_events`), and link through `ROUTES` constants. The registry
(`src/modules/registry.ts`) lists the 8 manifests in `MODULE_KEYS` order and never changes in Phase B.

## 4. Information flows (sandbox dossier item 4)

```
 Borrower phone ──HTTP(S)──► web ──────┐                                   ┌─► control DB (org users, api clients, gates, alerts,
 Officer tablet ──HTTP(S)──► partner ──┤  Hono app per listener            │     settings, control audit chain) — no borrower data
 Staff (VPN) ──────HTTP────► console ──┤  middleware chain (§19.1)         │
 Banco A ─────────mTLS────► api ──────┤  → module routes / API routes     │
                                       └─► services ──withRole(claims)─────┼─► BO-B DB (ALL borrower data, consent ledger,
                                            │                              │     BO-B audit chain; RLS deny-by-default)
                                            ├─► LocalKms(control) / LocalKms(BO-B)  var/vault/<plane>/
                                            ├─► ObjectStore(BO-B)  var/data/bo-b/objects/<bucket>/  (AES-256-GCM per object)
                                            ├─► worker_threads (scan, forensics, parse) — bytes in, JSON out, no DB
                                            └─► outboxes ─► messaging provider (WhatsApp → SMS)  │  webhooks ─mTLS+RFC 9421─► Banco A
```

- **Borrower data** lives only in the data plane of its country × profile (`BO-B`), encrypted per field under the borrower's
  DEK (`ENC(b)`), and is decrypted only under the caller's database role: RLS hands the wrapped DEK to `app_lender` only for
  consented borrowers and to `app_staff` only for assigned ones (crypto-enforced deny-by-default).
- **Lender reads** need an effective consent (read on every call), an access event recorded *before* the read, a purpose and a
  scope intersection; the borrower sees each read in "Quién vio mis datos".
- **Messages** carry only a notice and a link to a logged-in page (NN-10); the guard blocks anything else at enqueue time.
- **Outbound calls** are only the messaging provider, the KYC vendor, Banco A core and the approved webhook URLs, each behind
  a timeout and a circuit breaker; no user-supplied URL is ever fetched.

## 5. Data planes (NN-3)

Each plane (`BO-B` today; `BO-A` test-only) has its own database, object root, vault (KEK, HMAC keys, PIN pepper, Ed25519
ledger and webhook keys), audit chain, consent ledger and checkpoints. Ciphertext AAD includes the plane id; key ids are
prefixed by the plane. The plane is chosen by deployment config (`WEB_PLANE`), never by user input. The control plane holds
org identities and platform state and no borrower personal column.

## 6. Background work (§3.5)

The in-process scheduler keys every run in `job_runs(job, run_key)` (pollers excepted), runs cron in La Paz time, retries
with backoff and raises A15 at the third failure. Foundation jobs: `events.dispatch`, `notify.dispatch`, `webhooks.dispatch`,
`cleanup.ephemeral`, `ledger.checkpoint`, `audit.archive`, `backup.snapshot`, `backup.restore_test`, `keys.rotation_check`,
`auth.offboard_sync`. Modules add theirs through the manifest.

## 7. Tamper evidence (§18.3)

Audit events and consent records are hash-chained per plane (`chain_link_check`), checkpointed daily with the plane's
Ed25519 ledger key, published at `/.well-known/perfilalto-checkpoints/<plane>/<ledger>/<date>.json` (hashes only), archived
as WORM JSONL segments, and verified by `npm run audit:verify` (nine checks; `--demo-tamper` shows a detection).

## 8. Where to go next

- How to run, test and extend: `README.md`, `docs/CONVENTIONS.md`.
- Keys: `docs/security/key-management.md`. Threats: `docs/security/threat-model.md`. ASVS: `docs/security/asvs-mapping.md`.
- Every column, bucket and retention value: `docs/privacy/data-inventory.md` (generated by `npm run docs:inventory`).
