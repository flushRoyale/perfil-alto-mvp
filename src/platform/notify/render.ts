// Template rendering (§17.4): one-pass placeholder fill, scam footer always appended, SMS in GSM-7 (short variant
// when the GSM-7 form exceeds 160 septets). The guard (guard.ts) runs on the rendered text.
import type { NotificationTemplate } from '../../contracts/module.ts';
import { MESSAGE_FOOTER_ES } from '../i18n/es.ts';
import { gsm7Length, SMS_MAX_SEPTETS, toGsm7 } from './gsm7.ts';

export const PLACEHOLDER = /\{([a-z][a-z0-9_]*)\}/g;

/** Fills {name} placeholders in one pass (injected braces in values are never expanded). */
export function fill(text: string, params: Readonly<Record<string, string>>): string {
  return text.replace(PLACEHOLDER, (m, k: string) => params[k] ?? m);
}

export type Channel = 'whatsapp' | 'sms';

export interface Rendered { channel: Channel; text: string; septets?: number; short?: boolean }

/** Renders one channel; SMS returns null when even the short variant exceeds 160 septets. */
export function renderChannel(t: NotificationTemplate, params: Readonly<Record<string, string>>, channel: Channel): Rendered | null {
  if (channel === 'whatsapp') return { channel, text: `${fill(t.text.whatsapp, params)}${MESSAGE_FOOTER_ES.whatsapp}` };
  const footer = toGsm7(MESSAGE_FOOTER_ES.sms);
  const long = `${toGsm7(fill(t.text.sms, params))}${footer}`;
  if (gsm7Length(long) <= SMS_MAX_SEPTETS) return { channel, text: long, septets: gsm7Length(long), short: false };
  if (t.text.smsShort) {
    const short = `${toGsm7(fill(t.text.smsShort, params))}${footer}`;
    if (gsm7Length(short) <= SMS_MAX_SEPTETS) return { channel, text: short, septets: gsm7Length(short), short: true };
  }
  return null;
}

/** Placeholder names used by a text. */
export function placeholders(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((m) => m[1] as string);
}
