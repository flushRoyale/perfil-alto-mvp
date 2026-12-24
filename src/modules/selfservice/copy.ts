// Copy in the request language (DESIGN §27.7): pages use COPY; stored or sent text uses COPY_ES from copy.es.ts.
import { localized } from '../../platform/i18n/lang.ts';
import { COPY_EN } from './copy.en.ts';
import { COPY_ES } from './copy.es.ts';

export const COPY = localized(COPY_ES, COPY_EN);
