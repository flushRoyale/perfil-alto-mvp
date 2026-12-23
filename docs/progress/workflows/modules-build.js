export const meta = {
  name: 'modules-build',
  description: 'Phase B: 6 parallel module builders over the 8 module directories (disjoint ownership, resumable)',
  phases: [
    { title: 'Build', detail: 'onboarding | documents+profile | consent+selfservice | outputs | lender | console' },
  ],
}

const ROOT = '/Users/jhon/Desktop/vibeapptest'
const SPEC = ROOT + '/MVP_Website_Spec_El_Alto_Pilot.md'
const NODE = 'export PATH=/Users/jhon/Desktop/vibeapptest/.tools/node/bin:$PATH'

const CONTEXT = `You are a module build agent (Phase B) implementing the MVP specified in ${SPEC}, following the authoritative technical design ${ROOT}/docs/DESIGN.md ("§" numbers refer to it) and ${ROOT}/docs/workplan.json. The foundation (Phase A) is DONE and verified: typecheck clean, 479 tests passing, all listeners boot. It provides every cross-cutting service, the complete schema with RLS, the contracts (src/contracts, frozen), fakes for every service, the UI kit and the test harness. The design is the source of truth for names and behavior; the spec for intent.

## Environment
- Node v24.21.0 + npm 11.19 are project-local: EVERY shell command must start with: ${NODE} and run from ${ROOT}.
- Dependencies are frozen (§22.1): never install or upgrade packages.
- TypeScript 7 (imports use .ts/.tsx extensions), Hono JSX server rendering, PGlite in-memory DBs in tests, Vitest.

## Working rules
- Read only what you need from DESIGN.md: grep -n '^##' ${ROOT}/docs/DESIGN.md for line numbers, then Read with offset/limit.
- English identifiers, short comments; plain Spanish UI copy (short sentences, icons, large text).
- Synthetic data only. Never modify the spec, docs/DESIGN.md, docs/workplan.json, docs/progress/drafts/ or .tools/.
- If you find a design error, implement the sensible fix inside your paths and append one line to ${ROOT}/docs/progress/design-deviations.md.
- USAGE-LIMIT PROTOCOL (important): the user's account has a usage limit that can stop you mid-work. Work in small increments saved to disk. Update your progress file after every deliverable (done items, key files, decisions, known issues, next step). At the very start, check whether your progress file exists: if it does, you are resuming - read it, inspect your files, and continue from the first unfinished item; never redo finished work.

## Working in parallel with 5 other module agents (IMPORTANT)
- Create or modify files ONLY inside your owned paths. Do not edit src/platform/**, src/contracts/**, db/migrations/**, static/**, the foundation tools in tools/*.ts, test/harness/**, test/foundation/**, package.json, or any other module. Other agents are editing their modules right now.
- Need a platform, contract or schema change? Do not make it. Write a precise request (file, exact change, why, the workaround you used) to ${ROOT}/docs/progress/requests/<your-agent-key>.md and use a local workaround (e.g. a module-local migration through the escape hatch of §2.3 item 4, or a module-local helper). The integration phase applies the requests.
- Tests: run ONLY your own suites, always with VITEST_MAX_WORKERS=1 (16 GB machine, six agents testing at once): e.g. VITEST_MAX_WORKERS=1 npx vitest run src/modules/<key>. Never run the full npm test.
- npm run typecheck / npm run static-checks / npm run secrets-scan: fix only findings in your owned paths; ignore other modules' in-progress files.
- Never use the shared var/ directory or default ports. Any manual run must use your private VAR_DIR and PORT_OFFSET (given below).`

