// Copy in the request language (DESIGN §27.7): pages use COPY; stored or sent text uses COPY_ES from copy.es.ts.
import { localized, registerStoredText } from '../../platform/i18n/lang.ts';
import { COPY_EN } from './copy.en.ts';
import { COPY_ES } from './copy.es.ts';

export const COPY = localized(COPY_ES, COPY_EN);

/** Access-log line of lender.memo.download (index.ts), shown to the borrower in the request language. */
export const MEMO_DOWNLOAD_TEXT_ES = '{actor} descargó un informe de crédito con {scopes} · {when} · Para: {purpose}';
registerStoredText(MEMO_DOWNLOAD_TEXT_ES, '{actor} downloaded a credit memo with {scopes} · {when} · Purpose: {purpose}');
