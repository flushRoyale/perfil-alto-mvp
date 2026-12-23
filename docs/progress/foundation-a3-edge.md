# foundation A3 - notifications, webhooks, HTTP, API gateway, authentication (progress)

Resume rule: continue from the first unticked item; never redo ticked items. Keep the build green between items.

## Checklist
- [x] 0. Read design sections (§3.1-3.2, §3.7, §5.6, §5.7, §5.10, §6, §8, §17, §19, §20.2-20.3, §21.1) + existing code
- [x] 1. security/: net (CIDR, client IP), csp, headers, csrf, rateLimit (memory + rate_take), botGuard, geoip, wafLite (+ tests headers/csrf/errors/rate-limits)
- [x] 2. http/: createApp(kind) chain, RouteBuilder + route inventory, CSRF, error handler, outbound (timeouts/breakers), listeners (web/partner/console/api mTLS/devtools)
- [x] 3. harness: test certs (node-forge, src/platform/security/pki.ts + test/harness/certs.ts), TLS client helpers (test/harness/tls.ts)
- [x] 4. tests: tls, headers, csrf, rate limits, error handler, outbound
- [x] 5. notify/: template registry, guard (static + runtime), GSM-7 renderer, footer, dispatcher + fallback, mock providers, short links, dev outbox, OTP_CODE/NEW_DEVICE_ALERT/ACCOUNT_LOCKED, notify.dispatch job, /hooks/mensajes (+ tests)
- [x] 6. webhooks/: dispatcher (mTLS client, RFC 9421, per-consent order, retries, A14), webhooks.dispatch job (+ tests webhooks)
- [x] 7. auth/borrower: sessions, devices + cooling-off, PIN service + lockout ladder, OTP, step-up + /s/confirmar/:id, pin proofs, staff-device marker, passkeys, logout (+ tests borrower-auth, step-up; borrower passkey test pending the software authenticator of item 8)
- [x] 8. auth/org: invites, WebAuthn (software authenticator in harness), sessions, fresh assertion, idle/absolute timeouts, permissions, /entrar, /invitacion/:token, /salir, OrgAuthService offboarding (+ tests org-auth, borrower-passkeys)
- [x] 9. http/api-gateway: cert mapping, IP allowlist, signature + nonce store, idempotency, /oauth/token, consentGuard E1, route registry E2, problem+json, metadata/JWKS, ApiContext (+ harness API client, tests api-gateway)
- [x] 9b. createEdge completed: api gateway + webhooks + devtools app + listen() + unservedRoutes() (+ test edge-listeners)
- [x] 10. docs/CONVENTIONS.md update (§3 table, §9.1 harness, §17-§24), design-deviations (7 A3 lines), final summary

