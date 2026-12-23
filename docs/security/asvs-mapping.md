# OWASP ASVS 4.0.3 mapping (§1.4 I; DESIGN §19.11)

Target: **L2 everywhere, L3 for authentication, sessions, consent and cryptography.** Each row names the code that
implements the requirement and the test that proves it. `nnXX` = the Phase C non-negotiable suites (`test/nonneg/`);
`foundation/*` = `test/foundation/*` (green in Phase A); module tests live in `src/modules/<key>/test/`. "Org" = lender,
gremio and staff users (passkeys only). Gaps and open items are listed in §15.

| Chapter | Level | Where (DESIGN) | Main tests |
|---|---|---|---|
| V1 Architecture, threat model | L2 | §0, §2, §3, `docs/security/threat-model.md` | architecture review (G03) |
| V2 Authentication | **L3** | §6 | `nn04`, `foundation/borrower-auth`, `pin`, `step-up`, `org-auth`, `borrower-passkeys` |
| V3 Session management | **L3** | §6.1, §6.2, §6.5 | `foundation/borrower-auth`, `org-auth`, `csrf` |
| V4 Access control | L2 (**L3 consent**) | §4.6, §7.10, §15 | `nn01`, `nn05`, `foundation/policy-matrix`, `rls-probes` |
| V5 Validation, sanitization, encoding | L2 | §19.4–19.5, §11 | `foundation/validation`, `jsx`, E2E XSS probes |
| V6 Stored cryptography | **L3** | §5 | `nn02`, `foundation/crypto-aead`, `crypto-envelope`, `kms`, `bidx`, `jcs` |
| V7 Errors and logging | L2 (**L3 audit integrity**) | §18, §19.7 | `nn06`, `foundation/audit`, `ledger`, `audit-verify`, `logging`, `errors` |
| V8 Data protection | L2 | §4.8, §10.10, §12.6 | `nn07`, `foundation/sw`, `headers` |
| V9 Communication | **L3** | §5.10 | `foundation/tls`, `edge-listeners`, `nn02` |
| V10 Malicious code | L2 | §19.10 | `foundation/static-checks`, `secrets-scan`, `audit-check` |
| V11 Business logic | L2 (**L3 consent**) | §7, §16.3 | `nn08`, `foundation/step-up`, `definer-fns`, consent module tests |
| V12 Files and resources | L2 | §10.8, §11 | `foundation/uploads`, `objects`, documents module tests |
| V13 API and web services | L2 | §8 | `foundation/api-gateway`, `signatures`, OpenAPI contract test (lender) |
| V14 Configuration | L2 | §3.6, §5.11, §19.2 | `foundation/boot`, `config`, `headers`, `tools` |

## V1 Architecture

| Req | Implementation | Test |
|---|---|---|
| 1.1.2 threat model per change | `docs/security/threat-model.md` + per-feature appendix | review |
| 1.2.2 / 1.2.3 authenticated components, least privilege | one DB role per caller kind via `withRole` (`SET LOCAL ROLE` + claims), mTLS for the API and webhooks | `foundation/db`, `policy-matrix` |
| 1.4.1 trusted enforcement points | RLS deny-by-default + `RouteBuilder` guards + API route registry (E2) | `rls-probes`, `api-gateway` |
| 1.6.1–1.6.4 key management | `docs/security/key-management.md`, vault/KMS (`src/platform/kms`), keys never in code | `kms`, `secrets-scan` |
| 1.8.1 data classification | inventory tags on every column (`src/platform/db/inventory.ts`, `docs/privacy/data-inventory.md`) | `schema` (0010/0030 checks) |

## V2 Authentication (L3)

