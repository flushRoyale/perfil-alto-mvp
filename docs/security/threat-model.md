# Threat model — El Alto pilot (supports gate G03)

Engineering document. Source: spec §1.3 and DESIGN.md. Tests named `nnXX-*` are the 12 non-negotiable suites written in
Phase C (`test/nonneg/`); `test/foundation/*` already pass in Phase A; module tests live in `src/modules/<key>/test/`.
Every residual risk is reviewed at each pen test (G02 / NN11) and at the tabletop (G06).

## 1. Spec §1.3 threats → attack paths → controls → tests → residual risk

| Threat | Attack path in this design | Controls (DESIGN §) | Tests | Residual risk |
|---|---|---|---|---|
| **Identity fraud** | Someone signs up with another person's CI, a fake CI or a deepfake selfie; a second account for the same person | Vendor liveness + document authenticity + face match (§12.2), duplicate detection by CI / face cluster / phone / device across every profile (§12.4), human review with two reviewers for adverse outcomes (§12.5, trigger `review_two_person`), KYC risk reasons force active liveness | onboarding `kyc-*`, `duplicates.test.ts`, foundation `reviews.test.ts`, `rls-probes.test.ts` | vendor false accepts; collusion of two reviewers (mitigated by access reviews and A-alerts on reviewer patterns) |
| **Account takeover** | SIM swap; shared family phone; PIN shoulder-surfed at a market stall; stolen session cookie | Device binding (`__Host-pa_dev` HMAC), PIN + OTP on a new device with a 24 h cooling-off before consent (DB CHECK), lockout ladder 5/+3/+3/+3, step-up (PIN+OTP bound to the action hash) for every sensitive action, session idle 15 min / absolute 12 h, UA-family change kills the session (A05-b), NEW_DEVICE_ALERT, passkeys optional (§6.1) | `borrower-auth.test.ts`, `pin.test.ts`, `step-up.test.ts`, `borrower-passkeys.test.ts`, `nn04-strong-login-for-everyone` | a thief with the phone **and** the PIN inside the first session; the 24 h cooling-off limits new-device abuse but not a borrowed unlocked phone |
| **Coerced or fake consent** | A moneylender, relative or pushy officer makes the borrower share; an officer confirms on the borrower's behalf | Only `app_borrower` can execute `consent_append_grant` (§4.6), step-up bound to the draft hash, staff-device marker blocks officer devices (CS2, A29), consent hold after phone change / recovery, assisted mode with the code on the borrower's phone only (§7.16), revoke in ≤ 3 taps with the PIN only, receipts, "Reportar abuso" (CS5 → complaint), velocity flags per device (A30, `consent_device_velocity`) | `definer-fns.test.ts`, `step-up.test.ts`, `nn08-only-the-borrower-can-consent`, consent module tests | coercion off-platform (the borrower is pressured to press the buttons themselves); field audits and comprehension tests (G04) |
| **Document forgery** | An edited PDF statement, a fake payment screenshot, a re-saved PDF | SHA-256 at upload + WORM storage (NN-9), malware scan, active-content stripping, forensics (producer, incremental updates, fonts, totals vs QR sums), uploads capped at `self_reported` + `document_attached` (DB CHECK + `data_items_doc_gate`), pull from the source when possible (§11) | `uploads.test.ts`, `objects.test.ts`, `triggers.test.ts`, documents module tests, `nn09-documents-hashed-write-once` | a perfect forgery consistent with itself: it stays "Declarado, con documento", never "Verificado" |
| **Gaming the data** | Fake self-reports, circular QR payments to inflate income, colluding pasanaku groups | Verified outweighs self-reports (§16.5), round-trip detection (§16.4), anomaly flags, penalty = tier downgrade, never a fine (§16.6), two-person fraud review | profile module tests, `reviews.test.ts` | new collusion patterns not covered by the rules (monitored through review outcomes) |
| **Lender misuse** | Pulling profiles without consent, bulk scraping, reusing data for another purpose, an officer of another branch looking up a client | Consent-bound, certificate-bound 300 s tokens (§8.2), E1–E8 enforcement points (§7.10), purpose on every call, consent state read on every request, RLS `lend(t)` + `access_logged()` before any personal read, branch scope (E3), rate limits per client/consent, 10× volume alert (A01), consent-denied spike (A23), access reviews | `api-gateway.test.ts`, `signatures.test.ts`, `lender-access.test.ts`, `rls-probes.test.ts`, `nn01-no-data-without-valid-consent`, `nn06-log-every-access` | a lender legitimately holding data for the consent window reusing it off-platform (contract penalties, audit by Banco A compliance) |
| **Insider threat** | Staff browsing or selling profiles; an engineer reading the DB | RBAC (`ROLE_PERMISSIONS`) + SoD (`sod_check`), masked by default, unmask with a reason (audited, visible to the borrower), break-glass with two people and expiry, staff RLS `staff_can_access()` (assigned only), engineer reads 0 personal rows, quarterly access review, same-day offboarding | `org-auth.test.ts`, `policy-matrix.test.ts`, `rls-probes.test.ts`, `nn05-least-privilege-no-standing-access` | a database superuser (production: no human has it; managed Postgres + KMS separation) |
| **Central breach** | Cloud misconfiguration, leaked keys, a vulnerable dependency, SQL injection | Field-level encryption under per-borrower DEKs (§5), KMS/HSM in production, vault permission checks and boot refusals, `sql` tag only (parameters always bound), CSP + nonces, exact headers, waf-lite, exact dependency pins + audit gate (`tools/audit-check.ts`), secrets scan, static checks, network isolation of the console | `crypto-*.test.ts`, `kms.test.ts`, `headers.test.tsx`, `csrf.test.tsx`, `static-checks.test.ts`, `secrets-scan.test.ts`, `audit-check.test.ts`, `nn02-encrypt-everything`, `nn03-separate-databases-and-keys` | a compromise of the running process (keys in memory); mitigated by plane separation and short DEK cache lifetimes |
| **Impersonation scams** | A fake WhatsApp account asking for "Bs 100 to unlock your loan" | Messages carry only a notice + a `/r/<code>` link (NN-10 guard at enqueue + DB CHECK), scam footer on every page and message, verified WhatsApp Business sender (G10), lookalike-domain monitoring | `notify-guard.test.ts`, `notify-templates.test.ts`, `nn10-no-sensitive-data-over-messaging` | borrowers trusting a scammer anyway (communication campaign, field playbook) |
| **Improper data demands** | Requests for user data outside legal process | Legal-request policy (Ley 393 exceptions), counsel review, every request logged and, when allowed, notified to the borrower (§15.11) | console module tests | pressure on staff (governance, two-person handling) |
| **Loss of service** | Blockades (50+ days in 2026), power or network cuts | Light pages (≤ 60 KB first view), resumable uploads, SMS fallback, contingency mode (§3.7), hosting outside the area, encrypted backups every 15 min + monthly restore test (G07), blockade runbook | `sw.test.ts`, `uploads.test.ts`, `jobs.test.ts`, `tools.test.ts` (restore test) | prolonged regional outage of the mobile network |
| **Field device loss** | An officer's tablet stolen at a market | MDM, full-disk encryption, remote wipe (G11), no personal data cached on org devices (`no-store` everywhere, SW never caches personal pages), short partner sessions (15 min idle), staff-device marker | `sw.test.ts`, `org-auth.test.ts` | a session in use at the moment of theft (≤ 15 min idle) |

