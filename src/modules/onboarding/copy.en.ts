// English twin of copy.es.ts (DESIGN §27.7): same keys, display only. Spanish stays the source and the default.
import type { Twin } from '../../platform/i18n/lang.ts';
import type { COPY_ES } from './copy.es.ts';

export const COPY_EN: Twin<typeof COPY_ES> = {
  login: {
    title: 'Sign in',
    known: 'Sign in with your PIN',
    knownAs: 'Sign in as',
    other: 'Sign in with another number',
    phoneLabel: 'Your mobile number',
    phoneHint: 'We will send you a code by WhatsApp.',
    phoneInvalid: 'Type a Bolivian mobile number, for example 70000001.',
    send: 'Send code',
    codeTitle: 'Type the code',
    codeSent: 'Type the 6-digit code we sent to your phone.',
    codeLabel: '6-digit code',
    codeResend: 'Ask for another code',
    codeRefused: 'You asked for too many codes. Wait a moment.',
    pinTitle: 'Type your PIN',
    pinLabel: 'Your 6-digit PIN',
    flowExpired: 'Your sign-in expired. Start again.',
    newDevice: 'You signed in from a new phone. For your security, you can share data from tomorrow.',
    attemptsLeft: 'You have {n} attempts left.',
  },
  signup: {
    title: 'Create your profile',
    soon: 'This demo uses test people. Sign in with the number of one of them.',
  },
  pause: {
    title: 'Pause everything',
    body: 'If you lost your phone, ask for help at your branch. We pause all your permissions there.',
  },
  kyc: {
    title: 'Your identity',
    verified: 'We verified your identity.',
    review: 'A person is reviewing your details. We will let you know within 2 business days.',
    pending: 'Your identity is not verified yet.',
    demoNote: 'In this demo, photo verification is not built yet.',
  },
  portal: {
    identityTitle: 'Identity',
    fullName: 'Name',
    ci: 'ID card',
    verifiedAt: 'Verified on',
  },
};
