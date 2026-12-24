// Copy in the request language (DESIGN §27.7): pages use COPY; stored or sent text uses COPY_ES from copy.es.ts.
import { localized, registerStoredText } from '../../platform/i18n/lang.ts';
import { COPY_EN } from './copy.en.ts';
import { COPY_ES } from './copy.es.ts';

export const COPY = localized(COPY_ES, COPY_EN);
/** The step-up summary is stored in Spanish with the challenge; the step-up page shows it in the request language. */
registerStoredText(COPY_ES.share.summary, COPY_EN.share.summary);
