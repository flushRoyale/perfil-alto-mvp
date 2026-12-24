// English twin of the shared vocabulary in es.ts (DESIGN §27.7). Display only: anything stored or sent to a phone
// stays Spanish. Keep the same keys as es.ts; localized() in index.ts picks one side per request.
import type { ScopeToken } from '../../contracts/vocab.ts';
import type { Twin } from './lang.ts';
import type { BUTTONS_ES, STATUS_PAGE_ES, TIER_LABELS_ES } from './es.ts';

export const TIER_LABELS_EN: Twin<typeof TIER_LABELS_ES> = {
  verified: 'Verified', self_reported: 'Self-reported', self_reported_doc: 'Self-reported, with document',
  third_party: 'External reference', derived: 'Calculated by Perfil Alto', signed: 'Digitally signed',
};

export const SCAM_FOOTER_EN = 'We will never ask for your PIN or for money to "unlock" a loan.';
export const UNDO_HINT_EN = 'You can cancel any time in My data.';
export const SYNTHETIC_BANNER_EN = 'Synthetic data · testing only';
export const SUPPORT_GUARDRAIL_EN = 'Support will never ask for your PIN. To talk about your data, sign in first.';

export const BUTTONS_EN: Twin<typeof BUTTONS_ES> = {
  continue: 'Continue',
  back: 'Back',
  cancel: 'Cancel',
  confirmWithPin: 'Confirm with my PIN',
  save: 'Save',
  send: 'Send',
  next: 'Next',
  accept: 'Accept',
  close: 'Close',
  retry: 'Try again',
  login: 'Sign in',
  logout: 'Sign out',
  forgetPhone: 'Forget this phone',
  listen: '🔊 Listen',
  listenAymara: '🔊 Listen in Aymara',
  revokePermission: 'Cancel permission',
  uploadStatement: 'Upload statement',
  download: 'Download',
  seeMore: 'See more',
  home: 'Go to home',
};

export const STATUS_PAGE_EN: Twin<typeof STATUS_PAGE_ES> = {
  400: 'Check the details and try again.',
  403: 'We could not find this page.',
  404: 'We could not find this page.',
  409: 'This has changed. Reload the page.',
  413: 'The file is too large. The limit is 5 MB.',
  429: 'Too many attempts. Wait a moment.',
  500: 'Something went wrong. Try again in a few minutes.',
};
export const ERROR_CODE_LABEL_EN = 'Code:';

/** English for every `err.<code>` key of ERR_ES (missing keys fall back to the generic 500 text). */
export const ERR_EN: Readonly<Record<string, string>> = {
  'err.validation.failed': 'Check the details and try again.',
  'err.csrf.invalid': 'The page expired. Reload it and try again.',
  'err.auth.required': 'Sign in to continue.',
  'err.auth.pin_invalid': 'The PIN is not correct. Try again.',
  'err.auth.pin_weak': 'That PIN is too easy to guess. Choose another one.',
  'err.auth.locked': 'Sign-in is blocked after too many attempts. Try again later.',
  'err.auth.requires_recovery': 'For your security, you need to recover your account.',
  'err.auth.otp_invalid': 'The code is not correct. Check the message and try again.',
  'err.auth.otp_expired': 'The code expired. Ask for a new one.',
  'err.auth.otp_rate_limited': 'You asked for too many codes. Wait a moment.',
  'err.auth.passkey_invalid': 'We could not confirm your fingerprint. Sign in with your PIN.',
  'err.auth.fresh_assertion_required': 'Confirm again with your passkey to continue.',
  'err.stepup.required': 'Confirm with your PIN and the code to continue.',
  'err.stepup.invalid': 'We could not confirm. Start again.',
  'err.consent.device_not_allowed': 'You cannot give permissions from this phone.',
  'err.consent.device_cooling_off': 'For your security, you can share from this new phone starting tomorrow.',
  'err.consent.staff_device': 'This device belongs to the lender. Confirm from your own phone.',
  'err.consent.device_velocity': 'We saw something unusual with this phone. We will help you check it.',
  'err.consent.account_on_hold': 'Your account is paused for security. Try again later.',
  'err.consent.step_up_invalid': 'The confirmation is not valid. Start again.',
  'err.consent.draft_changed': 'The permission changed. Review it again before confirming.',
  'err.consent.request_expired': 'The request expired. Ask the lender for a new one.',
  'err.consent.request_code_invalid': 'The request code is not correct.',
  'err.upload.too_large': 'The file is too large. The limit is 5 MB.',
  'err.upload.bad_type': 'We only accept PDF, JPG or PNG files.',
  'err.upload.offset_mismatch': 'The upload was interrupted. Tap "Try again".',
  'err.upload.expired': 'The upload expired. Start again.',
  'err.upload.limit_reached': 'You reached today\'s file limit. Try tomorrow.',
  'err.document.duplicate_own': 'You already uploaded this file.',
  'err.certificate.not_eligible': 'We cannot issue your income letter yet. Complete your income first.',
  'err.certificate.rate_limited': 'You already asked for letters today. Try tomorrow.',
  'err.permission.denied': 'We could not find this page.',
  'err.not_found': 'We could not find this page.',
  'err.conflict': 'This has changed. Reload the page.',
  'err.rate_limited': 'Too many attempts. Wait a moment.',
  'err.payload_too_large': 'The file is too large. The limit is 5 MB.',
  'err.internal': 'Something went wrong. Try again in a few minutes.',
  'err.api': 'The request is not valid.',
  'err.service_slow': 'The service is slow. We saved your progress and will let you know.',
};

export const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const;

/** Scope labels of SCOPES (contracts/vocab.ts) in English. */
export const SCOPE_LABEL_EN: { readonly [S in ScopeToken]: string } = {
  'identity:verified': 'Your identity details (name and ID card number)',
  'income:verified': 'Your QR income for the last 6 months',
  'income:self_reported': 'Your income from the statements you uploaded',
  'obligations:self_reported': 'The debts you reported',
  'obligations:verified': 'Your loans at Banco A (bank data)',
  'essentials:self_reported': 'Your household expenses',
  'business:self_reported': 'Your type of business and your market or trade association',
  'ceiling:derived': 'Your safe maximum payment (calculated by Perfil Alto)',
  'certificate:signed': 'Your signed income letter',
  'repayments:report': 'I allow Banco A to tell you how I repay my loan, if I get one',
  'referral:create': 'If I am not approved, Banco A may refer me to the "Improve my profile" plan',
  'bancoa_pull:read': 'Your QR payments and your Banco A account details',
};
