# Perfil Credit Bolivia: consent-based credit underwriting for micro-merchants (MVP)

*The app's screens use the working name **Perfil Alto**.*

**Español:** [README.es.md](README.es.md) · **Online demo:** [flushroyale.github.io/perfil-alto-mvp](https://flushroyale.github.io/perfil-alto-mvp/) (a clickable static snapshot of the real pages, in English and Spanish)

> **Synthetic data only. Not a launched product.** An MVP built to show how a lender could underwrite informal
> micro-merchants in El Alto, Bolivia, from data the merchant chooses to share, with every access logged and shown back
> to them. Regulatory points are **pending counsel**.

<p align="center"><img src="docs/images/memo-page-1.png" width="420" alt="Credit memorandum, page 1"> <img src="docs/images/memo-page-3.png" width="420" alt="Credit memorandum, financial spread"></p>

![Demo: borrower shares with a PIN, the lender's dashboard and credit memo, the borrower's access log](docs/images/demo.gif)

## The problem

El Alto's market vendors sell thousands of bolivianos a month, much of it collected by QR, but they have no payslips
and no financial statements. Loan officers end up visiting stalls with a notebook, and the usual alternative,
scraping a phone or buying a bureau score, takes data the merchant never chose to share. Perfil Alto turns the
merchant's own records into a profile that they share **with one lender, for one application, for 30 days**,
confirmed with their PIN. The lender gets what it needs to underwrite: cash flow, debts and history, presented as a
credit memo its committee can read.

## What it does (the demo story)

1. **Merchant profile.** Juana runs a prepared-food stall. Her profile holds 12 months of QR sales verified by Banco A
   (May–June 2026 blockade months flagged, never hidden), her declared business costs, household expenses, debts and
   business assets. Every value carries its source tier: *Verificado / Verified* or *Declarado por ti / Self-reported*.
2. **Consent with a PIN.** She picks what to share with Banco A and confirms with her PIN plus a one-time code on her own
   phone. The consent goes into a hash-chained ledger and she gets an Ed25519-signed receipt. She can revoke with the
   PIN alone, and from then on the lender's page returns 404.
3. **Underwriting dashboard** (lender portal). Opening the application is logged *before* any data is read. The engine
   builds a monthly income statement and cash flow, a simple balance sheet, **DSCR, debt-to-income, revenue volatility
   (CV), seasonality, a sales −20% stress test, collateral coverage and payment history**, each checked against the
   lender's policy thresholds. It ends with a recommendation and a suggested reason code; the decision stays with the
   credit committee.
4. **PDF credit memo** ("Download credit memo"): five pages in English covering the summary and recommendation,
   **the 5 Cs**, the financial spread with every assumption written out, ratios against policy with terms, stress test and
   collateral, and a final page with **the consent record and the access log** of the application.
5. **Access log.** Juana sees each view and the memo download in "Quién vio mis datos" ("Who saw my data"), in near real time.
6. **Portfolio view** (risk manager, `/p/panel`): a *simulated* book of 50 synthetic loans, each run through the same
   engine, grouped into internal risk tiers by DSCR, with expected loss = PD × LGD × EAD under printed assumptions
   (2.8% of exposure in the sample). It is internal to the lender and never shown to borrowers.

| Synthetic applicant | Tool's recommendation | Why |
|---|---|---|
| Juana, prepared food, 8 years | **Approve** Bs 10,000 / 12 months / 18% (installment Bs 916.80) | DSCR 1.98 (≥ 1.25), stressed DSCR 1.25 (≥ 1.00), DTI 12.3%, CV 0.047, 12/12 on time with Banco A |
| Juana asking Bs 20,000 | **Approve a reduced amount**: Bs 14,500 | Stressed DSCR 0.80 < 1.00; capacity computed at the policy minimums |
| Mario, fruit and vegetables | **Decline** (REJ_CAPACITY) | Household costs exceed what the business leaves after costs |
| Pedro, grocery store | **Request information** | Household expenses not declared, so capacity cannot be assessed |

**No credit score.** The memo is the lender's **own internal assessment of its own applicant**, computed in its portal
from data the applicant consented to share. It is shown only to that lender's authorized staff and never returned to
other lenders. Savings are never shared at all. (Pending counsel: ASFI framing.)

<p align="center"><img src="docs/images/lender-dashboard-ratios.jpg" width="430" alt="Ratios against policy"> <img src="docs/images/borrower-access-log.jpg" width="430" alt="Borrower access log"></p>
<p align="center"><img src="docs/images/lender-portfolio-panel.jpg" width="700" alt="Simulated portfolio: risk tiers and expected loss"></p>

## Architecture

```
 borrower phone ──► web  :3000  (Hono JSX, server-rendered, works without JS, PWA)        ┐
 lender staff   ──► partner :3100 (portal: inbox, underwriting dashboard, credit memo)    │  one Node 24 process,
 Perfil Alto    ──► console :3200 (127.0.0.1)                                             │  TypeScript strict,
 Banco A core   ──► api :8443  (mTLS, RFC 9421 signed requests, consent-bound tokens)     │  8 modules behind
 developer      ──► devtools :3900 (dev only: message outbox, app clock, personas)        ┘  frozen contracts
                         │
        PGlite = PostgreSQL 18 in-process (WASM): row-level security on every table,
        hash-chained audit + consent ledgers, per-plane keys (AES-256-GCM, per-borrower data keys)
```

- **Modules** (`src/modules/`): `onboarding` (login, identity), `profile` (income summary, data blocks), `consent`
  (share, receipts, revoke), `lender` (portal, underwriting engine, credit memo), `selfservice` (home, access log).
  Modules never import each other; they meet through `src/contracts/` (services, events, routes, scoped-data providers).
- **Underwriting engine** (`src/modules/lender/underwriting/`): pure functions, integer centavos, ratios in milli or
  basis points, deterministic. Thresholds live in `policy.ts`; every analysis carries the assumptions it used.
- **Credit memo** (`src/modules/lender/memo/`): pdf-lib (pure JS, already pinned), generated on request, never stored.

## Security and privacy choices

- **Consent you can't fake or skip.** The database grants consent only to the borrower's own role, and only with a
  completed PIN + one-time-code step-up bound to the SHA-256 of exactly what was shown. Changing one checkbox changes the
  hash, so an old confirmation can't be reused. A phone new to the account waits 24 h before it can consent; staff
  devices never can.
- **Read only what was consented, only after logging it.** Lender reads go through row-level security: a row is visible
  only if the consent covers its *type and tier* (`income:verified` never exposes self-reported months) **and** the same
  transaction already wrote the access event. Logging can't be skipped.
- **Tamper-evident.** Consent and audit entries are hash-chained with signed daily checkpoints (`npm run audit:verify`
  detects a tampered row); consent receipts are Ed25519-signed.
- **Encryption and erasure.** Personal fields are sealed with AES-256-GCM under a per-borrower key (crypto-shredding on
  deletion), with blind indexes for lookups. Separate key planes per country/profile.
- **Web baseline.** Strict CSP with nonces and Trusted Types (no inline script), `__Host-` cookies, CSRF tokens plus
  Origin / Sec-Fetch-Site checks, rate limits, a uniform 404 for anything not authorized.
- **Bugs found and fixed during the build** (each with a regression test): real-browser form posts rejected by CSRF under
  `Referrer-Policy: no-referrer` (#9), passkey enrollment failing for ~3% of credential ids (#5), webhook delivery over
  IPv6 `localhost` (be2856a).

## Run the demo (≈ 5 minutes)

The interface is **Spanish by default** (the real market) with an **ES / EN switch** in the header of every page; a
browser set to English opens in English. The screenshots above are the English mode; the Spanish ones are in
[README.es.md](README.es.md). Labels below are given as *Spanish / English*. The WhatsApp texts and the
consent legal text stay in Spanish; the credit memo is always English.

macOS or Linux with **Node 24 and npm 11** (`.nvmrc`; e.g. `nvm install`). No Docker and no Postgres to install: PGlite
runs PostgreSQL 18 inside the process.

```sh
nvm use               # or: export PATH=$PWD/.tools/node/bin:$PATH  (the maintainer's project-local runtime, not in git)
npm ci
npm run setup        # dev keys, dev certificates, database, synthetic personas
npm run dev          # web :3000 · portal :3100 · devtools :3900
```

1. **Borrower.** Open http://localhost:3000/entrar, phone `70000001` (Juana), copy the code from
   http://localhost:3900/outbox, enter the dev PIN from `src/contracts/personas.ts`.
2. **New-phone safety wait.** The home page says this phone can share from tomorrow. In devtools → *Reloj*, click
   *Adelantar 24h*, then log in again (known phone: PIN only).
3. **Share.** *Compartir / Share* → review → *Confirmar con mi PIN / Confirm with my PIN* → PIN and code →
   *Compartir ahora / Share now* → receipt.
4. **Lender.** http://localhost:3900/m/lender/entrar → *Entrar como Ana P.* (dev-only sign-in; real staff use passkeys)
   → open the newest application → the dashboard → *Descargar informe de crédito / Download credit memo*. Try
   `?monto=20000` in the terms form.
5. **Back to the borrower.** *Mis datos / My data* → *Quién vio mis datos / Who saw my data* shows Ana's view and the
   download. Revoke in *Mis permisos / My permissions* with the PIN, and the lender's page turns into a 404.
6. **Portfolio.** Sign in as *Raúl R.* (risk manager) at `/m/lender/entrar` and open *Panel / Portfolio*.

## Testing

`npm test` runs the typecheck plus **565 tests** (in-memory PostgreSQL, fake clock, no network): golden vectors for the
underwriting engine worked out by hand, the whole story end to end over HTTP (share with PIN + code → dashboard →
memo text checked page by page → borrower's access log, also in English), row-level-security probes, ledger verification, CSRF, CSP and
the foundation suites. `npm run check` adds static checks (no inline scripts, tagged SQL only, module boundaries,
Spanish copy rules), a secrets scan and a reviewed dependency audit; it passes (no high/critical advisory, none excepted).
Two moderate hono advisories remain until their fixes meet the two-week dependency-age rule.

## Status / what's next

**Built (MVP, synthetic data):** the five modules above, the underwriting engine and dashboard, the credit memo, the
simulated portfolio view, and the
Phase A foundation (auth, consent ledger, audit, encryption, mTLS lender API gateway, jobs, notifications).

**Not built yet (designed in `docs/DESIGN.md`):** recording the lender's decision (it must close the consent with a
ledger record), signup and the identity check with photos, statement uploads and forensics, the income certificate and
`/verificar`, the staff console, assisted consent requests, data export and account deletion, the lender API endpoints
beyond the gateway. (Some portal menu links, such as payment reports, lead to these unbuilt pages.)

**Honest limits:** every person, number and institution record is synthetic; "Banco A" is a fictional lender. Legal and regulatory points (consent texts,
the no-score framing, ASFI rules) are **pending counsel**. Not security-audited; not deployed.

---

# Developer guide

- Product spec: `MVP_Website_Spec_El_Alto_Pilot.md` · technical design (source of truth): `docs/DESIGN.md` (§27 = the
  MVP scope actually built) · progress notes: `docs/progress/`
- Architecture: `docs/architecture.md` · coding and agent conventions: `docs/CONVENTIONS.md`
- Security: `docs/security/{key-management,threat-model,asvs-mapping}.md` · data inventory: `docs/privacy/data-inventory.md`

## Requirements

macOS or Linux with Node 24 + npm 11 (`.nvmrc`). The maintainer keeps a project-local runtime in `.tools/` (git-ignored);
with it, every command below assumes:

```sh
export PATH=$PWD/.tools/node/bin:$PATH
npm ci            # the only install command (exact pinned versions, install scripts off)
```

## Run it

```sh
npm run setup     # dev vault (var/vault), dev CA + certificates (var/certs), migrations, reference content, seed; prints URLs + invite links
npm run dev       # every listener + the scheduler (tsx watch); Ctrl-C stops it cleanly
```

| Listener | URL | What |
|---|---|---|
| web | http://localhost:3000 | public site, borrower app `/s/…`, `/verificar`, PWA (`/offline`, `/sw.js`, `/manifest.webmanifest`) |
| partner | http://localhost:3100 | lender portal `/p/…`, gremio promoters `/g/…`, org login `/entrar`, invites `/invitacion/…` |
| console | http://localhost:3200 (127.0.0.1 only) | staff console `/c/…` |
| api | https://localhost:8443 (mTLS) | lender API `/oauth/token`, `/v0/…`, `/.well-known/jwks.json` |
| devtools | http://localhost:3900 (dev only) | message outbox, app clock, personas + invite links, KYC scenarios, webhooks, "run now" for jobs |

- **Org users** (Ana, Raúl, Lucía, Marta, Revisor 1/2, Sofía, Iván, Sara, Teo, Clara, Pablo, Félix) are seeded *invited*:
  open the invite links printed by `npm run setup` (also on devtools `/personas`) to enroll a passkey (Touch ID, a phone or
  a security key). There is no password or SMS login for org users.
- **Borrower personas** (Juana, Rosa, …) and their PIN are in `src/contracts/personas.ts` (dev only). A browser logs in as a
  persona through the new-phone flow (code from devtools `/outbox`), so it waits 24 h before it can share: use devtools
  `/reloj`. **Dev-only portal sign-in** for Ana / Raúl without a passkey: devtools `/m/lender/entrar`.
- **API**: `curl --cert var/certs/client-bancoa-pilot.crt --key var/certs/client-bancoa-pilot.key --cacert var/certs/dev-ca.crt https://localhost:8443/.well-known/jwks.json`
  (Banco A's request/report signing keys are in `var/mock-bancoa/keys/`; the lender CLI and the API v0 endpoints are not built yet).
- **HTTPS in dev** (testing on a real phone): `npm run dev:https` serves every listener with `server-localhost`; install
  `var/certs/dev-ca.crt` on the phone.
- **Several checkouts / agents on one machine**: `VAR_DIR=var/agents/<name> PORT_OFFSET=10 npm run setup` (and the same for
  `npm run dev`). A `VAR_DIR` is used by one process at a time (`var/data/platform.lock`): stop the dev server before running
  a tool below.

## Tools

| Command | Does |
|---|---|
| `npm run gates [-- --json]` | launch-gate report; prints **NO-GO** until every blocking gate is approved (exit 0 GO / 1 NO-GO) |
| `npm run audit:verify [-- --demo-tamper]` | verifies the audit and consent hash chains, checkpoints and archives (`--demo-tamper` shows a detection, dev only) |
| `npm run backup:snapshot` / `npm run backup:restore-test` | encrypted snapshot of every plane / restore into memory + G07 evidence |
| `npm run alerts:drill` | replays every alert against an isolated database + G09 evidence |
| `npm run keys:rotate -- --plane BO-B --key kek` | rotates a vault key (kek, pepper, ledger, webhook; `--plane backup --key backup-kek`) |
| `npm run release [-- --built-by <email>]` | release manifest (file hashes, SBOM, signature) checked by the pilot boot |
| `npm run docs:inventory` | regenerates `docs/privacy/data-inventory.md` from the migrations |
| `npm run seed [-- --reset]` | re-seeds the platform personas (setup runs it) |
| `npm run site [-- <outDir>]` | builds the static demo site (default `var/site`): runs the story in memory in English and Spanish and saves each page as static HTML, plus the memo PDF; published on GitHub Pages |

## Test

```sh
npm run typecheck     # tsc 7, noEmit
npm test              # typecheck + every suite except e2e (in-memory PGlite, fake clock, port 0, no network)
npm run check         # CI gate: tests + static checks + secrets scan + dependency audit (tools/audit-check.ts)
npm run test:module -- <key>   # one module's tests (Phase B)
```

## Layout

```
src/contracts/     frozen interfaces between modules (services, events, routes, vocab, personas) + fakes/ for tests
src/platform/      the foundation: config, crypto, kms, db, ledger, audit, objects, jobs, events, notify, webhooks, http,
                   security, auth, uploads, reviews, alerts, gates, settings, legal, reference, lender-access, ui, pwa,
                   devtools, assembly (createPlatform)
src/modules/<key>/ onboarding, documents, profile, consent, outputs, lender, console, selfservice (Phase B)
db/migrations/     control + BO-B schema (RLS everywhere)        static/   CSS, icons, JS, service worker
tools/             setup, seed, gates, audit-verify, backup, keys-rotate, release-manifest, docs-inventory, alerts-drill,
                   static-checks, secrets-scan, audit-check      test/     harness + foundation suites
var/               runtime data (gitignored): vault, data, certs, backups, outbox, siem
```

Nothing in `var/` may be copied into the repository; the dev vault is refused in `LAUNCH_MODE=pilot`.
