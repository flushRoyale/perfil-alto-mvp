# Perfil Alto MVP (El Alto pilot)

**Synthetic data only.** A consent-based credit-data website for micro-merchants in El Alto: borrowers build a verified
income profile and share it with Banco A only with their own consent (PIN on their own phone), lenders read it through a
portal and an mTLS API, every access is logged in tamper-evident storage and shown to the borrower.

- Product spec: `MVP_Website_Spec_El_Alto_Pilot.md` · technical design (source of truth): `docs/DESIGN.md`
- Architecture: `docs/architecture.md` · coding and agent conventions: `docs/CONVENTIONS.md`
- Security: `docs/security/{key-management,threat-model,asvs-mapping}.md` · data inventory: `docs/privacy/data-inventory.md`

Status: Phase A (foundation) complete — the platform boots every listener with the 8 module stubs; the modules arrive in
Phase B (the boot warning lists the pages still missing).

## Requirements

macOS or Linux, the project-local Node 24 + npm 11 in `.tools/` (no Docker, no Postgres: PGlite runs PostgreSQL 18 in
process). Every command below assumes:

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
- **Borrower personas** (Juana, Rosa, …) and their PIN are in `src/contracts/personas.ts` (dev only); the borrower pages come
  with the Phase B modules.
- **API**: `curl --cert var/certs/client-bancoa-pilot.crt --key var/certs/client-bancoa-pilot.key --cacert var/certs/dev-ca.crt https://localhost:8443/.well-known/jwks.json`
  (Banco A's request/report signing keys are in `var/mock-bancoa/keys/`; the lender CLI arrives with the lender module).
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
