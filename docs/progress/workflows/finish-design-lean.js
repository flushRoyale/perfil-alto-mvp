export const meta = {
  name: 'finish-design-lean',
  description: 'Merge salvaged design drafts, write missing sections 11-26, then check against the spec and fix (2 agents, save-as-you-go)',
  phases: [
    { title: 'Finish', detail: 'merge field draft (base) + buildability grafts; append sections 11-26 one at a time' },
    { title: 'Check', detail: 'spec-coverage + consistency check, fixing in place' },
  ],
}

const ROOT = '/Users/jhon/Desktop/vibeapptest'
const SPEC = ROOT + '/MVP_Website_Spec_El_Alto_Pilot.md'
const SD = '/Users/jhon/Desktop/vibeapptest/docs/progress/drafts'
const NODE = 'export PATH=/Users/jhon/Desktop/vibeapptest/.tools/node/bin:$PATH'

const CONTEXT = `You are part of a small team building a WORKING, locally-runnable MVP of the product in the spec at ${SPEC} (read it fully; it is the source of truth). The user asked us to "follow the .md instructions", i.e. build what the spec describes.

## Environment (verified - rely on these facts)
- macOS arm64. No Docker/Homebrew/system Postgres/ClamAV/browser automation. npm registry reachable.
- Node v24.21.0 + npm 11.19 are project-local: every shell command must start with: ${NODE}
- npm 11 gates install scripts. Install exact pinned versions with --before=2026-09-28 (only versions >= 2 weeks old).
- Verified: typescript 7.0.2 (native; .ts/.tsx import extensions need "allowImportingTsExtensions": true + "noEmit": true), tsx 4.23.15 (runs dev and prod), vitest 5.0.2, hono 4.13.9 + @hono/node-server 2.1.1 (JSX via jsxImportSource "hono/jsx", auto-escaping verified), @electric-sql/pglite 0.5.8 = PostgreSQL 18.3 in-process (verified: CREATE ROLE, SET LOCAL ROLE, set_config(..., true), ENABLE/FORCE RLS with USING/WITH CHECK, permission-denied on ungranted UPDATE/DELETE, append-only triggers, on-disk persistence; superuser bypasses RLS so SET LOCAL ROLE in every transaction; single connection so transactions serialize), node-forge 1.4.0 (CA/server/client certs, PKCS#12), node:https mTLS (TLS 1.3 negotiated; rejects no-cert, rogue CA, TLS 1.1; sha256(peerCertificate.raw) = x5t#S256), pdf-lib 1.17.1 + @signpdf/signpdf 3.x (\`new SignPdf()\`) + @signpdf/signer-p12 + @signpdf/placeholder-pdf-lib (signature verified, tampering detected), qrcode 1.5.4, unpdf 1.8.x text extraction, @simplewebauthn/server 14.0.3, native crypto argon2/Ed25519/AES-256-GCM/HKDF/HMAC.
- Not a git repo.

## Fixed decisions
- TypeScript; server-rendered Hono JSX, tiny vanilla JS only where needed; PWA caching only static assets + offline page.
- PGlite behind a DB adapter (node-postgres swappable), RLS + SET LOCAL ROLE + set_config claims.
- Vitest; tsx; npm scripts.
- External systems = adapters with deterministic local mocks (KYC vendor, SMS/WhatsApp, digital-signature certifier with a dev PKCS#12 labeled "no certificada", Banco A core systems, malware scanner, KMS/HSM via dev vault outside source, object-lock storage, alert sink). Synthetic data only.
- Priorities: 1. Security & consent -> 2. Verified data -> 3. Lender workflow -> 4. Growth. Each of the 12 non-negotiables (spec 1.2) enforced in code where it is a code property and covered by an automated test named after it; organizational items become tracked launch gates with evidence slots + supporting docs. Spanish UI copy (plain, short, icons, large text); English code. Low-end Android over 3G.

## Build process this design serves
Phase A: one foundation agent builds all cross-cutting code, the COMPLETE schema, contracts + fakes, registry with a stub per module, harness, seed skeleton. Phase B: module agents build in parallel, each owning disjoint paths, never editing shared files. Phase C: integration + E2E + the 12 non-negotiable tests. Phase D: security review + fixes.

## Usage-limit protocol (IMPORTANT)
The user's account has a usage limit that interrupted earlier work. Work in small saved increments. Keep your progress file (named in your task) updated after EVERY step. At the very start, check whether your progress file exists: if it does, you are resuming - read it plus the current output files and continue from the first unfinished step; never redo finished steps. Be economical: read what you need, avoid re-reading large files, do not write long narrative.`