## 2. STRIDE per listener

| Listener | Spoofing | Tampering | Repudiation | Information disclosure | Denial of service | Elevation of privilege |
|---|---|---|---|---|---|---|
| `web` | device-bound sessions, PIN + OTP, passkeys; `__Host-` cookies | CSRF 3 layers, step-up bound to action hashes, validation on every route | audit events per action (borrower-visible) | RLS own-only, `no-store`, CSP, SW never caches personal pages | IP-prefix limiter, per-borrower buckets, BotGuard on signup, body caps | routes guarded by `RouteBuilder` (`borrower`, `borrower_consent_capable`); `app_borrower` cannot write other borrowers |
| `partner` | passkey-only org login (UV), fresh assertion for sensitive actions | CSRF, two-person settings | audit with actor label | E3 branch scope, consent-scoped RLS, masked lists | per-org limits | permission guard per route (404 when missing), RLS per role |
| `console` | passkeys + VPN (127.0.0.1 in dev) | two-person changes, append-only tables | every unmask / review / break-glass audited | masked by default; staff RLS assigned-only | per-staff limits | SoD trigger, break-glass with expiry, access reviews |
| `api` | mTLS client cert (x5t#S256) + RFC 9421 signatures with nonces | content digest, idempotency keys | audit per call (`'<lender> (sistema)'`), receipts | consent-bound tokens, scope intersection, problem+json without internals | token buckets per client/consent, 15 min block after repeated auth failures | E2 route registry: purpose + scopes required at boot |
| `devtools` | 127.0.0.1 only, dev only (boot refuses otherwise) | CSRF on its forms | — | never shows keys, PINs or OTPs (outbox text only) | — | not reachable outside dev |

## 3. STRIDE per data flow

| Flow | Main threats | Controls |
|---|---|---|
| Borrower → web → BO-B DB | session theft, CSRF, injection | device binding, `__Host-` Lax cookies, synchronizer tokens, `sql` tag, validation |
| Upload chunks → staging → documents | malware, oversized files, forged type | size limits by purpose, magic-byte sniffing, per-chunk encryption, scan in a worker, WORM originals |
| Lender API → gateway → providers | replay, scope creep, purpose drift | nonces + `created` window, token scopes ⊆ consent, `X-Purpose` check, consent read per call |
| Platform → messaging provider | sensitive data in messages | guard (static + runtime + DB CHECK), short links only, scam footer |
| Platform → lender webhooks | SSRF, spoofed receiver | approved URL only, HTTPS + mTLS, public IP only, RFC 9421 signature, per-consent order |
| Ledgers → checkpoints → witnesses | silent rewrite | hash chain, daily Ed25519 checkpoints published by hash, WORM segments, `audit:verify` |
| DB → backups | stolen backup | separate backup KEK, AES-256-GCM per file with plane + slot AAD, 35-day rotation |

## 4. Per-feature appendix (template, §1.4 I)

Copy this block for every new feature (module PRs reference it):

```
### Feature: <name> (module <key>, DESIGN §<n>)
- Assets: <data, keys, decisions>
- Entry points: <routes / API / jobs / events>
- Trust boundaries crossed: <listener → DB role, plane, vendor>
- STRIDE: S … / T … / R … / I … / D … / E …
- Controls: <guards, RLS, audit actions, rate limits, step-up, two-person>
- Tests: <file names>
- Residual risk + owner + review date:
```
