// Display vocabulary in the request language (DESIGN §27.7). Pages import from here; stored and sent text imports the
// Spanish sources in es.ts directly. Formats: es 'Bs 1.250,50' · '12/10/2026' · 'mayo de 2026';
// en 'Bs 1,250.50' · '12 Oct 2026' · 'May 2026'. Times are 24 h in La Paz in both.
import type { UserMessageKey } from '../../contracts/errors.ts';
import type { IsoDate, Money, YearMonth } from '../../contracts/primitives.ts';
import { SCOPES, type Evidence, type ScopeTier, type ScopeToken } from '../../contracts/vocab.ts';
import { laPazParts } from '../clock/index.ts';
import {
  BUTTONS_EN, ERR_EN, ERROR_CODE_LABEL_EN, MONTHS_EN, SCAM_FOOTER_EN, SCOPE_LABEL_EN, STATUS_PAGE_EN, SUPPORT_GUARDRAIL_EN,
  SYNTHETIC_BANNER_EN, TIER_LABELS_EN, UNDO_HINT_EN,
} from './en.ts';
import {
  BUTTONS_ES, ERROR_CODE_LABEL_ES, formatDateEs, formatDateTimeEs, formatMoneyEs, formatMonthEs, formatMonthListEs, formatTimeEs,
  messageEs, SCAM_FOOTER_ES, STATUS_PAGE_ES, SUPPORT_GUARDRAIL_ES, SYNTHETIC_BANNER_ES, TIER_LABELS_ES, UNDO_HINT_ES,
} from './es.ts';
import { currentLang, localized, pick } from './lang.ts';

export { currentLang, langSwitchHref, localized, pick, registerStoredText, storedText, withLang, type Lang } from './lang.ts';

export const BUTTONS = localized(BUTTONS_ES, BUTTONS_EN);
export const STATUS_PAGE = localized(STATUS_PAGE_ES, STATUS_PAGE_EN);
export const TIER_LABELS = localized(TIER_LABELS_ES, TIER_LABELS_EN);
export const scamFooter = (): string => pick(SCAM_FOOTER_ES, SCAM_FOOTER_EN);
export const syntheticBanner = (): string => pick(SYNTHETIC_BANNER_ES, SYNTHETIC_BANNER_EN);
export const undoHint = (): string => pick(UNDO_HINT_ES, UNDO_HINT_EN);
export const supportGuardrail = (): string => pick(SUPPORT_GUARDRAIL_ES, SUPPORT_GUARDRAIL_EN);
export const errorCodeLabel = (): string => pick(ERROR_CODE_LABEL_ES, ERROR_CODE_LABEL_EN);

/** The user message of an AppError key; unknown keys fall back to the generic 500 text. */
export function message(key: UserMessageKey | string): string {
  return currentLang() === 'en' ? ERR_EN[key] ?? ERR_EN['err.internal'] as string : messageEs(key);
}

/** Label for a value's tier; self-reported with a document reads "Self-reported, with document". */
export function tierLabel(tier: ScopeTier, evidence?: Evidence | null): string {
  if (tier === 'self_reported' && evidence === 'document_attached') return TIER_LABELS.self_reported_doc;
  return TIER_LABELS[tier];
}

const SCOPE_TIER_EN: Readonly<Record<string, string>> = {
  Verificado: 'Verified', 'Declarado, con documento': 'Self-reported, with document', 'Declarado por ti': 'Self-reported',
  Calculado: 'Calculated', Firmado: 'Signed',
};
/** SCOPES[token].labelEs in the request language. */
export const scopeLabel = (t: ScopeToken): string => pick(SCOPES[t].labelEs, SCOPE_LABEL_EN[t]);
/** SCOPES[token].tierLabelEs in the request language. */
export const scopeTierLabel = (t: ScopeToken): string => pick(SCOPES[t].tierLabelEs, SCOPE_TIER_EN[SCOPES[t].tierLabelEs] ?? SCOPES[t].tierLabelEs);

// ── formats ───────────────────────────────────────────────────────────────────────────────────────────────────
const pad2 = (n: number): string => String(n).padStart(2, '0');
const MONTHS_EN_SHORT = MONTHS_EN.map((m) => m.slice(0, 3));

function formatMoneyEn(m: Money | number): string {
  const c = typeof m === 'number' ? m : m.centavos;
  if (!Number.isSafeInteger(c)) throw new RangeError('money must be integer centavos');
  const abs = Math.abs(c);
  const bs = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const cents = abs % 100;
  return `${c < 0 ? '-' : ''}Bs ${bs}${cents ? `.${pad2(cents)}` : ''}`;
}
function formatDateEn(d: Date | IsoDate): string {
  if (typeof d === 'string') {
    const [y, m, day] = d.split('-');
    return `${Number(day)} ${MONTHS_EN_SHORT[Number(m) - 1] ?? '?'} ${y}`;
  }
  const p = laPazParts(d);
  return `${p.day} ${MONTHS_EN_SHORT[p.month - 1] ?? '?'} ${p.year}`;
}
const formatMonthEn = (ym: YearMonth | string): string => {
  const [y, m] = ym.split('-');
  return `${MONTHS_EN[Number(m) - 1] ?? '?'} ${y}`;
};
function formatMonthListEn(months: readonly (YearMonth | string)[]): string {
  if (months.length === 0) return '';
  const sorted = [...months].sort();
  const sameYear = sorted.every((m) => m.slice(0, 4) === sorted[0]!.slice(0, 4));
  const names = sorted.map((m) => (sameYear ? (MONTHS_EN[Number(m.slice(5, 7)) - 1] ?? '?') : formatMonthEn(m)));
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return sameYear ? `${list} ${sorted[0]!.slice(0, 4)}` : list;
}

export const formatMoney = (m: Money | number): string => (currentLang() === 'en' ? formatMoneyEn(m) : formatMoneyEs(m));
export const formatDate = (d: Date | IsoDate): string => (currentLang() === 'en' ? formatDateEn(d) : formatDateEs(d));
export const formatTime = (d: Date): string => formatTimeEs(d);
export const formatDateTime = (d: Date): string => (currentLang() === 'en' ? `${formatDateEn(d)} ${formatTimeEs(d)}` : formatDateTimeEs(d));
export const formatMonth = (ym: YearMonth | string): string => (currentLang() === 'en' ? formatMonthEn(ym) : formatMonthEs(ym));
export const formatMonthList = (months: readonly (YearMonth | string)[]): string => (currentLang() === 'en' ? formatMonthListEn(months) : formatMonthListEs(months));
/** 'a', 'a y b' / 'a and b', 'a, b y c' / 'a, b and c'. */
export function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} ${pick('y', 'and')} ${items[items.length - 1] as string}`;
}