| Req | Implementation | Test |
|---|---|---|
| 2.2.1 anti-automation | PIN ladder 5/+3/+3/+3, OTP attempts and resends, per-device and per-IP-prefix buckets, BotGuard on signup | `pin`, `rate-limits`, `borrower-auth` |
| 2.2.3 notify on credential events | NEW_DEVICE_ALERT, ACCOUNT_LOCKED, PHONE_CHANGED_OLD | `borrower-auth`, `notify-templates` |
| 2.2.4 phishing-resistant (L3) | org users: WebAuthn passkeys only, `userVerification: required`, origin-bound; no password or SMS path exists | `org-auth`, `nn04` |
| 2.2.6 / 2.2.7 replay resistance, intent | single-use WebAuthn challenges; OTP single use; step-up bound to `stepUpActionHash(action, params)` | `org-auth`, `step-up` |
| 2.4.1 / 2.4.5 credential storage | Argon2id (m 64 MiB, t 3) with pepper (vault) and `associatedData` = borrower id; never inside a transaction | `pin`, `crypto-*` |
| 2.5.x recovery | recovery case with liveness + officer/agent attestation, revokes devices/sessions/passkeys, 24 h hold | onboarding module tests |
| 2.7.2 / 2.7.3 / 2.7.6 OTP | 5 min (10 in contingency), single use, 6 random digits, `codeHmac('otp:'+challenge)` | `borrower-auth` |
| 2.9.1 cryptographic verifiers | WebAuthn ES256/EdDSA via `@simplewebauthn/server` | `org-auth`, `borrower-passkeys` |
| Borrower factors | PIN (knowledge) + device binding `__Host-pa_dev` (possession) + OTP on new device / sensitive actions; 24 h cooling-off (DB CHECK) | `nn04` |

## V3 Session management (L3)

| Req | Implementation | Test |
|---|---|---|
| 3.2.1 new token at login | `createSession` always rotates; flow cookies rotate at flow start | `borrower-auth` |
| 3.2.2 entropy | 256-bit tokens, SHA-256 in the DB | `borrower-auth`, `org-auth` |
| 3.3.1 logout | `revoked_at` + `Clear-Site-Data: "cache", "storage"` | `borrower-auth`, `org-auth` |
| 3.3.2 timeouts | borrower idle 15 min / absolute 12 h; partner idle 15 min, console 10 min, absolute 8 h | `borrower-auth`, `org-auth` |
| 3.3.4 view / terminate sessions | devices page (`devices.list/revoke`), `sessions.revokeAll`, offboarding | `borrower-auth`, `org-auth` |
| 3.4.1–3.4.5 cookie attributes | `__Host-` prefix, Secure, HttpOnly, Path=/, SameSite Lax (borrower) / Strict (org) | `csrf`, `headers` |
| 3.5.x token sessions (API) | 300 s consent/reporting tokens, certificate-bound (`cnf.x5t#S256`), revocable through the consent | `api-gateway` |
| 3.7.1 re-auth for sensitive actions | borrower step-up (PIN + OTP); org fresh assertion ≤ 5 min | `step-up`, `org-auth` |

## V4 Access control

| Req | Implementation | Test |
|---|---|---|
| 4.1.1 / 4.1.3 / 4.1.5 server-side, least privilege, fail closed | RLS forced on every table, `policyMatrix.ts` (generated grants), missing permission ⇒ the 404 page | `policy-matrix`, `rls-probes`, `errors` |
| 4.2.1 IDOR | RLS own / `lend(t)` / `stf`, per-lender applicant ids, unknown ≡ unconsented ⇒ same 404 | `rls-probes`, `api-gateway` |
| 4.2.2 CSRF | synchronizer token bound to session or pre-auth flow + `Origin` + `Sec-Fetch-Site` | `csrf` |
| 4.3.1 MFA for administration | passkeys for every org user; G08 auto-check (100 % MFA) | `org-auth`, `gates` |
| 4.3.3 step-up for high value | step-up actions (`consent.grant`, `pull.authorize`, `account.delete`, …); two-person settings and gate approvals | `step-up`, `settings`, `gates` |
| Consent (L3) | E1 token guard, E2 route registry, E3 branch scope, E4 RLS + `access_logged()`, E5 DEK under the caller's role, E6 providers, E7 webhooks while effective, E8 integrity audit | `nn01`, `lender-access`, `api-gateway`, `rls-probes` |

## V5 Validation, sanitization and encoding

| Req | Implementation | Test |
|---|---|---|
| 5.1.3 / 5.1.4 allowlist validation, typed data | strict `v.object` schemas on every route (unknown keys rejected), NFC + control/bidi stripping, `checkJsonLimits` | `validation` |
| 5.2.x sanitization | display copies strip active content (documents module); no HTML from users | documents module tests |
| 5.3.3 output encoding | Hono JSX auto-escaping; `raw()` / `dangerouslySetInnerHTML` forbidden (static check) | `jsx`, `static-checks` |
| 5.3.4 parameterized queries | only `sql`-tagged statements are accepted by `Tx`; untagged SQL template literals fail the static check | `db`, `static-checks` |
| 5.5.x deserialization | JSON only, depth ≤ 10, arrays ≤ 1 000, body limits per route | `validation`, `rate-limits` |

