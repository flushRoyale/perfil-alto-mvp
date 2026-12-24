// English twin of copy.es.ts (DESIGN §27.7): same keys, display only. Spanish stays the source and the default.
import type { Twin } from '../../platform/i18n/lang.ts';
import type { COPY_ES } from './copy.es.ts';

export const COPY_EN: Twin<typeof COPY_ES> = {
  public: {
    title: 'Your income profile, with your permission',
    lead: 'Perfil Alto puts your QR sales, your expenses and your debts in one profile. You decide who you share it with.',
    points: [
      'You share only with your PIN, from your own phone.',
      'You see every time a lender looks at your data.',
      'You can cancel the permission whenever you want.',
    ],
    login: 'Sign in',
    demo: 'Demo with synthetic data. Do not use real data.',
    lenders: 'Lender portal',
  },
  home: {
    title: 'Home',
    newDevice: 'This phone is new. For your security, you can share data from',
    at: 'at',
    profileTitle: 'My profile',
    profileDone: 'Your profile is complete.',
    profilePercent: 'Your profile is complete:',
    profileAction: 'See my profile',
    myDataTitle: 'Who saw my data',
    myDataNone: 'Nobody has seen your data yet.',
    myDataAction: 'See all',
  },
  myData: {
    title: 'My data',
    permissions: 'My permissions',
    permissionsHint: 'Who you share your data with, and until when.',
    log: 'Who saw my data',
    logHint: 'Every time a lender looks at your data, it shows here.',
    profile: 'My profile',
    soon: 'Downloading or deleting your data comes in a later version.',
    see: 'See',
  },
  log: {
    title: 'Who saw my data',
    intro: 'Every time a lender looks at your data, it is recorded here. Nobody can delete it.',
    none: 'Nobody has seen your data yet.',
    refresh: 'Refresh',
    watching: 'This page refreshes on its own.',
    newOnes: 'There are new views. Tap "Refresh" to see them.',
    cancelHint: 'If you do not recognize a view, cancel the permission in My permissions.',
  },
};
