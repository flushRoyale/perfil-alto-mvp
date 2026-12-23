# Module consent + selfservice — progress (agent consent-selfservice)

Resume rule: read this file, inspect the files listed, continue from the first unchecked item. Never redo done work.
Env: `export PATH=/Users/jhon/Desktop/vibeapptest/.tools/node/bin:$PATH`; tests `VITEST_MAX_WORKERS=1 npx vitest run src/modules/consent src/modules/selfservice`.

## Plan (in order)
### consent
- [ ] C0 reading done (CONVENTIONS, §7, §10, §17, §18.5, §15.8, §22.2, contracts, fakes, SQL fns 0015/0017, policy matrix)
- [ ] C1 core lib: records (§7.2), draft params/hash, receipts (Ed25519), webhook enqueue, ledger helpers
- [ ] C2 ConsentService + ShareCodeService (services/)
- [ ] C3 copy.es.ts, templates.ts, audit actions, legal texts (content/legal/consent-*, auth-bancoa-pull)
- [ ] C4 web routes: share, review, code, pullAuthorize, request, done, abuse, consents, consent, revoke, receipt
- [ ] C5 console route consentArchive + archive export job + CLI archive-export + CLI receipt-verify
- [ ] C6 jobs (expire, integrity_audit, profile_updated_debounce, requests_expire, archive_export), event handler notify_request, children lifecycle
- [ ] C7 home cards, support panel, dataRights, seed
- [ ] C8 tests (ledger, grant, revoke, expiry, children, receipts, webhooks, coercion, assisted, purpose, archive, contract)
- [ ] C9 docs/consent/consent-ledger.md
### selfservice
- [ ] S1 ComplaintService + complaints intake (public, app, WhatsApp hook)
- [ ] S2 public pages + legal pages + legal texts (terms, privacy, data-rights)
- [ ] S3 /s/inicio, Mis datos hub, access log + JSON feed, /s/avisos
- [ ] S4 download (export v1 JSON + PDF), deletion (request, grace, cancel, executor job)
- [ ] S5 devices, phone, PIN pages; support-code page
- [ ] S6 rebuild track + job rebuild_checkins
- [ ] S7 templates, audit actions, dataRights, seed
- [ ] S8 tests (export, deletion, access-log, rebuild, complaints-intake, public-pages, contract)
- [ ] S9 docs/privacy/dpia-draft.md, docs/field/**

## Key decisions
(none yet)

## Known issues / requests
(none yet)

## Next step
C0 → C1
