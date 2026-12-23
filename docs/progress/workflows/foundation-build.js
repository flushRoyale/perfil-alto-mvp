export const meta = {
  name: 'foundation-build',
  description: 'Phase A: build the platform foundation in 4 sequential, resumable stages (1 agent each)',
  phases: [
    { title: 'A1 core', detail: 'scaffold, deps, config, primitives, crypto/KMS, DB layer, contracts, registry + stubs' },
    { title: 'A2 schema', detail: 'complete migrations + generated grants/RLS, ledgers, audit, storage, jobs, events' },
    { title: 'A3 edge', detail: 'notifications, webhooks, HTTP security chain, API gateway, borrower + org auth' },
    { title: 'A4 engines', detail: 'shared engines, UI kit + PWA, fakes, tools, harness, docs, Phase A acceptance' },
  ],
}

const ROOT = '/Users/jhon/Desktop/vibeapptest'
const SPEC = ROOT + '/MVP_Website_Spec_El_Alto_Pilot.md'
const NODE = 'export PATH=/Users/jhon/Desktop/vibeapptest/.tools/node/bin:$PATH'

const CONTEXT = `You are a build agent implementing the MVP specified in ${SPEC}, following the authoritative technical design ${ROOT}/docs/DESIGN.md (6,254 lines; "§" numbers refer to it) and ${ROOT}/docs/workplan.json. The design is the source of truth for names, schema, contracts, routes and behavior; the spec is the source of truth for intent. If you find a design error, implement the sensible fix and append one line to ${ROOT}/docs/progress/design-deviations.md (create it if missing) so other agents know.

## Environment (verified)
- macOS arm64; no Docker/Homebrew/system Postgres/ClamAV/browser automation. Not a git repo.
- Node v24.21.0 + npm 11.19 are project-local: EVERY shell command must start with: ${NODE} (use absolute paths or cd ${ROOT}).
- npm 11 gates install scripts (esbuild works without its postinstall). Dependencies are exactly those of §22.1. Stage A1 installs them once with --save-exact --before=2026-09-28 and confirms each pinned version's publish date is at least 2 weeks old via npm view <pkg> time --json (the --before flag does not filter explicitly pinned versions). Nobody adds dependencies afterwards.
- Verified behaviors: TypeScript 7.0.2 needs .ts/.tsx import extensions with allowImportingTsExtensions + noEmit; Hono JSX via jsxImportSource "hono/jsx" auto-escapes; PGlite 0.5.8 = PostgreSQL 18.3 in-process (roles, SET LOCAL ROLE, set_config(..., true), FORCE RLS, append-only triggers and on-disk persistence work; the superuser bypasses RLS; single connection, so transactions serialize); node:https mTLS with node-forge certs (TLS 1.3 negotiated; rejects no-cert, rogue CA and TLS 1.1; x5t#S256 = sha256(peerCertificate.raw)); @signpdf (new SignPdf(), P12Signer, pdflibAddPlaceholder) verified; unpdf text extraction works; native crypto.argon2 exists.

## Working rules
- Read only the DESIGN.md sections you need: find line numbers with grep -n '^##' ${ROOT}/docs/DESIGN.md, then Read with offset/limit. Never read the whole file at once.
- TypeScript strict ESM; English identifiers and short comments; Spanish user-facing copy. Follow ${ROOT}/docs/CONVENTIONS.md once it exists.
- Keep the build green: run npm run typecheck and your tests often. Tests use in-memory PGlite and a fake clock; never depend on the network or wall-clock time.
- Synthetic data only. No secrets in the repo: the dev vault lives where §5.11 says (outside source).
- Never modify MVP_Website_Spec_El_Alto_Pilot.md, docs/DESIGN.md, docs/workplan.json, docs/progress/drafts/ or .tools/.
- USAGE-LIMIT PROTOCOL (important): the user's account has a usage limit that can stop you mid-work. Work in small increments saved to disk. Update your progress file after every deliverable (done items, key files, decisions, known issues, next step). At the very start, check whether your progress file exists: if it does, you are resuming - read it, inspect the files, and continue from the first unfinished item; never redo finished work.`