## Decisions
- API gateway: per-route chain bodyLimit → interaction id (UUID, required on /v0, echoed) → mTLS (x5t#S256 → api_client_certs active + validity + client active) → IP allowlist (socket / trusted proxy) → block check → RFC 9421 (nonce INSERT as ctl_gateway, unique violation = replay) → per-client bucket (control rate_limit_buckets, ctl_gateway) → E1 → per-consent reads 60/h → handler (+ idempotency). /oauth/token: mTLS + IP + 30/min burst 10; no RFC 9421 signature required there (no bearer to bind; tls_client_auth) [deviation logged]. Metadata routes: TLS-level mTLS only.
- E1 order: invalid_token → cert_mismatch → token_expired → token type vs route (reporting tokens on consent routes = scope_not_granted) → consent status (revoked/completed/expired, read via token_lookup every call) → X-Purpose (missing = invalid_request) → X-Application-Ref (consent tokens) → route scopes ('any-granted' = ≥ 1 outbound scope). Denials audited as security.denied.lender (BO-B with the borrower when known; consent_revoked/expired visible to the borrower; else control). Token/signature/cert failures feed the auth-failure bucket (20 / 5 min → block 15 min + A20); ip_not_allowed raises A20 at once.
- Idempotency: in-process lock per (client, key); request hash SHA-256(method\npath\nContent-Digest); stored body sealed ENC(s:idem) with rowId '<api client id>:<key>'; replays answer with Idempotent-Replayed: true; 5xx/429 are not stored.
- ApiContext.recordAccess label = '<grantees.display_name> (sistema)', details.actor_ref from X-Actor-Ref (sanitized); readSections runs manifest providers for token ∩ requested scopes and needs EdgeDeps.readContext (stage A4).
- Org auth: all writes as ctl_system (§4.6 note); ctl_public only for org_invite_lookup / webauthn_challenge_lookup. Login = discoverable credential; the POST /entrar success answers 200 with a meta-refresh page to <web>/_marcar-equipo?t=…&next=<org home> (a 303 to another origin after a form POST would be blocked by CSP form-action 'self' in Chrome) [deviation logged]. Reauth (`?reauth=1`) on the same user updates fresh_assertion_at of the current session. A05: a login from another country than the user's last login within 2 h revokes all the user's sessions (incl. this one) and alerts. Invite acceptance creates org_users (active, mfa_enrolled_at) + credential + session in one ctl_system tx; officer_code generated for loan officers.
- OrgUserCtx.claims() = union of ctl_org claims + app_lender (lender) / app_staff (platform) / app_public promoter_user_id (gremio) claims, so one call fits every role.
- Org session rate limit (300/min) on the web plane: lnd:/stf:/pub: rate_take keys by org kind.
- Borrower auth: everything pre-auth runs as app_auth; logged-in writes as app_borrower; notifications to the account phone after login/lock as app_system (foundation code). Device revoked ⇔ status = 'revoked' OR revoked_at set (app_borrower can only set revoked_at). Session invalid when: revoked, idle (15 min)/absolute (12 h) passed, device cookie hash ≠ device_hash, device revoked, borrower deleted/locked, UA family changed (→ revoke + A05-b).
- PIN: charge-first (failed_count+1 in a short tx, Argon2 outside, then reset or ladder); per-device 10/15 min and per-IP-prefix 30/day via rate_take auth: keys (refusal = 'locked'); ladder from config.defaults.lockout (levels at 5, 8, 11; recovery at 14); ACCOUNT_LOCKED at the last level; audit login_failed per failure, locked per level. loginKnownDevice on a device not bound to the borrower → 'wrong_pin' without charging.
- requireConsentCapableDevice checks device (staff marker → A29, consent_capable_at → A30 counter, hold) but not the borrower status (consent_append_grant checks status active in the DB).
- Step-up: proof = completed + unused + unexpired row for session+device+action+hash; requireStepUp is for POST routes; consumers other than consent_append_grant call useStepUp(tx, proof, now); return_to is the request path (^/s/); after OTP success the browser goes back with a 303 GET (the module page shows the final confirm button).
- Signup sealing: FieldCrypto.sealWithPreparedKey (A1 file extended) seals borrowers.phone_enc with the prepared (not yet stored) borrower DEK, because borrower_keys references borrowers and app_auth cannot update phone_enc.
- Guards for modules: src/platform/auth/guards.ts delegates per request to the implementation the listener's session layer put in the request scratch (no global singleton).
- Short link /r/:code: unknown/expired → /entrar; /reclamos/… targets redirect directly; otherwise owner session → target, else /entrar?next=target.
- createApp(kind) global chain: requestId → hostCheck (421) → secureHeaders (nonce) → waf-lite → listener body cap → IP-prefix memory limiter → session (soft load); per route (RouteBuilder): bodyLimit(route) → csrf → guard → validation → handlers. Validated input via `validated(c)` (WeakMap; AppEnv is frozen).
- Origins are getters (`origin: () => string`) so tests on port 0 work; hostCheck and CSRF Origin compare against them.
- CSRF binding: 'sid:<session id>' or 'flow:<sha256(flow cookie)>'; pre-auth flow cookies: web __Host-pa_flow (Lax 2 h), partner __Host-pp_flow, console __Host-cs_flow, devtools __Host-dt_flow (Strict 10 min) [deviation: the org flow cookies are not in §6.5].
- Sec-Fetch-Site / Origin are checked when present (old browsers / scripts send neither); the token is mandatory.
- Error handler: 403 permission/not_found → 404 page + status 404; csrf.*, consent.*, auth.*, stepup.* 403s keep their own copy; 401 → /entrar?next=<validated path> (GET only); JSON when Accept is application/json only.
- Notify: both channels rendered + guarded at enqueue (SMS fallback can never be blocked later); the SMS fallback row is rendered at dispatch from the stored validated params + template version (deviation logged); guard also applies the DB backstop patterns to the uncut text; detector order money → phone → ci_like → digit_run (also spaced digits) → email → foreign_url → secret_word.
- Short links: notify.shortLink(tx, …) only reserves the code; it is inserted by notify_enqueue together with the notification that carries it (one per notification). A short_link param must be a code reserved in the same tx.
- enqueue({borrowerId}) decrypts borrowers.phone_enc under the caller role (app_borrower own, app_auth, app_system); lender/staff/public roles must notify through an app_system event handler.
- Org e-mail: enqueueOrgIn(tx, {templateId, toEmail, params}) (ctl_system tx) + enqueueOrg (own tx, contract); delivered by the notify.dispatch pass of the web plane through EmailSink (mock = outbox line channel 'email').

## Key files
- src/platform/webhooks/{signing,transport,dispatcher,index}.ts (enqueueWebhook, createWebhookDispatcher, httpsTransport, signWebhook)
- src/platform/http/edge.tsx (createEdge, loadEdgeTls, EdgeDeps/Edge)
- src/platform/http/api-gateway/{router,buckets,gateway}.ts (createApiGateway: app, register(routes), guards)
- test/harness/apiClient.ts (TestApiClient in-process or real mTLS; seedBancoAApiClient)
- src/platform/auth/org/{permissions,sessions}.ts, index.tsx (createOrgAuth: service, layer(app), registerRoutes(r, app), offboardSyncJob)
- test/harness/webauthn.ts (SoftwareAuthenticator, cborEncode, optionsFromHtml, hiddenValue)
- src/platform/auth/borrower/{deps,sessions,pin,otp,flows,passkeys,staffMarker,index}.ts, stepUp.tsx, routes.tsx; src/platform/auth/{guards,webauthn}.ts
- (createEdge first lived in edge.ts; now src/platform/http/edge.tsx)
- test/harness/{edge.ts (openTestEdge), borrowerFlows.tsx (mountTestAuthRoutes, signUp, loginKnown, loginNewDevice)}
- src/platform/notify/{gsm7,guard,templates,render,registry,outbox,service,dispatcher,hooks,index}.ts, providers/mockMessaging.ts
- src/platform/security/{net,csp,headers,csrf,rateLimit,botGuard,geoip,wafLite}.ts
- src/platform/http/{app,routeBuilder,inventory,context,cookies,flow,listeners,outbound}.ts, errors.tsx, views.tsx; src/platform/security/pki.ts
- test/harness/http.ts (TestBrowser cookie jar over app.request, socketEnv)

## Known issues
- `npm run check` still fails at its `npm audit` step (A1 issue; orchestrator decision pending).
- Control-plane `rate_limit_buckets` (API buckets: per client, per consent, auth failures, blocks) are never purged: ctl_gateway has no DELETE grant and ctl_system no grant at all on that table (policy matrix, A2). Rows grow with the number of consents read through the API.
- The org `/entrar` and `/invitacion/:token` GET pages insert a WebAuthn challenge per view (bounded only by the IP front limiter, 300/min); cleanup.ephemeral removes them 30 days after expiry.
- Foundation pages use the minimal `FoundationPage` (no UI kit yet) and reference `/static/app.css` and `/static/js/webauthn.js`, which stage A4 writes.

## LEFTOVER (for later stages)
- A4 (assembly): build PlatformServices and call `createEdge(...)` as in CONVENTIONS §24 (notify = edge.notify, borrowerAuth = edge.borrowerAuth.service, orgAuth = edge.orgAuth.service); pass `readContext` (platform + services) so `ApiContext.readSections` works, `fraud` (FraudFlagService: shared signup device → consent_device_velocity), `alerts`, `contingency`; mount module routes with `edge.apps[kind].routes(m.key)` + ModuleContext; register `edge.jobs()` (notify.dispatch, webhooks.dispatch, auth.offboard_sync) with the scheduler; `await edge.listen()` in main.ts after migrations; log `edge.unservedRoutes()` as the boot warning; `tools/setup.ts` writes var/certs with `createDevPki()` + `writeDevPki()` (src/platform/security/pki.ts) so `loadEdgeTls('var/certs')` finds them.
- A4 (UI kit / static): restyle the foundation pages (/s/confirmar/:id, /salir, org /entrar, /invitacion/:token, /salir, status pages) with the layouts; `<Csrf/>` renders `c.var.csrfToken` (and `botFormFields(c)` on signup forms); `static/js/webauthn.js` must read `form.webauthn-login` / `form.webauthn-register` `data-options` (JSON of PublicKeyCredential*OptionsJSON), call navigator.credentials.get/create, put the JSON response (base64url fields) into the hidden `credential` input and submit.
- A4 (devtools): the devtools app exists (home page only); add the outbox viewer (reads var/<plane>/outbox.jsonl; inbound WhatsApp simulation signs with `edge.provider.sign(body)` → POST /hooks/whatsapp), clock control, personas, KYC cheat sheet, webhook log, run-job buttons, and the `/m/:key/*` module mounts.
- A4 (settings): SettingsService.onApplied('org_user.role_grant', req) → `orgAuth.service.createInvite(tx, { orgId, email, roles, branchId, createdBy })` (payload written by orgAuth.invite).
- A4 (deploy): the HTTP :80 → HTTPS redirect listener of §5.10 for staging/pilot is not built (dev serves plain HTTP or `--https`).
- A4/console (alert rules over the data A3 writes): A06 concurrent geos (org_sessions.geo_country), A10 failed org logins (audit auth.org.login_failed), A11 PIN guessing (auth.borrower.locked / login_failed), A23 consent-denied lender calls (security.denied.lender), A27 late offboarding (org_users.offboard_requested_at).
- Policy matrix (Phase A only): consider ctl_gateway D on control `rate_limit_buckets` + a cleanup step (see Known issues).

## Next step
Stage A3 complete (all items ticked). Next: stage A4 picks up the LEFTOVER list (assembly in main.ts/createPlatform first).
