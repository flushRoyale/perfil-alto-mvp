// The NN-10 notification guard (§17.3): only notification text plus a link to a logged-in page ever leaves.
// Static side: templates declare params of a closed set of safe kinds (registry.ts checks them at boot).
// Runtime side: every param value is validated by kind, and the fully rendered text (footer included) is scanned
// after cutting out the spans of validated tracking_no / otp / date / time / short_link values. Any hit blocks the
// message (status blocked_by_guard + reason code, never sent, audit + A15).
import type { SafeParamKind } from '../../contracts/vocab.ts';

export type GuardReason = 'money' | 'ci_like' | 'phone' | 'digit_run' | 'email' | 'foreign_url' | 'secret_word'
  | 'param_invalid' | 'param_missing' | 'param_unknown' | 'too_long';

/** Kinds of org e-mail params (§17.4 org templates): links to our own partner/console origins, alert codes, severities. */
export type OrgParamKind = 'org_link' | 'alert_code' | 'severity';
export type AnyParamKind = SafeParamKind | OrgParamKind;

/** Kinds whose validated values are cut out before the detector runs. */
const CUT_KINDS: ReadonlySet<AnyParamKind> = new Set(['tracking_no', 'otp', 'date', 'time', 'short_link', 'org_link', 'alert_code']);

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface GuardContext {
  /** WEB_ORIGIN for short links (no trailing slash). */
  webOrigin: string;
  /** Origins org links may point to (partner, console). */
  orgOrigins?: readonly string[];
  /** Exact grantees.display_name values (lender_name). */
  isLenderName?: (v: string) => boolean;
  /** Short-link codes created in this transaction (short_link values must be one of them). */
  shortLinkCodes?: ReadonlySet<string>;
  /** OTP_CODE is the only template allowed to carry an OTP and secret words next to digits. */
  templateId: string;
  /**
   * Org e-mails (`org_notifications` has no rendered_text CHECK): the backstop patterns run on the CUT text, so a validated
   * org link (random invite token, UUID path) never blocks the mail. Borrower notifications keep the uncut backstop that
   * mirrors their DB CHECK.
   */
  orgMail?: boolean;
}

const SHORT_CODE = /^[0-9A-HJKMNP-TV-Z]{8}$/;
const ALERT = /^A[0-9]{2}(-b)?$/;

/** Validates one param value by kind (§17.3 table). */
export function validParam(kind: AnyParamKind, value: string, g: GuardContext): boolean {
  switch (kind) {
    case 'short_link': {
      const prefix = `${g.webOrigin}/r/`;
      if (!value.startsWith(prefix)) return false;
      const code = value.slice(prefix.length);
      return SHORT_CODE.test(code) && !/[0-9]{3}/.test(code) && (g.shortLinkCodes ? g.shortLinkCodes.has(code) : true);
    }
    case 'lender_name': return value.length > 0 && value.length <= 80 && (g.isLenderName ? g.isLenderName(value) : false);
    case 'date': {
      const m = /^(\d{2})\/(\d{2})(?:\/(\d{4}))?$/.exec(value);
      if (!m) return false;
      const d = Number(m[1]);
      const mo = Number(m[2]);
      return d >= 1 && d <= 31 && mo >= 1 && mo <= 12;
    }
    case 'time': {
      const m = /^(\d{2}):(\d{2})$/.exec(value);
      return m !== null && Number(m[1]) <= 23 && Number(m[2]) <= 59;
    }
    case 'tracking_no': return /^RC-\d{4}-\d{6}$/.test(value);
    case 'otp': return g.templateId === 'OTP_CODE' && /^\d{6}$/.test(value);
    case 'org_link': return (g.orgOrigins ?? []).some((o) => value.startsWith(`${o}/`) && /^[A-Za-z0-9:/._?=&%-]{1,300}$/.test(value));
    case 'alert_code': return ALERT.test(value);
    case 'severity': return ['info', 'low', 'medium', 'high', 'critical'].includes(value);
  }
}

/** The §17.3 runtime detector over text whose validated spans were already cut out. Returns the first hit. */
export function detect(text: string, g: Pick<GuardContext, 'webOrigin' | 'templateId'>): GuardReason | null {
  if (/(?:\b(?:bs|bob|usd)|\$)\.?\s*\d/i.test(text) || /\d{1,3}([.,]\d{3})+([.,]\d{1,2})?/.test(text)) return 'money';
  if (/(\+?591)?\s?[67]\d{7}\b/.test(text)) return 'phone';
  if (/\b\d{5,10}\s?-?\s?\d?[A-Z]{0,2}\b/.test(text)) return 'ci_like';
  if (/\d{7,}/.test(text) || /\d(?:[\s.\-]?\d){6,}/.test(text)) return 'digit_run';   // also '7000 0001', '999-0012'
  if (/[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(text)) return 'email';
  if (new RegExp(`https?:\\/\\/(?!${esc(g.webOrigin.replace(/^https?:\/\//, ''))}\\/r\\/)`, 'i').test(text) || /\bwww\.|[a-z0-9-]+\.(com|org|net|bo|io|me|ly|app)\b/i.test(text)) return 'foreign_url';
  if (g.templateId !== 'OTP_CODE' && /\b(pin|clave|contraseña|código|codigo)\b\D{0,12}\d/i.test(text)) return 'secret_word';
  return null;
}

/** Removes every occurrence of the validated values of cut kinds from the text (replaced by a space). */
export function cutSpans(text: string, values: readonly { kind: AnyParamKind; value: string }[]): string {
  let out = text;
  for (const v of values) if (CUT_KINDS.has(v.kind) && v.value) out = out.split(v.value).join(' ');
  return out;
}

export interface GuardInput { text: string; params: Readonly<Record<string, string>>; kinds: Readonly<Record<string, AnyParamKind>> }

/** The DB backstop CHECK on notifications.rendered_text (§4.4.2), applied to the uncut text so it never trips at insert. */
export function backstopProblem(text: string): GuardReason | null {
  if (text.length > 640) return 'too_long';
  if (/[0-9]{7,}/.test(text)) return 'digit_run';
  if (/bs\.?\s*[0-9]/i.test(text)) return 'money';
  return null;
}

/** Full runtime check: param presence and kinds, the DB backstop on the whole text, then the detector on the cut text. */
export function guardMessage(i: GuardInput, g: GuardContext): GuardReason | null {
  for (const k of Object.keys(i.params)) if (!(k in i.kinds)) return 'param_unknown';
  for (const [name, kind] of Object.entries(i.kinds)) {
    const v = i.params[name];
    if (v === undefined || v === '') return 'param_missing';
    if (!validParam(kind, v, g)) return 'param_invalid';
  }
  const cut = cutSpans(i.text, Object.entries(i.kinds).map(([name, kind]) => ({ kind, value: i.params[name] as string })));
  const back = backstopProblem(g.orgMail ? cut : i.text);
  if (back) return back;
  return detect(cut, g);
}