const STAGES = [
  {
    key: 'a1-core', phase: 'A1 core', title: 'A1 - platform core',
    owned: 'package.json, package-lock.json, tsconfig.json, vitest.config.ts, .gitignore, .npmrc, README.md (stub), src/main.ts (skeleton), src/platform/{config,clock,ids,logging,validation,i18n,kms,crypto,db}/** (db = adapter, withRole, sql tag, migration runner, unsafeAdmin; NOT the schema), src/contracts/** except fakes/, src/modules/registry.ts, the 8 stub manifests src/modules/<key>/index.ts and the stub CLI files listed in §24.1, test/harness/** (basic: in-memory PGlite factory, fake clock), test/foundation/** suites for your deliverables, docs/CONVENTIONS.md (initial), docs/progress/design-deviations.md (create; append-only log shared by all agents)',
    read: '§0, §2 (all), §3.3, §3.6, §5 (all), §19.4, §20 (all - the complete TypeScript of src/contracts), §21.1, §22.1, §22.3, §24.1; grep §3-§4 for the DB-layer description (withRole, sql tag, migration runner, unsafeAdmin).',
    deliverables: `§24.1 deliverables 1 (config schema, LAUNCH_MODE, planes, retention, boot refusals for key material / vault location; full manifest validation may be finished in A4), 2 (primitives incl. i18n/es.ts), 3 (crypto + KMS: everything listed there), 4 (database layer), the complete contracts §20.0-20.9 (NOT the fakes, which come in A4), the registry + 8 stub manifests + stub CLIs, and ALL npm scripts of §22.3 pre-wired (scripts whose implementation lands later may point at stub files that print "pendiente" and exit 2). Install ALL dependencies of §22.1 now.
A head start for the contracts: ${ROOT}/docs/progress/drafts/contracts-extracted/src/contracts/ holds a typechecked extraction of §20 made during design review. Copy it in as the starting point, then diff it against the code blocks of §20 and make §20 win wherever they differ.`,
    acceptance: 'npm run typecheck reports 0 errors (the contracts compile); npm test passes your test/foundation suites on in-memory PGlite: crypto vectors (AES-256-GCM incl. AAD-mismatch failure, envelope DEKs + crypto-shredding, blind-index normalization, Argon2id PIN with pepper + associatedData, Ed25519, JCS, RFC 9421 sign/verify incl. tamper, detached JWS, HKDF day keys), KMS vault-permission checks, ids (UUIDv7 ordering, Crockford, short codes without 3-digit runs), validation, DB layer (withRole sets role + claims, nested-guard throws, the 2 s watchdog fires, migration runner checksums + escape-hatch lint).',
  },
  {
    key: 'a2-schema', phase: 'A2 schema', title: 'A2 - complete schema, ledgers, audit, storage, async',
    owned: 'db/migrations/** (control 0001-0010; bo-b 0001-0020 and 0028-0030), src/platform/db/{policyMatrix,genPolicies}.ts, src/platform/{ledger,audit,objects,jobs,events}/**, content/reference/{benchmarks,shock-periods,holidays}*, harness extension (migrated, snapshotted in-memory DBs per plane), test/foundation suites for these',
    read: '§3.3-3.5, §4 (all, the complete DDL source), §5.3 and §5.8 (formats), the §7 parts on the ledger and its SQL functions, the §8 parts naming SQL definer functions (token_issue, token_lookup, idem_*, share_code_resolve...), §18 (all), §20.2 (AuditService, AccessLogService, ObjectStore, Scheduler, EventBus signatures), and the SQL-object list in §24.1 deliverable 6.',
    deliverables: '§24.1 deliverables 5, 6, 7, 8: every table, CHECK, trigger, SECURITY DEFINER function, view, grant and RLS policy of §4, with grants and policies GENERATED from policyMatrix.ts exactly as §4.6 lists them; the ledger and audit services and jobs; LocalObjectStore, scheduler, EventBus + dispatcher and their jobs.',
    acceptance: 'fresh control and BO-B databases migrate cleanly and re-running is a no-op; tests: planes (separate DBs + key hierarchies, no BO-A plane, a BO-B key cannot open another plane\'s data), policy-matrix (privileges in both directions, RLS enabled and forced on every table, no UPDATE/DELETE grants on append-only tables), RLS probes (each role sees only its rows; cross-tenant insert/select denied), ledger chain + signed checkpoint verification, audit append/verify incl. detection of a demo-tamper edit, LocalObjectStore WORM semantics (no overwrite/delete before retention; lifecycle deletion for KYC images), scheduler idempotency (unique job_runs run_key), event bus dispatch + consumer bookkeeping.',
  },
  {
    key: 'a3-edge', phase: 'A3 edge', title: 'A3 - notifications, webhooks, HTTP, API gateway, authentication',
    owned: 'src/platform/{http,security,notify,webhooks,auth}/** (auth = borrower + org), harness additions (test mTLS certs generated at test time with node-forge, a software WebAuthn authenticator, an API client with mTLS + RFC 9421 signing), test/foundation suites for these',
    read: '§3.1-3.2, §3.7, §5.6, §5.7, §5.10, §6 (all), §8 (all), §17 (all), §19 (all), §20.2-20.3, §21.1.',
    deliverables: '§24.1 deliverables 9 (notifications + webhooks), 10 (HTTP: createApp(kind) with the §19.1 chain, RouteBuilder + route inventory, exact headers, CSRF, rate limits, error handler, outbound timeouts/breakers, BotGuard/GeoIp/waf-lite, all listeners incl. the mTLS api listener), 11 (API gateway), 12 (borrower + org authentication).',
    acceptance: 'tests: tls (TLS 1.1 rejected on every listener, TLS 1.3 negotiated, no-cert and rogue-CA clients rejected on the API listener, HSTS present), exact headers (§19.2) incl. CSP nonce, CSRF, rate limits, error handler leaks no internals, notify guard + templates (NN-10: sensitive data rejected statically and at runtime), webhook RFC 9421 signing + per-consent ordering + retries; borrower: OTP, PIN lockout ladder, device binding + 24 h cooling-off CHECK, step-up (PIN + OTP) vs revoke = PIN only, logout leaves nothing on the device; org: invite -> WebAuthn registration -> login with the software authenticator, fresh assertion, idle and absolute timeouts, offboarding kills sessions; API gateway: client-cert mapping, IP allowlist, signature + nonce replay rejection, idempotency, /oauth/token with certificate-bound tokens, consentGuard E1 deny-by-default and route registry E2.',
  },
  {
    key: 'a4-engines', phase: 'A4 engines', title: 'A4 - shared engines, UI kit + PWA, fakes, tools, harness, docs, Phase A acceptance',
    owned: 'src/platform/{uploads,reviews,alerts,gates,settings,legal,reference,lender-access,ui,pwa}/**, the dataRights registry and platform.system() allowlist, static/**, src/contracts/fakes/** (the 10 fakes) + test/harness/contracts/**, tools/{setup,seed,gates,audit-verify,keys-rotate,backup,static-checks,secrets-scan,release-manifest,docs-inventory,alerts-drill}.ts, test/harness/** final (createTestPlatform, page-weight helper, expectNoPII), src/main.ts final (boots all listeners + full manifest validation), README.md (how to run), docs/{CONVENTIONS.md final, architecture.md, security/key-management.md, security/threat-model.md, security/asvs-mapping.md, privacy/data-inventory.md (generated)}',
    read: '§2.3, §3.1, §3.5-3.6, §10 (layout/UI patterns, page-weight budget), the §15 parts on reviews/two-person rule/settings, §16.1, §20.1, §20.2, §20.10, §21 (all), §22 (all), §23 (foundation docs), §24.1.',
    deliverables: '§24.1 deliverables 13, 14, 15 (fakes + contract suites), 16, 17, 18, plus every LEFTOVER item recorded by stages A1-A3. ORCHESTRATOR DECISION on the pending npm audit issue: replace the raw `npm audit --audit-level=high` step of `npm run check` with `tsx tools/audit-check.ts`, which runs `npm audit --json` and fails on any high/critical advisory that is not listed in docs/security/audit-exceptions.json or whose exception has expired. Each exception records id (GHSA), package, reason, mitigation, expires (ISO date) and approved_by ("orchestrator; pending security-owner sign-off"). Create two exceptions: (1) GHSA-86w9-cpqp-85rv node-forge <=1.4.0 (also via @signpdf/signer-p12): forge only generates dev/test certificates and signs PDFs, it never verifies signatures; TLS client certificates are verified by OpenSSL. Mitigation: add a static-checks rule that forbids node-forge signature verification (e.g. .verify( on forge keys/certs, pkcs7 message verification) anywhere outside test/. Expires 2026-11-13. (2) GHSA-68fv-2mgg-jv7q source-map-js 1.2.1, dev-only via vitest>vite>postcss, not present at runtime; the fixed 1.2.2 was published 2026-09-30 and passes the 2-week rule on 2026-10-14. Expires 2026-10-15; note in the progress file that the next phase must then add an npm overrides pin to 1.2.2.',
    acceptance: 'the full Phase A acceptance of §24.1: npm run typecheck reports 0 errors; npm test passes ALL test/foundation/** (incl. service worker, static checks, secrets scan, boot refusals, alerts dedupe, fakes vs contract suites); npm run setup && npm run dev boots every listener with the 8 stub modules (verify with curl against each listener, then stop the server) and the boot warning lists unserved route constants; npm run gates prints NO-GO with every gate row; npm run audit:verify passes on a fresh setup and fails after --demo-tamper.',
  },
]