const SECTIONS = `Full section list of the design (sections 0-10 already exist in the base draft):
1 Scope & assumptions; 2 Repo layout & ownership; 3 Runtime topology; 4 Data model; 5 Crypto & keys; 6 Authentication & sessions; 7 Consent ledger; 8 Lender API v0; 9 Lender portal; 10 Borrower web app;
11. Document pipeline (spec 1.4 F): type/size limits, magic-byte sniffing, malware scan (heuristic + EICAR), PDF active-content stripping for display copies, SHA-256 at upload, write-once storage, forensic checks (metadata, incremental updates/edit history, font/layout anomalies, totals vs QR history), tier rule ("Self-reported (document attached)" until confirmed at source), isolated parsing (worker_threads with resource limits + timeout), statement parser (QR income extraction; monthly median/best/worst; synthetic statement generator), each extracted value linked to its source document hash.
12. Identity verification (1.4 B): capture UX, mock KYC vendor contract with deterministic scenarios (pass, low confidence -> review, fail, duplicate), passive vs active liveness, duplicate detection (CI blind index, face template, phone, device), review queue + two-reviewer rejections, biometric retention (keep match result + vendor ref; raw images encrypted, auto-deleted after 90 days), NIT optional.
13. Income certificate & verification page (F3; 1.4 F outgoing): snapshot, PDF layout, signing (dev PKCS#12 + certifier adapter), QR to /verificar, share code, verification logging visible to the borrower, 30-day validity, minimal-data response.
14. Affordability ceiling v0 (2.5): exact formula; versioned parameters incl. "2x the worst past scenario" calibrated to the May-June 2026 blockade and the worst inflation episode; inputs with tiers; outputs (max installment, max amount for a term); reason codes with Spanish text; reproducibility (inputs hash + model version); explicitly not a score; DS 5630 handling; worked numeric examples (reuse ${SD}/calc/ceiling*.mjs experiments if useful).
15. Internal console (1.4 G, F9, F10): role/permission matrix exactly per the spec table; masked by default + unmask-with-reason logging; break-glass emergency access with approval; separation of duties; quarterly access review; same-day offboarding; review queues visible only to assigned reviewers; two-person rule; complaints with tracking numbers + deadlines; security-officer read-only logs/alerts; gremio promoter view without personal data.
16. Monitoring, alerting & fraud (1.4 H, K): every alert rule with thresholds; velocity checks; round-trip QR detection algorithm; self-report conflict flags; tier-downgrade penalty; where alerts surface.
17. Notifications (rule 10): provider adapter interface; Spanish WhatsApp/SMS templates; static + runtime guard forbidding sensitive data (only notification text + link to a logged-in page); dev outbox; scam-warning footer; receipts.
18. Audit logging & borrower-visible access log: event taxonomy; tamper-evident storage (hash chain + signed checkpoints + write-once files); verification command; what borrowers see.
19. Web security baseline: headers (CSP with nonces, HSTS, frame-ancestors...), CSRF, input validation, output encoding, rate limiting, error handling (no stack traces), upload limits; OWASP ASVS L2 (app) / L3 (login, consent, crypto) and OWASP API Top 10 mapping.
20. Cross-module contracts: the COMPLETE TypeScript for src/contracts (ModuleManifest and everything it carries, every cross-module service interface, domain events, route constants, persona ids, fakes contract) - everything sections 0-10 reference.
21. Test strategy: harness (in-memory PGlite per test file, fake clock, fake notifier, software WebAuthn authenticator, test mTLS certs, createTestPlatform); one test file per non-negotiable (12) with exact assertions; launch-gates report; page-weight budget test.
22. Developer tooling & demo: npm scripts (setup -> dev vault keys + dev CA/certs + seed; dev; test; typecheck; gates; audit:verify; etc.), seed personas/states, lender CLI, mock Banco A receiver, dev outbox, a step-by-step demo walkthrough.
23. Documents to produce in docs/ (data inventory, threat model -> controls, DPIA draft, incident response plan with Spanish notification templates, BC/DR + blockade runbook, orderly exit plan, ASFI mapping 1.6, sandbox dossier outline 3.2, vendor due diligence, launch-gates checklist with evidence) - brief contents + owner of each.
24. Work breakdown: (a) foundation scope in detail; (b) the 8 modules with owned paths (consistent with 2.2), depends_on, spec refs, deliverables, acceptance tests.
25. Traceability matrix: every spec section/rule (0 through 3.5) -> design section -> module -> test.
26. Open decisions & risks: mirror spec 3.4 with the MVP default and how the code keeps it configurable.`