const GROUPS = [
  { key: 'onboarding', title: 'onboarding (signup, login, recovery, identity verification, promoter view)', modules: ['onboarding'],
    owned: 'src/modules/onboarding/**', stubs: 'src/modules/onboarding/index.ts', tests: 'src/modules/onboarding', port: 10,
    read: '§6.1, §10 (F1 screens and routes), §12 (all), the §15 parts on the promoter view, recovery and the review-image page, alert rules owned by onboarding in §16, the §17.4 templates KYC_RESULT and RECOVERY_DONE, §22.2' },
  { key: 'documents-profile', title: 'documents (upload pipeline, forensics, statement parsing) + profile (income, obligations, essentials, tiers, Banco A pull, fraud signals)', modules: ['documents', 'profile'],
    owned: 'src/modules/documents/**, tools/statement-generator/**, src/modules/profile/**', stubs: 'src/modules/documents/index.ts, src/modules/profile/index.ts, tools/statement-generator/main.ts', tests: 'src/modules/documents src/modules/profile tools/statement-generator', port: 20,
    read: '§2.3 of the spec-level data tiers as designed, §10 (F2 screens), §11 (all), §16.3-16.6 (velocity, round-trip QR detection, self-report conflicts, tier downgrade), the §4 tables of both modules (to understand the schema), §22.2. Build documents first (profile consumes its events).' },
  { key: 'consent-selfservice', title: 'consent (ledger flows, sharing with Banco A, assisted mode, receipts, revocation, archive) + selfservice (My data, access log, download, correct, delete, complaints, public pages, legal texts)', modules: ['consent', 'selfservice'],
    owned: 'src/modules/consent/** (incl. static/audio/), content/legal/{consent-*,auth-bancoa-pull}/**, docs/consent/consent-ledger.md, src/modules/selfservice/**, content/legal/{terms,privacy,data-rights}/**, docs/privacy/dpia-draft.md, docs/field/**', stubs: 'src/modules/consent/index.ts, src/modules/selfservice/index.ts, src/modules/consent/cli/{receipt-verify,archive-export}.ts', tests: 'src/modules/consent src/modules/selfservice', port: 30,
    read: '§7 (all), §10 (F4, F5, F10, the public pages of spec 2.6 and the legal pages), §17.6 receipts, §18.5 (borrower access log), the §15 parts on complaints that selfservice serves, §22.2. Build consent first (selfservice builds on it). Consent is the core of the product: be exact about deny-by-default, the hash chain, step-up, coercion signals and immediate revocation.' },
  { key: 'outputs', title: 'outputs (income certificate + /verificar, affordability ceiling v0, rebuild track)', modules: ['outputs'],
    owned: 'src/modules/outputs/**, content/reference/ceiling-params.*, docs/ceiling/ceiling-v0.md', stubs: 'src/modules/outputs/index.ts, src/modules/outputs/cli/ceiling-replay.ts', tests: 'src/modules/outputs', port: 40,
    read: '§13 (all), §14 (all, incl. the worked examples - reproduce them exactly in tests), §10 (F3 and F8 screens), the §9 parts that show the certificate and ceiling to lenders, §22.2' },
  { key: 'lender', title: 'lender (lender API v0 handlers, Banco A portal, decisions, dashboard, exports, repayment reporting, referrals, lender CLI, mock Banco A)', modules: ['lender'],
    owned: 'src/modules/lender/**, tools/lender-cli/**, tools/mock-bancoa/**, docs/lender/**', stubs: 'src/modules/lender/index.ts, tools/lender-cli/main.ts, tools/mock-bancoa/main.ts', tests: 'src/modules/lender tools/lender-cli tools/mock-bancoa', port: 50,
    read: '§8 (all), §9 (all), §22.4, §22.5, alert rule A23 in §16, §22.2. The gateway, mTLS, tokens, signatures and idempotency are foundation code: build the endpoint handlers and portal on top of them, never around them.' },
  { key: 'console', title: 'console (internal console: reviews UI, support, complaints handling, access control, emergency access, access reviews, security officer views, gates UI, alert rules) + the compliance docs it owns', modules: ['console'],
    owned: 'src/modules/console/**, docs/security/{incident-response-plan,access-control-policy,pentest-scope}.md, docs/ops/{bcdr-blockade-runbook,orderly-exit-plan}.md, docs/compliance/**, docs/vendors/**, docs/governance/**, docs/launch-gates.md', stubs: 'src/modules/console/index.ts', tests: 'src/modules/console', port: 60,
    read: '§15 (all), §16 (the alert rules owned by console, e.g. A06/A10/A11/A27, and the alert views), §18 (console log views), §21.5 (gates), §23 (the documents you own), §22.2' },
]

const prompt = (g) => `${CONTEXT}

## Your assignment: ${g.title}
Your agent key: ${g.key}. Progress file: ${ROOT}/docs/progress/module-${g.key}.md. Request file (only if needed): ${ROOT}/docs/progress/requests/${g.key}.md
Owned paths (create/modify ONLY these): ${g.owned}
Ownership of these foundation stubs transfers to you now: ${g.stubs}
Private manual-run settings: VAR_DIR=var/agents/${g.key} PORT_OFFSET=${g.port}

Read first, in this order:
1. ${ROOT}/docs/CONVENTIONS.md (all of it - the platform API guide, ~525 lines) and ${ROOT}/docs/progress/design-deviations.md.
2. The DESIGN.md §24.2 entry for ${g.modules.join(' and ')} (deliverables, system() allowlist, acceptance) and §2.2-2.4.
3. The DESIGN.md sections it references, at least: ${g.read}
4. The parts of src/contracts/ you implement or call (module.ts, services.ts, events.ts, the routes.ts entries owned by your module(s), personas.ts) and the matching fakes and contract suites in src/contracts/fakes/ and test/harness/contracts/.

Deliverables: everything §24.2 lists for ${g.modules.join(' and ')}: pages for every route constant your module(s) own in src/contracts/routes.ts; services implementing your contracts (they must pass the shared contract suites on real code); jobs, event handlers, review handlers, scoped-data providers, notification templates, audit actions, alert rules, dataRights contributors, home cards and support panels; seed hooks using the fixed persona ids of src/contracts/personas.ts; static assets; and the extra tools/docs/content in your owned paths.
UI: the foundation layouts and UI kit; plain Spanish; respect the page-weight budgets (§10, §21.4); no client frameworks; any JS lives in your module's static/ and must pass the CSP (nonce, no inline handlers).
Security first: apply every non-negotiable (spec 1.2) that touches your module; deny by default; never log or notify sensitive data; every read that needs an access-log entry goes through the platform audit/access APIs; stay within your system() allowlist.

Acceptance (you are done only when all of this holds):
- Your suites (the §24.2 acceptance list) pass: VITEST_MAX_WORKERS=1 npx vitest run ${g.tests}
- The shared contract suites for your services pass against your real implementations.
- npm run typecheck reports no errors in your owned paths; static-checks and secrets-scan report nothing in your paths.
- No route constant owned by your module(s) remains unserved (check the boot warning / route inventory as CONVENTIONS.md §32 describes).

Return at most 20 lines: what is done, test results (counts), requests filed, deviations, anything unfinished.`

phase('Build')
const results = await parallel(GROUPS.map((g) => () => agent(prompt(g), { label: `module:${g.key}`, phase: 'Build' })))
const out = GROUPS.map((g, i) => ({ key: g.key, ok: !!results[i], summary: results[i] || null }))
log(`${out.filter((o) => o.ok).length}/${GROUPS.length} module agents completed`)
return { modules: out }