const stagePrompt = (s, i, prev) => `${CONTEXT}

## Your stage: ${s.title} (Phase A, stage ${i + 1} of 4). Progress file: ${ROOT}/docs/progress/foundation-${s.key}.md
${prev.length ? `Earlier stages are done; read their progress files first (${prev.map((p) => `${ROOT}/docs/progress/foundation-${p.key}.md`).join(', ')}) and pick up any LEFTOVER items in your area. Their summaries:\n${prev.map((p) => `--- ${p.key} ---\n${p.summary}`).join('\n')}` : 'You are the first stage: the project directory contains only the spec, docs/ and .tools/.'}

Owned paths (you may also fix bugs in earlier foundation stages' files - note it in your progress file): ${s.owned}
Read from DESIGN.md: ${s.read}
Deliverables: ${s.deliverables}
Acceptance (your stage is done only when all of this holds): ${s.acceptance}

Before finishing, update docs/CONVENTIONS.md with what later agents must know about the APIs you built (import paths, key signatures, patterns, how to write a test with the harness). If you cannot finish everything, stop at a green checkpoint (typecheck clean, tests passing) and list the remaining items under "LEFTOVER" in your progress file; the next stage picks them up first.

Return at most 20 lines: what is done, typecheck/test results (counts), deviations from DESIGN.md, leftovers.`

const done = []
for (let i = 0; i < STAGES.length; i++) {
  const s = STAGES[i]
  phase(s.phase)
  const r = await agent(stagePrompt(s, i, done), { label: `foundation:${s.key}`, phase: s.phase })
  if (!r) {
    log(`stage ${s.key} did not complete; stopping so later stages do not build on an unfinished base`)
    return { status: 'stopped', stopped_at: s.key, done }
  }
  done.push({ key: s.key, summary: r })
  log(`stage ${s.key} done`)
}
return { status: 'done', stages: done }
