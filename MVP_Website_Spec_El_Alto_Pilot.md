# MVP Spec — Consent-Based Credit Data Website (El Alto Pilot)

| | |
|---|---|
| **Version** | 0.1 — draft for team review |
| **Date** | October 12, 2026 |
| **Pilot market** | El Alto, Bolivia — informal merchants who accept QR payments (Profile B) |
| **Anchor lender** | Banco A (target), 1–2 El Alto branches |
| **Regulatory path** | ASFI fintech license (ETF), "Tecnologías Empresariales" category, through ASFI's sandbox (ECP) — pending counsel |
| **Priority order** | **1. Security & consent → 2. Verified data → 3. Lender workflow → 4. Growth features** |

> Not legal advice. Every regulatory point in this document must be confirmed by Bolivian counsel before launch.

---

## 0. Summary

- **What we're building:** a mobile-first website where El Alto merchants build a verified financial profile once and share it, only with their explicit consent, with Banco A.
- **Why security comes first:** we will hold IDs, selfies, income and debts of people with little financial protection. One breach or one case of coerced consent would destroy user trust, the Banco A partnership and our license application. **Security gates block launch. Missing features don't.**
- **What the MVP does *not* do:** no credit score shown or sold (that's credit bureau activity until counsel/ASFI say otherwise), no lending, no second lender, no Paraguay, no property titles.
- **What success looks like:** merchants complete verified profiles, Banco A uses them in real decisions, and Banco A reports repayments back every month.

---

# PART 1 — SECURITY (TOP PRIORITY)

## 1.1 Why security is requirement #1

1. **We are a target.** Identity, biometric, income and debt data on vulnerable people, all in one place, is exactly what attackers look for.
2. **Trust is the product.** Lenders pay for data they can trust. Merchants share only if they feel safe, and trust in institutions in El Alto is low after the 2026 protests.
3. **It's the law and the license.** ASFI's fintech (ETF) rules require encrypted data, robust authentication, access logs and mutually authenticated APIs. They also ban transferring personal data without express consent.
4. **It's how we become the standard.** Bolivia has no general data protection law. If we adopt international standards voluntarily, our rules can become the template for open finance.

## 1.2 The 12 non-negotiables

Every rule must be testable. If one fails, we don't launch.

| # | Rule | How we verify |
|---|---|---|
| 1 | **No data leaves without valid consent.** Every lender request carries a consent token that is specific (which data), tied to a purpose, unexpired and unrevoked. Enforced in code at the API gateway, not just in policy. | Automated tests; 100% of lender calls carry a valid token |
| 2 | **Encrypt everything.** TLS 1.2+ (1.3 preferred) in transit; AES-256 at rest; extra field-level encryption for ID numbers, income, debts, documents and selfies. | Configuration scans; pen test |
| 3 | **Separate databases and keys** per country and per profile (A/B), as in the original brief. The MVP runs only `BO-B` (Bolivia, Profile B). | Architecture review |
| 4 | **Strong login for everyone.** Staff and lender users: phishing-resistant MFA (passkeys or security keys). Borrowers: PIN + device binding + one-time code for sensitive actions. | 100% MFA coverage report |
| 5 | **Least privilege, no standing access.** Staff can't browse personal data. Emergency access needs approval and is logged. | Quarterly access review |
| 6 | **Log every access** (who, what, when, why, consent ID) in tamper-evident storage. Borrowers can see who viewed their data. | Log completeness tests |
| 7 | **Collect the minimum.** Raw selfies are deleted after the verification window. We never collect or model ethnicity, language, religion, politics or protest participation. | Data inventory review |
| 8 | **Only the borrower can consent.** Not the loan officer, not the gremio leader, not family. Confirmation always happens on the borrower's own phone, with their PIN. | Flow tests; field audits |
| 9 | **Documents are hashed at upload and stored write-once.** An uploaded document is never labeled "Verified" without a check at the source. | Integrity tests |
| 10 | **No sensitive data over WhatsApp or SMS.** Messages carry only notifications and links to logged-in pages. | Template review |
| 11 | **Independent pen test passed** (0 open critical/high findings) before any real user data enters the system. | Pen test report |
| 12 | **Incident response ready.** 72-hour target for notifying affected users and the regulator. We voluntarily adopt the standard in Paraguay's new data law (Ley 7593). | Tabletop exercise completed |

## 1.3 Threat model — El Alto pilot

| Threat | What it looks like here | Key controls |
|---|---|---|
| Identity fraud | Someone uses another person's cédula (CI), a fake CI, or a deepfake selfie | Liveness check, document authenticity check, face match, duplicate detection (same CI, face or phone), human review queue |
| Account takeover | SIM swap; a shared family phone; someone watching the PIN at a market stall | Device binding, PIN, one-time code on a new device or for consent, cooling-off period after a phone change, alerts on new devices |
| Coerced or fake consent | A moneylender, relative or pushy officer makes the borrower share | Borrower-only confirmation on their own phone, plain-language consent, revoke anytime, receipts, "report abuse" button, flags when many consents come from one device |
| Document forgery | An edited PDF bank statement; a fake payment screenshot | Hash at upload, PDF forensics, cross-check against QR totals, data tiers, pull from the source when possible |
| Gaming the data | Fake self-reports; circular QR payments to inflate income; colluding pasanaku groups | Verified data outweighs self-reports, round-trip payment detection, anomaly flags; penalty = tier downgrade (no fines) |
| Lender misuse | Pulling profiles without consent, bulk scraping, reusing data for other purposes | Consent-bound tokens, a purpose on every call, rate limits, anomaly alerts, contract penalties, lender access reviews |
| Insider threat | Staff browsing or selling profiles | Role-based access, data masked by default, unmasking requires a reason and is logged, approved emergency access only, alerts, background checks |
| Central breach | Cloud misconfiguration, leaked keys, a vulnerable dependency | Network isolation, managed keys (KMS/HSM), secrets vault, firewall (WAF), dependency scanning, monitoring, pen tests |
| Impersonation scams | A fake WhatsApp account: "pay Bs 100 to unlock your loan" | Verified WhatsApp Business account, scam warnings on the site and in messages ("we never ask for your PIN or money"), monitoring for lookalike domains |
| Improper data demands | Requests for user data outside legal process | Legal-request policy: only valid orders under Ley 393's exceptions, counsel reviews each one, every request logged |
| Loss of service | Blockades (50+ days reported in 2026), power or network cuts | Lightweight web app that tolerates bad connections, SMS fallback, hosting outside the area, a blockade runbook |
| Field device loss | An officer's tablet stolen at a market | Device management (MDM), full-disk encryption, remote wipe, no personal data on the device beyond a short-lived encrypted cache |

## 1.4 Security controls by layer

### A. Login and accounts

**Borrowers**
- Register with phone number + one-time code (SMS or WhatsApp authentication message), then set a 6-digit PIN.
- The account is bound to the device. A new device needs one-time code + PIN and waits 24 hours before it can grant consent.
- Use passkeys where the phone supports them.
- Step-up check (PIN + one-time code) to grant consent, change phone number or download the full certificate.
- Revoking consent is easy: PIN only, one tap. Safety actions must never be harder than risky ones.
- Account recovery happens only in person with the CI (at a partner branch or gremio desk) or by repeating the liveness check. **Never** through WhatsApp chat alone.
- Lockout after repeated wrong PINs; bot protection on signup.

**Loan officers, lender users and staff**
- Single sign-on with phishing-resistant MFA (security keys or passkeys).
- Named accounts only, no shared logins.
- Short sessions with automatic logout when idle.

### B. Identity verification (KYC)

- Capture the CI (front and back) and a selfie with liveness detection: passive by default, an active challenge when risk is high.
- Checks: document authenticity, face match, liveness, and duplicates across all profiles.
- Low-confidence results go to a human review queue. Rejections need two reviewers.
- NIT (tax ID) is optional. The brief asked for it, but many informal merchants don't have one.
- **Biometrics:** keep the match result and the vendor reference. Raw selfie and ID images are encrypted and auto-deleted after the verification and dispute window (proposed 90 days, confirm with counsel). They are never used for anything else.
- Later: explore official identity checks. SEGIP (which issues the CI) has no public verification service we could confirm, so ask Banco A how it verifies. Also explore AGETIC's Ciudadanía Digital login.

### C. Encryption and keys

- In transit: TLS 1.2 minimum, 1.3 preferred; HSTS on every domain.
- At rest: AES-256 on all databases, backups and file storage.
- Field-level encryption for CI number, NIT, phone, income figures, obligations, documents and selfies.
- Envelope encryption with cloud KMS; HSM-backed root keys.
- Separate key hierarchies per country database and per profile database.
- CI numbers stored as keyed hashes ("blind index") for duplicate checks, so lookups never expose the number.
- Secrets live in a vault, never in code or config files. Keys rotate yearly and after any incident.

### D. Consent ledger (the core of the product)

Each consent record contains: borrower, grantee (lender), data scopes (by data type and tier), purpose (e.g., "evaluate loan application #123"), duration (default: 30 days or one application, whichever ends first), status, the version of the consent text shown, how it was confirmed (PIN + device), timestamp, and a hash of the previous record.

Rules:
- **Append-only and tamper-evident:** records form a hash chain, with signed daily checkpoints.
- **Deny by default:** the API gateway rejects any lender call without a valid consent token.
- **Revocation takes effect immediately** and notifies the lender by webhook.
- The borrower gets a receipt (WhatsApp/SMS link) for every grant, access and revocation.
- Consent records can be exported as the archive of written authorizations that ASFI expects credit bureaus to keep.
- **Banco A data pulls:** Ley 393 (Art. 472) lets a bank release client data to whoever the client authorizes. Co-draft the authorization text with Banco A's legal team so their compliance accepts it.
- Plain Spanish, short sentences, icons. Test an Aymara audio explanation with the gremio.

Example consent screen (Spanish UI copy):

> **Vas a compartir con Banco A:**
> - Tus ingresos por QR de los últimos 6 meses — *Verificado*
> - Las deudas que declaraste — *Declarado por ti*
>
> **Para qué:** evaluar tu solicitud de crédito
> **Por cuánto tiempo:** 30 días
> Puedes cancelar cuando quieras en **Mis datos**.
>
> [ Confirmar con mi PIN ]

### E. Lender API and portal

- **Mutual TLS** between our gateway and Banco A. ASFI requires this for API partnerships, along with encryption, secure development and fault tolerance.
- OAuth 2.0 client credentials plus short-lived access tokens, each tied to a consent and limited to the data the borrower approved.
- Signed requests and webhooks, IP allowlisting, per-lender rate limits, idempotency keys, versioned API.
- Use the OpenID **FAPI 2.0** security profile (the open banking API standard) as the reference design. That helps when we pitch our format as Bolivia's standard.
- Alerts on unusual volume, e.g., a lender pulling 10× its normal daily number of profiles.
- **Portal:** single sign-on + MFA; roles for loan officer, risk manager and lender admin. Officers see only applicants who consented to their institution. Exports are off by default and watermarked when enabled.
- **Repayment reports** from Banco A arrive signed and are accepted only for loans whose borrower authorized reporting at onboarding.

### F. Document integrity (answers the brief's question: how do lenders know documents weren't altered?)

Incoming documents:
- Accept only PDF, JPG or PNG within size limits; scan for malware; strip active content from PDFs before displaying them.
- SHA-256 hash at upload; the original goes into write-once (object-lock) storage.
- Forensic checks: metadata, edit history, font and layout anomalies, and whether statement totals match the QR history.
- An uploaded document stays **"Self-reported (document attached)"** until it's confirmed at the source.

Outgoing documents (the income certificate):
- Digitally signed PDF using a Bolivian certified digital signature. The public certifier moved from ADSIB to AGETIC in 2026, and private certifiers also exist; confirm the current provider.
- A QR code links to a verification page that checks the document's hash. The page shows only "authentic / not authentic" plus minimal data, and requires the borrower's share code.

### G. Access control (staff and partners)

| Role | Can see | Can't |
|---|---|---|
| Borrower | Own profile, consents, access log | — |
| Gremio promoter | Whether the people they helped finished signing up | Any personal data |
| Loan officer (Banco A) | Applicants who consented to Banco A, within that consent's scope | Anyone else; bulk export |
| Lender risk manager | Consented applicants; portfolio-level stats | Unconsented data |
| Verification reviewer | Items in their own review queue | Search the full database |
| Support agent | Masked data by default; unmasking requires a reason and is logged | Export |
| Engineer | No production personal data; emergency access only with approval | Standing access |
| Security officer | Logs and alerts | Change data |

Also: separation of duties (nobody can both deploy code and edit production data), quarterly access reviews and same-day offboarding.

### H. Logging, monitoring and audit

- Log logins and failed attempts, consent events, every data access (by staff or lender), admin actions and configuration changes. ASFI requires logs of access, access attempts and activities.
- Logs go to tamper-evident, write-once storage. Set retention with counsel; a past ASFI rule had credit bureaus keep data 10 years, which is a reasonable reference point.
- Alerts for unusual lender volume, mass exports, new admin accounts, off-hours access, repeated failed logins and impossible travel.
- Borrowers see their own access log, e.g., "Banco A vio tus ingresos el 12/10 a las 10:32".

### I. Secure development

- Target **OWASP ASVS Level 2** for the whole app and **Level 3** for login, consent and cryptography. Follow the **OWASP API Security Top 10**.
- A threat model for every new feature; mandatory code review; static analysis, dependency scanning and secrets scanning; dynamic scans on staging; infrastructure-as-code scanning; signed builds and a software bill of materials (SBOM).
- No production data in development or testing. Synthetic data only.
- Independent pen test before the pilot and after major changes; a bug bounty after the pilot.
- Patch deadlines: critical within 7 days, high within 30 days.

### J. Infrastructure

- A cloud provider with SOC 2 / ISO 27001 certification. **Confirm the hosting region with counsel**, including whether ASFI requires local hosting or authorization to process data abroad.
- Separate accounts for production, staging and development, and a separate data plane per country.
- Private networks, no public database endpoints, WAF and DDoS protection, least-privilege IAM with short-lived credentials, all infrastructure defined as code.
- Encrypted backups across availability zones, with restores tested monthly. Targets: lose at most 15 minutes of data (RPO) and recover within 4 hours (RTO).

### K. Fraud and data-quality monitoring

- Duplicate identity checks (CI, face, phone, device).
- Velocity checks, e.g., many signups from one device or location within minutes.
- Round-trip detection: money cycling between the same accounts to fake QR income.
- Self-reports flagged when they conflict with verified data.
- Penalty for false information: downgrade the data tier and flag the profile. No fees or fines, per our earlier decision.

### L. Privacy by design

- Purpose limitation: data is used only for the purpose the borrower consented to.
- A data inventory listing every field, why we collect it and how long we keep it.
- Borrower rights: see, correct, download (portability), revoke and delete, except records we must legally keep.
- No selling data. No marketing use without a separate opt-in.
- No sensitive attributes in any model, and location is never used as a proxy for protest areas.
- Loans reprogrammed under DS 5630 (the June 2026 blockade relief decree) are never penalized. Shock periods are flagged so missed payments are read in context.
- Every ceiling result comes with plain-language reasons.

### M. Field operations

- Officer tablets and phones are enrolled in device management: encryption, screen lock, remote wipe, and no personal data beyond a short-lived encrypted cache.
- Assisted mode: the officer guides, but the borrower completes identity steps and consent on their own phone.
- Market signup days: staff wear ID badges, use privacy screens, never photograph documents on personal phones and never use paper forms.

### N. Incident response and continuity

- A written incident response plan with roles, severity levels and Spanish notification templates.
- 72-hour target for notifying affected users and the regulator (per ASFI rules).
- A tabletop exercise before launch, then every 6 months.
- A business continuity and disaster recovery plan, plus a runbook for blockades and protests.
- An **orderly exit plan**, which ASFI requires for sandbox entry: how users get their data and lenders are notified if the pilot stops.

### O. Vendors

- Due diligence on the KYC vendor, cloud provider, WhatsApp provider, SMS provider and digital-signature certifier: certifications, data location, subprocessors, breach-notification clauses and signed data processing agreements.
- Share the minimum data with each vendor and review them yearly.

### P. Governance

- A named security owner from day one. A part-time (fractional) CISO is fine for the pilot.
- The policies ASFI's fintech rules require: information security, cybersecurity, data protection, integrated risk management and internal control, plus an external audit.
- A risk register reviewed monthly, staff training on phishing and data handling, and background checks for anyone with data access.

## 1.5 Security launch gates (go / no-go)

The pilot does not start with real users until every box is checked:

- [ ] ASFI sandbox no-objection letter received (or written counsel sign-off on the operating model)
- [ ] Independent pen test passed, with 0 open critical/high findings
- [ ] Threat model and data protection impact assessment reviewed
- [ ] Consent flow tested with real El Alto merchants: they can explain back what they shared, with whom, and how to cancel
- [ ] Banco A security and legal review passed; data clauses signed
- [ ] Incident response tabletop completed
- [ ] Backup restore tested
- [ ] 100% MFA for staff and lender users
- [ ] Logging and alerts live and tested
- [ ] Vendor data processing agreements signed
- [ ] All officer devices enrolled in device management

## 1.6 ASFI fintech (ETF) rules → our controls

Source: ASFI's *Reglamento para Empresas de Tecnología Financiera* (RNSF, Libro 1°, Título II, Capítulo XI).

| ASFI requirement | Where we cover it |
|---|---|
| Encrypt stored and transmitted data | 1.4 C |
| Robust identification and authentication, auditable and traceable | 1.4 A, H |
| Logs of access, access attempts and activities | 1.4 H |
| Partner APIs: mutual authentication, encryption, secure development, fault tolerance | 1.4 E, I, J |
| Partner contracts covering data security, confidentiality, fraud, anti-money-laundering, liability, fees, disputes and term | Banco A agreement (Phase 0) |
| Complaint channel on the website or app | Flow F10 |
| Free access for consumers to their own records | Flow F5 |
| Verify consumer identity and legal capacity | 1.4 B |
| Integrated risk management, internal control, external audit | 1.4 P |
| Data protection policies following national rules and international references | 1.4 L, P |
| Anti-money-laundering rules from the UIF (financial intelligence unit) | Confirm scope with counsel |
| Confidentiality of financial information under Ley 393 | 1.4 D, G |
| **Prohibited: transferring personal data without express consent** | 1.4 D (deny by default) |
| Sandbox: security controls, information flow, architecture, contingency and exit plans, test protocol | Section 3.2 |

---

# PART 2 — PRODUCT

## 2.1 Pilot context

- **Where:** El Alto. **Who:** informal merchants who accept QR payments (Profile B).
- **Anchor lender:** Banco A, 1–2 El Alto branches.
- **How users arrive:** Banco A loan officers (assisted signup), one gremio (market signup days) and WhatsApp links into the website. Not paid marketing.
- **MVP goal:** prove that (1) merchants complete verified profiles, (2) Banco A uses them in real decisions, (3) Banco A reports repayments monthly, and (4) profiled borrowers repay at least as well as Banco A's comparable clients.

## 2.2 Scope

| In the MVP | Not in the MVP (and why) |
|---|---|
| Mobile-first website (installable web app) for borrowers | Native iOS/Android apps — later |
| Assisted signup mode for loan officers and gremio days | Paid marketing campaigns — later |
| Identity verification (CI + selfie + liveness) | Official SEGIP or Ciudadanía Digital checks — explore |
| QR income from uploaded statements + Banco A data pull (with consent) | Direct integrations with other banks and wallets — after the pilot |
| Self-reported obligations (pasanaku, supplier credit, family loans) and essential expenses | Our own pasanaku app — partner with Sommos instead |
| A data tier on every item | Self-report bonds or insurance — decided against |
| Signed income certificate with a verification page | Property titles / Profile A — politically sensitive now; later |
| Consent, access log, revoke, download, delete | Credit score shown or sold — bureau activity; internal shadow score only |
| Affordability ceiling v0 | A second lender — after pilot results |
| Lender portal + API for Banco A, including repayment reporting | Paraguay — after the traction gates |
| A path for rejected applicants to rebuild and reapply | Lending or payments by us — never (keeps us neutral) |
| Review console, support and complaints | |

## 2.3 Data tiers

We keep the three labels from the original brief:

| Tier | Meaning | MVP examples |
|---|---|---|
| **Verified** | Confirmed at the source | Banco A account data pulled with consent; KYC vendor identity result |
| **Self-reported** | Stated by the borrower; may carry a document that passed integrity checks ("document attached") | Pasanaku contributions, supplier credit, essential expenses; uploaded statements from other banks |
| **Third-party / global** | External reports or benchmarks | Sector income ranges; inflation data used in the ceiling |

Self-reports never override verified data. Lenders always see the tier next to each value.

## 2.4 Core flows

Each flow lists the main steps, what "done" means, and the security requirements.

### F1. Signup and identity
- **Steps:** open a link (WhatsApp, market poster QR, or officer) → phone + one-time code → set PIN → photo of CI front and back → selfie with liveness → result (verified / under review / failed, with the reason) → basic info (name pre-filled from the CI, type of business, market or gremio).
- **Done when:** a merchant finishes in ≤ 10 minutes on a low-end Android phone over 3G, and can resume where they left off after an interruption.
- **Security:** duplicate CI, face or phone goes to review; raw images are encrypted and scheduled for deletion; nothing stays on the device after logout.

### F2. Build the profile
- **Income:**
  - Banco A clients authorize a pull of their QR and account history (consent per 1.4 D).
  - Everyone else uploads monthly statements (PDF) from their bank or wallet app. A parser extracts QR income and shows a summary: monthly median, best month, worst month.
- **Obligations:** a guided form covering pasanaku (group size, contribution, frequency, whether they've already received their turn), supplier credit, family or informal loans, and existing bank loans.
- **Essentials:** household size, rent or anticrético, food, school, transport, with benchmark hints.
- **Done when:** the borrower sees what we found, can correct or flag errors, and sees the tier on every item.
- **Security:** uploads go through the 1.4 F pipeline; parsing runs in isolated workers; each extracted value links to its source document's hash.

### F3. Income certificate ("Constancia de ingresos")
- Built from Verified data and from self-reported data with documents attached. Shows tier labels. Valid for 30 days.
- The borrower shares it by link or QR with a share code. Any lender, supplier or landlord can check it's authentic at `/verificar`.
- **Security:** digitally signed; the verification page shows minimal data and requires the share code; every verification is logged and visible to the borrower.

### F4. Share with Banco A (consent)
- The borrower picks the lender (only Banco A in the MVP), sees exactly what is shared, why and for how long, confirms with their PIN on their own phone, and gets a receipt.
- In assisted mode, the officer's screen shows "waiting for the client's confirmation" until the borrower confirms on their phone.
- **Security:** creates a consent token that is limited in scope, expires, and stops working the moment it's revoked.

### F5. My data
- Active consents (with revoke), access log, download my data (JSON + PDF), correct data, delete account.
- **Done when:** revoking takes ≤ 3 taps and the access log updates in near real time.
- **Security:** download needs a step-up check. Deletion keeps only what the law requires (consent records and logs, per policy) and removes everything else.

### F6. Lender portal (Banco A)
- **Loan officer:** enters a share code or receives an applicant through consent → sees the profile within the consent's scope (tiers visible), the certificate and the ceiling → records a decision (approved / rejected / needs info) with a reason code.
- **Risk manager:** a pilot dashboard with applications, approvals and repayment status.
- **Done when:** recording a decision takes ≤ 2 minutes.
- **Security:** per 1.4 E and G.

### F7. Repayment reporting (the feedback loop)
- Each month, Banco A reports every pilot loan's status: on time / late (days) / missed / reprogrammed under DS 5630 / paid off.
- MVP channel: API, or a signed CSV upload through the portal.
- **Done when:** ≥ 95% of pilot loans are reported every month.
- **Security:** signed submissions; accepted only for loans whose borrower authorized reporting at onboarding.

### F8. Rejected → rebuild → reapply
- With the borrower's consent, Banco A refers a rejected applicant. The borrower gets a 3–6 month plan: keep collecting by QR, a monthly WhatsApp check-in, update obligations. They reapply when the profile is stronger.
- **Done when:** the borrower can see what to improve, in plain language.

### F9. Review console (internal)
- Queues for identity reviews, document reviews, fraud flags and duplicate cases.
- Two-person rule for rejections and fraud flags.

### F10. Support and complaints
- A complaint form on the website, plus a WhatsApp entry point that opens a ticket the borrower confirms after logging in. Every complaint gets a tracking number. Response deadlines follow ASFI's consumer protection rules.
- **Security:** support never asks for the PIN, and confirms identity inside the logged-in app before discussing any data.

## 2.5 Affordability ceiling v0 (protective ceiling)

- **Purpose:** the maximum monthly installment a borrower could keep paying, on top of essentials, after a severe shock. Shown to the borrower and the lender. **The lender keeps the final decision.**
- **Inputs:** verified monthly income (median of the last 6 months) and how much it varies; essential expenses (self-reported, checked against benchmarks); existing obligations, formal and informal; savings buffer if reported.
- **Stress scenario:** "2× the worst past scenario," as in the brief, calibrated locally. For El Alto, the reference shock is the May–June 2026 blockade (income near zero for weeks; 50+ days reported), plus the worst past inflation and income episodes.
- **Output:** maximum installment, maximum amount for a given term, and the main reasons (e.g., "ingresos variables", "deudas informales altas").
- **Rules:** a transparent, versioned formula calibrated with Banco A's risk team. It is not a credit score. Confirm with counsel that it counts as an affordability tool, not bureau scoring.

## 2.6 Public website pages

| Page | Purpose |
|---|---|
| Inicio | What it is, in one sentence, plus a "Crear mi perfil" button |
| Cómo funciona | Three steps with pictures; data tiers explained |
| Seguridad y privacidad | Plain-language promises: who sees your data, how to cancel, what we never do |
| Para entidades financieras | Pilot information, API overview, security posture |
| Verificar constancia | Certificate authenticity check (share code required) |
| Ayuda | FAQ plus a **scam warning:** "Nunca te pediremos tu PIN ni dinero para 'desbloquear' un crédito." |
| Reclamos y contacto | Complaint form and tracking |
| Términos, privacidad, textos de consentimiento | Versioned, with change history |

**UX constraints:** Spanish first; must work on low-end Android phones over 3G (light pages, few scripts); large text and icons; audio explanations; test Aymara support with the gremio.

## 2.7 Data model (core entities)

| Entity | Key fields | Notes |
|---|---|---|
| Borrower | id, phone (encrypted), CI (blind index + encrypted), name, gremio, status | Lives in the `BO-B` database |
| IdentityCheck | vendor reference, liveness/face/document results, reviewer, decision | Raw images stored separately and auto-deleted |
| DataItem | type, value (encrypted), tier, source, evidence hash, verified_at | Every value carries its tier |
| Document | file hash, storage reference (write-once), forensics result | Never overwritten |
| Obligation | kind (pasanaku, supplier, family, bank), amount, frequency | Self-reported unless verified |
| IncomeSummary | period, median, volatility, source items | Derived and reproducible |
| Certificate | version, data snapshot hash, signature, expiry, share code | Verifications logged |
| Consent | grantee, scopes, purpose, expiry, status, text version, previous hash | Append-only ledger |
| AccessEvent | actor, data scope, consent ID, timestamp, purpose | Visible to the borrower |
| Lender / LenderUser | institution, roles, MFA status, mTLS certificates | |
| LoanOutcome | decision, reason code, loan ID, monthly repayment status | Signed submissions |
| CeilingResult | model version, inputs hash, outputs, reasons | Reproducible |
| Complaint | channel, category, status, deadlines | |

## 2.8 Lender API v0 (sketch)

| Method | Endpoint | Notes |
|---|---|---|
| POST | `/oauth/token` | mTLS + client credentials |
| GET | `/v0/applicants/{share_code}` | Returns only consented scopes, with tiers |
| GET | `/v0/applicants/{id}/certificate` | Signed PDF + metadata |
| GET | `/v0/applicants/{id}/ceiling` | Ceiling + reasons |
| POST | `/v0/applicants/{id}/decision` | approved / rejected / needs info + reason code |
| POST | `/v0/loans/{loan_id}/repayments` | Signed; monthly status, including `reprogrammed_ds5630` |
| POST | `/v0/referrals` | Rejected → rebuild track (needs the borrower's consent) |
| Webhooks | `consent.granted`, `consent.revoked`, `consent.expired`, `profile.updated` | Signed; `profile.updated` is sent only while consent is active |
| GET (public) | `/verificar/{certificate_id}?code=` | Authenticity check only |

## 2.9 Architecture

```mermaid
flowchart LR
  B[Borrower web app] --> GW
  O[Officer assisted mode] --> GW
  L[Banco A portal and API] -- mTLS --> GW
  GW[API gateway: WAF, rate limits, consent enforcement] --> S
  subgraph S[Services]
    ID[Identity and KYC]
    PR[Profile and tiers]
    DOC[Documents and forensics]
    CON[Consent ledger]
    CERT[Certificates and signing]
    CEIL[Ceiling engine]
    LEN[Lender service]
    NOTI[Notifications]
    ADM[Review and support console]
  end
  S --> DB[(BO-B database, encrypted)]
  S --> OBJ[(Write-once file storage)]
  S --> LOG[(Tamper-evident audit logs)]
  S --> KMS[KMS / HSM keys]
  ID --> KYC[KYC vendor]
  NOTI --> WA[WhatsApp and SMS provider]
  CERT --> CA[Digital signature certifier]
  LEN --> BS[Banco A systems]
```

- Only `BO-B` exists in the MVP. `BO-A` and the B→A data forwarding from the brief come later, as a consent-gated, audited transfer.
- **Suggested stack (the team can swap pieces):** TypeScript installable web app (PWA); TypeScript or Python API services; PostgreSQL with row-level security; managed cloud KMS; object storage with object lock; a managed queue for document processing; Terraform for infrastructure; centralized logging and a SIEM.

---

# PART 3 — DELIVERY

## 3.1 Phased plan (indicative)

| Phase | Weeks | Deliverables |
|---|---|---|
| 0. Foundations | 0–4 | Counsel + informal ASFI pre-meeting; Banco A pilot agreement (data clauses, monthly repayment reporting, limited exclusivity, pricing); threat model and security architecture; vendor selection (cloud, KYC, WhatsApp, digital signature); consent text co-drafted with Banco A legal; gremio agreement; named security owner |
| 1. Build the core | 4–12 | Login and KYC; profile and tiers; document pipeline; consent ledger; certificate and verification page; lender portal and API v0; review console; logging and alerts |
| 2. Harden and prepare | 12–16 | Pen test and fixes; data protection impact assessment; incident tabletop; officer training and testing; consent comprehension tests with merchants; sandbox dossier submitted |
| 3. Pilot (in the sandbox) | 16+ | 1–2 branches + 1 gremio; weekly security review; monthly repayment feedback; reports to Banco A, and to ASFI as required |

## 3.2 ASFI sandbox dossier (what we must submit)

Based on the sandbox requirements in ASFI's fintech rules:

1. Service description and operating procedure; resources; fees; benefits to consumers
2. Security, cybersecurity and data protection controls (Part 1 of this document)
3. Partnerships and contracts (Banco A, vendors)
4. Information-flow diagram
5. Technology description: architecture, languages, protocols, interfaces, infrastructure
6. Target market analysis (El Alto merchants)
7. How harm to consumers would be handled
8. Why the service falls within financial services
9. A video demo of every stage
10. Internal test results, including security tests
11. Contingency and business continuity plans
12. Orderly exit plan
13. Test protocol: scope, limits (number of users and operations, maximum amounts) and duration

## 3.3 Metrics

**Product**
- Profile completion rate; time to a verified profile
- Share of profiles with Verified income
- Certificates shared and verified
- Banco A decision time; approval rate (profiled vs. comparable baseline)
- Rejected → rebuilt → approved
- Monthly repayment reporting coverage (target ≥ 95% of pilot loans)
- Late payments and defaults vs. baseline
- Cost per verified profile

**Security**
- 100% MFA for staff and lender users
- 100% of lender calls carry a valid consent token (zero exceptions)
- Revocations take effect immediately (measured, not assumed)
- Critical vulnerabilities fixed within 7 days, high within 30 days
- Time to detect and respond to incidents
- Access reviews completed on schedule
- Phishing simulation results

**Traction gates before Paraguay** (from our strategy)
- 3,000+ verified El Alto profiles
- 500+ funded loans with a full repayment cycle reported
- Profiled borrowers default at or below Banco A's comparable baseline
- A second paying lender
- ETF license or sandbox approval
- Revenue per profile above the cost to verify it

## 3.4 Open decisions

| Decision | Options | Needed by |
|---|---|---|
| Show a score? | Internal shadow score only (default) vs. shown to lenders | End of Phase 1 (counsel/ASFI) |
| Is the ceiling bureau activity? | Affordability tool vs. regulated scoring | Phase 0 (counsel) |
| Hosting region | In Bolivia vs. abroad (with ASFI authorization if needed) | Phase 0 |
| Retention periods | Selfies, documents, consent records, logs | Phase 0 |
| Bureau path | Partner (Infocred or Infocenter) vs. our own license, and when | Before sharing data across lenders |
| Banco A terms | Exclusivity scope and length, pricing, any equity | Phase 0 |
| Sommos | Partner (as a pasanaku data source), acquire, or ignore | Phase 1 |
| KYC vendor | Must support the Bolivian CI and work on low-end phones | Phase 0 |
| Digital signature | AGETIC vs. a private certifier | Phase 1 |
| Aymara support | Audio only vs. full interface | Phase 2 (after gremio tests) |
| Ceiling parameters | Exact definition of "2× the worst scenario" and the blockade calibration | Phase 1 (with Banco A's risk team) |
| Anti-money-laundering (UIF) scope | What applies to us as an ETF | Phase 0 (counsel) |

## 3.5 Business risks to watch

- **Banco A builds this in-house.** Its altoke wallet already sees QR data for merchants who collect into Banco A. Our edge is data from outside Banco A, staying neutral between lenders, and the shared repayment network.
- **Regulatory delays** in licensing or sandbox entry.
- **New protests or blockades in El Alto.** Mitigated by the connection-tolerant design and the blockade runbook.
- **Low trust or low comprehension.** Mitigated by the gremio partnership, plain language and visible security promises.
- **Competition:** Sommos (pasanaku data), and licensed bureaus expanding into alternative data.

---

## Appendix A — Glossary

| Term | Meaning |
|---|---|
| ASFI | Bolivia's financial supervisor |
| ETF | *Empresa de Tecnología Financiera*, the fintech license category |
| ECP | *Entorno Controlado de Pruebas*, ASFI's sandbox |
| CI | *Cédula de identidad*, the national ID card |
| NIT | Tax ID number |
| Gremio | Market or trade association |
| Pasanaku | Rotating savings group |
| Anticrético | Housing arrangement where the tenant pays a lump sum instead of monthly rent |
| DS 5630 | June 2026 decree letting borrowers hit by the blockades reprogram their loans |
| UIF | Financial intelligence unit (anti-money-laundering) |
| SEGIP | The agency that issues the CI |
| AGETIC | Government digital agency (Ciudadanía Digital login, digital signatures) |
| mTLS | Mutual TLS: both systems prove their identity to each other |
| FAPI 2.0 | Security profile for open banking APIs |
| OWASP ASVS | A standard checklist for verifying application security |
| KMS / HSM | Managed key service / hardware security module that protects encryption keys |

## Appendix B — References

**Regulation (Bolivia)**
- [ASFI — Reglamento para Empresas de Tecnología Financiera (full text, July 2025)](https://legaltiva.com/wp-content/uploads/2025/07/ASFI_Reglamento_para_Empresas_de_Tecnolog_a_Financiera_1751735084-1.pdf)
- [Ferrere — summary of the fintech regulation](https://www.ferrere.com/es/novedades/asfi-aprueba-formalmente-el-reglamento-para-empresas-fintech/)
- [Dentons — 2026 amendments to the fintech regulation](https://www.dentons.com/en/insights/articles/2026/may/22/amendments-to-the-regulation-for-financial-technology-companies)
- [Ley 393 de Servicios Financieros (BCB copy)](https://www.bcb.gob.bo/webdocs/sistema_pagos/2013%20-%20LEY%200393%20-%20Servicios%20Financieros.pdf)
- [OAS / ASFI — bank secrecy and its exceptions](https://www.oas.org/es/sla/dlc/mesicic/docs/SECRETO_BANCARIO_ASFI_UIF%20.pdf)
- [Credit bureau regulation (via Infocenter)](https://www.infocenter.com.bo/bicweb/publico/documentos/ReglamentoBIC.pdf)
- [ASFI Circular 302/2015 — bureau authorization rules](https://bolivia.infoleyes.com/articulo/82457)
- [Noticias Fides — bureaus keep data for 10 years](https://www.noticiasfides.com/economia/asfi-buros-de-informacion-almacenaran-datos-de-clientes-de-entidades-financieras-por-10-anos-341945)
- [CiberLATAM — Bolivia still lacks a personal data law](https://ciberlatam.com/en/news/bolivia-still-lacks-personal-data)
- [ABI — Decree 5630 (loan relief after the blockades)](https://abi.bo/decreto-5630-dispone-refinanciamiento-y-reprogramacion-de-creditos-para-afectados-por-bloqueos-y-conflictos-sociales/)

**Identity and digital signature**
- [Ley 145 — SEGIP](https://www.lexivox.org/norms/BO-L-N145.html)
- [AGETIC — What is Ciudadanía Digital](https://agetic.gob.bo/?p=3625)
- [eju.tv — AGETIC absorbs ADSIB (January 2026)](https://eju.tv/2026/01/agetic-absorbe-a-la-adsib/)
- [AGETIC press bulletin, July 2026 (operating as certification entity)](https://agetic.gob.bo/sites/default/files/2026-07/Boleti%CC%81n%20de%20Prensa_6ta%20edici%C3%B3n.pdf)

**Context**
- [Wikipedia — 2026 Bolivian protests](https://en.wikipedia.org/wiki/2026_Bolivian_protests)
- [FinDev — Banco A's altoke](https://www.findevgateway.org/es/noticias/bolivia-bancoa-lanza-cuenta-de-ahorros-100-digital-para-menores-de-13-17-anos-dentro-de)
- [Crunchbase — Sommos (formerly PasanaQ)](https://www.crunchbase.com/organization/pasanaq)
- [Paraguay — Ley 7593/2025 de Protección de Datos Personales (official text)](https://www.bacn.gov.py/leyes-paraguayas/12924/ley-n-7593-2025-de-protecci-n-de-datos-personales-en-la-rep-blica-del-paraguay)
- [ABC Color — what Ley 7593 changes in Paraguay](https://www.abc.com.py/negocios/2026/01/30/de-quien-son-los-datos-en-paraguay-la-ley-7593-y-el-giro-hacia-la-privacidad/)

**Security standards**
- [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/)
- [OWASP API Security Top 10](https://owasp.org/www-project-api-security/)
- [OpenID FAPI working group (FAPI 2.0)](https://openid.net/wg/fapi/)