const finishPrompt = `${CONTEXT}

## Situation
A design judge panel was interrupted by the usage limit. Salvaged drafts:
- Field-lens candidate = the BASE, sections 0-10 complete: ${SD}/parts/01.md (sections 0-3), 02.md (4 data model), 03.md (5-6), 04.md (7-8), 05.md (9-10). Ceiling math experiments: ${SD}/calc/ceiling*.mjs.
- Buildability-lens candidate, sections 1-5 only (cut off inside 5): ${SD}/candidate-buildability.md.
- No security-lens draft survived, so YOU must apply a rigorous security lens while writing sections 11-26.

## Your task: finish the authoritative design. Progress file: ${ROOT}/docs/progress/design-finish.md
Steps (record each in the progress file the moment it is done):
1. mkdir -p ${ROOT}/docs/progress. Create ${ROOT}/docs/DESIGN.md by concatenating parts 01-05 in order with cat (do not retype them). Retitle the H1 as "Perfil Alto MVP - Technical Design" (remove "candidate"/lens wording from the title only).
2. Read the spec, all of DESIGN.md (you must stay consistent with its tables, contracts, routes, module keys, ownership), and buildability sections 1-5. Graft only clearly-better ideas from buildability 1-5 as targeted Edit-tool changes (hardening details, checks, tooling) - at most ~12 grafts, never whole-section rewrites. Fix any outright error you notice in 0-10 the same way.
3. Append sections 11-26 ONE AT A TIME: compose a section, append it to DESIGN.md immediately (e.g. cat >> with a quoted heredoc, or Edit), tick it in the progress file, then continue. Sections 20 and 24 must be precise and complete (20 = the full TypeScript of src/contracts referenced by 0-10; 24 = foundation scope in detail + the 8 modules: onboarding, documents, profile, consent, outputs, lender, console, selfservice). Other sections: concrete but concise (bullets, tables, exact parameters, Spanish sample copy where it matters). No implementation code beyond section 20's contracts.
4. Write ${ROOT}/docs/workplan.json: { "foundation": { "owned_paths": [], "deliverables": [], "acceptance": [] }, "modules": [ { "key": "", "title": "", "owned_paths": [], "depends_on": [], "spec_refs": [], "deliverables": [], "acceptance_tests": [] } ] } matching 2.2 and 24.
5. Self-check: find references in DESIGN.md to sections, contracts, tables or routes that do not exist (e.g. a table used in 11-26 but missing from 4, a contract named in 0-10 but missing from 20) and fix them.
Do not create files in ${ROOT} other than docs/DESIGN.md, docs/workplan.json and your progress file.

${SECTIONS}

Return a summary (<= 25 lines): grafts applied, corrections to 0-10, open concerns, and the module list.`

const checkPrompt = (finishSummary) => `${CONTEXT}

## Your task: adversarial check of the final design, fixing in place. Progress file: ${ROOT}/docs/progress/design-check.md
Read the spec fully, then ${ROOT}/docs/DESIGN.md and ${ROOT}/docs/workplan.json. Check two things and FIX what you find directly in those two files with targeted edits, logging each fix (one line) in your progress file as you go:
A. Spec coverage: walk the spec line by line - every bullet and table row in Parts 0-3 - and confirm each requirement is covered concretely AND correctly. Especially: the 12 non-negotiables, every threat-model row (1.3), controls 1.4 A-P, launch gates (1.5), ASFI mapping (1.6), flows F1-F10 with their "done when" and security requirements, data tiers, the ceiling (2.5), public pages (2.6), the 2.7 entities, every 2.8 endpoint and webhook, metrics (3.3), open decisions (3.4).
B. Internal consistency & buildability: the same names/fields/statuses everywhere (schema vs contracts vs routes vs flows); every table, route, job, contract and file has exactly one owner; owned paths disjoint between foundation and the 8 modules; no Phase-B module agent would need to edit a shared file; RLS roles/policies permit each flow and deny the rest; token, ciphertext and hash-chain formats fully specified; feasible with the verified environment facts.
Fix critical and major problems; fix minor ones only when cheap. Do not restructure or rewrite sections wholesale.

Summary from the agent that finished the design:
${finishSummary}

Return: the fixes you made (grouped, concise), anything you deliberately left open with the reason, and the final module list (key: owned paths).`

phase('Finish')
const finished = await agent(finishPrompt, { label: 'design-finisher', phase: 'Finish' })
if (!finished) return { status: 'finisher-did-not-complete', hint: 'resume this run; the agent will continue from docs/progress/design-finish.md' }

phase('Check')
const checked = await agent(checkPrompt(finished), { label: 'design-checker', phase: 'Check' })
if (!checked) return { status: 'checker-did-not-complete', finished }

return { status: 'done', finished, checked }
