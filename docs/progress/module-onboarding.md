# Module onboarding — progress (MVP scope)

Status: DONE for the MVP scope (2026-12-23). `npm run test:module -- onboarding` green.

## Built
- Login pages: `/entrar` (accounts bound to this phone → PIN; or phone → code), `/entrar/codigo`, `/entrar/pin`
  (new device: 24 h cooling-off before consent), `?next=` kept for `/s/…` paths only. `/crear` and `/entrar/pausar`
  are information pages.
- `IdentityService` (real): status, verified identity, holder summary; a lender transaction without an access event
  records `identity.lender_read` first (RLS `@lend` needs it).
- Scoped-data provider `identity` (§8.3 shape: `full_name`, `ci` value objects, tier verified).
- Seed: the 8 personas (rows as signup writes them, PIN `DEV_PIN`), KYC verified for Juana/Rosa/Mario/Pedro, review
  items for Luis (identity) and Carmen (duplicate), Elena/Tomás still capturing; business type as the borrower.

## Tests
- `test/login.test.ts` (8): seed state, new device + cooling-off + NEW_DEVICE_ALERT, `next`, wrong code/PIN, unknown
  phone = wrong PIN, non-Bolivian phone, known device after logout.
- `test/contract.test.ts`: the shared IdentityService contract suite (5) against the real service.

## Not built (designed in DESIGN §10.3, §12)
Signup pages, KYC capture/liveness/mock vendor, duplicate detection, review handlers, recovery, promoter view,
biometric purge job, KYC_RESULT/RECOVERY_DONE templates, home card, support panel, dataRights contributor.