## V6 Stored cryptography (L3)

| Req | Implementation | Test |
|---|---|---|
| 6.1.1–6.1.3 regulated data encrypted | `ENC(b)` / `ENC(s:…)` on every `*_enc` column (inventory `enc=b|s`), objects per-object DEKs | `nn02`, `schema` |
| 6.2.1 fail securely | GCM tag failures ⇒ `IntegrityError`; no fallbacks | `crypto-aead` |
| 6.2.2 / 6.2.3 / 6.2.5 algorithms and modes | AES-256-GCM only, random 12-byte IVs, AAD row binding; static check forbids other ciphers and ECB | `crypto-aead`, `static-checks` |
| 6.2.6 nonces unique | `randomBytes(12)` per seal | `crypto-aead` |
| 6.3.1–6.3.3 CSPRNG | `node:crypto` only; `Math.random` forbidden (static check) | `static-checks`, `ids` |
| 6.4.1 / 6.4.2 secret management | vault (dev) / KMS-HSM (prod); keys never logged; zero-filled on exit | `kms`, `logging`, `secrets-scan` |
| Blind indexes | HMAC-SHA256 per plane with normalizers; IP keys rotate daily | `bidx`, `planes` |

## V7 Errors and logging

| Req | Implementation | Test |
|---|---|---|
| 7.1.1 / 7.1.2 no secrets or personal data in logs | redacting logger (key pattern + digit runs), ids only | `logging` |
| 7.1.3 / 7.2.x security events | audit actions for every login, failure, consent event, admin action and config change | `audit`, `nn06` |
| 7.3.3 log integrity (L3) | per-plane hash chains, signed daily checkpoints, WORM segments, published hashes, `audit:verify` | `ledger`, `audit-verify`, `tools` |
| 7.4.1 generic errors | Spanish message + request code only; problem+json without internals | `errors` |

## V8 Data protection

| Req | Implementation | Test |
|---|---|---|
| 8.1.1 / 8.2.1 no caching of sensitive pages | `Cache-Control: no-store` on `/s/*`, auth pages, partner/console/api/devtools; the SW never writes personal pages | `headers`, `sw` |
| 8.2.3 cleared after session | `Clear-Site-Data` at logout | `borrower-auth`, `org-auth` |
| 8.3.1 sensitive data not in URLs | short links carry opaque codes; API ids are `apl_` HMACs | `api-gateway`, `notify-guard` |
| 8.3.4 / 8.3.8 classification, retention | inventory tags, `RETENTION` (single source), cleanup and purge jobs | `schema`, `jobs` |
| 8.3.5 access to sensitive data audited | `recordDataAccess` before any lender / staff read (RLS requires it) | `nn06`, `rls-probes` |

## V9 Communication (L3)

| Req | Implementation | Test |
|---|---|---|
| 9.1.1–9.1.3 TLS everywhere, strong suites, latest TLS | TLS ≥ 1.2, AEAD suites, TLS 1.3 negotiated; HSTS; plain HTTP only redirects (staging/pilot) | `tls`, `edge-listeners` |
| 9.2.1–9.2.3 authenticated server connections | mTLS for the API (client CA) and webhooks (our client cert, lender CA, `servername`) | `tls`, `webhooks` |

## V10 Malicious code

| Req | Implementation | Test |
|---|---|---|
| 10.1.1 code analysis | `tools/static-checks.ts` (20 rules) inside `npm test` | `static-checks` |
| 10.3.2 component integrity | exact pins, `package-lock.json`, `ignore-scripts`, `tools/audit-check.ts` with reviewed exceptions, release manifest + SBOM | `audit-check`, `tools` |

## V11 Business logic (L3 for consent)

| Req | Implementation | Test |
|---|---|---|
| 11.1.1 sequential steps | server-side state machines (onboarding step, consent drafts, upload sessions) | module tests |
| 11.1.2 / 11.1.4 limits and anti-automation | `rate_take` buckets per role prefix, velocity checks keyed by HMACs | `rate-limits` |
| 11.1.6 TOCTOU | consent state read on every API call; single-use step-up and PIN proofs consumed in the same transaction | `step-up`, `api-gateway` |
| 11.1.7 / 11.1.8 monitoring | alert catalog A01–A30 with dedupe, SIEM sink, on-call e-mail; drill (G09) | `alerts`, `tools` |

## V12 Files and resources

| Req | Implementation | Test |
|---|---|---|
| 12.1.1 size limits | per purpose (KYC 2 MB, documents 5 MB PDF / 4 MB images), 128 KB chunks, listener caps | `uploads` |
| 12.2.1 type validation | magic-byte sniffing must equal the declared type | `uploads` |
| 12.3.1 / 12.3.2 path traversal | object keys validated (`seg(/seg)*`, no `..`); no user-supplied paths | `objects` |
| 12.4.1 / 12.4.2 storage outside webroot, AV | object store under `var/data/<plane>/objects`, malware scan in a worker | `objects`, documents module tests |
| 12.5.2 / 12.6.1 serving and SSRF | display copies with `Content-Security-Policy: sandbox`; no user URL is ever fetched | `headers`, `outbound` |

## V13 API and web services

| Req | Implementation | Test |
|---|---|---|
| 13.1.3 no sensitive data in URLs | opaque ids, purpose and application ref in headers | `api-gateway` |
| 13.1.4 authorization at URI and resource level | E2 registry (auth, purpose, scopes per route) + RLS | `api-gateway`, `rls-probes` |
| 13.2.1 / 13.2.5 methods and content types | declared methods only; JSON content type enforced | `api-gateway` |
| 13.2.6 message integrity | RFC 9421 signatures with `content-digest`, nonces, `created` window | `signatures`, `api-gateway` |
| Idempotency | `Idempotency-Key` required on POST, 24 h store | `api-gateway` |

## V14 Configuration

| Req | Implementation | Test |
|---|---|---|
| 14.1.x build | exact dependency pins, release manifest (file hashes + signature) verified by the pilot boot | `tools` |
| 14.2.1 / 14.2.2 updated, minimal components | audit gate; devtools only in dev (boot refusal otherwise) | `audit-check`, `config` |
| 14.3.2 debug off | stacks only in dev; generic error pages | `errors`, `logging` |
| 14.4.x security headers | exact CSP with nonces, `frame-ancestors 'none'`, nosniff, Referrer-Policy, Permissions-Policy, HSTS | `headers` |
| 14.5.x request validation | Host must equal the listener origin (421) | `headers`, `edge-listeners` |
| Boot refusals | key material in env/config, vault placement and permissions, pilot with LocalKms/mocks/devtools, NO-GO gates, unapproved texts/params, synthetic rows, release manifest | `boot`, `config`, `platform` |

## 15. Known gaps and deviations

- **Borrower PIN (V2.1)**: 6 digits is not an ASVS password; it is one factor of PIN + device binding + OTP for sensitive
  actions, with a lockout ladder and Argon2id + pepper. Accepted for the pilot population (field usability), §6.1.
- **Revocation checking (V9.2.4)**: dev certificates have no OCSP/CRL; production lender certificates are rotated and revoked
  through two-person `settings_change_requests` (§5.9).
- **node-forge advisory**: excepted until 2026-11-13 with the `forge_verify` static rule as mitigation (key-management §6).

## 16. ASVS 5.0 cross-walk

| ASVS 4.0.3 chapter | ASVS 5.0 chapter(s) |
|---|---|
| V1 Architecture | V15 Secure Coding and Architecture |
| V2 Authentication | V6 Authentication |
| V3 Session management | V7 Session Management |
| V4 Access control | V8 Authorization |
| V5 Validation, sanitization, encoding | V1 Encoding and Sanitization, V2 Validation and Business Logic |
| V6 Stored cryptography | V11 Cryptography |
| V7 Errors and logging | V16 Security Logging and Error Handling |
| V8 Data protection | V14 Data Protection |
| V9 Communication | V12 Secure Communication |
| V10 Malicious code | V15 Secure Coding and Architecture (dependencies) |
| V11 Business logic | V2 Validation and Business Logic |
| V12 Files and resources | V5 File Handling |
| V13 API and web services | V4 API and Web Service, V9 Self-contained Tokens, V10 OAuth and OIDC (token endpoint) |
| V14 Configuration | V13 Configuration, V3 Web Frontend Security (headers, CSP, cookies) |
