// Mock MessagingProvider (§1.2, §17.1): deterministic and synthetic only. Numbers ending in 9 have no WhatsApp
// (rejected:no_whatsapp → automatic SMS fallback); numbers ending in 8 fail transiently once per channel; delivery
// receipts are immediate (drained by notify.dispatch). Inbound WhatsApp and delivery receipts are signed with the
// mock provider's HMAC (header X-Mock-Signature: hex HMAC-SHA256 of the raw body), timing-safe on verification.
import { randomBytes } from 'node:crypto';
import type { InboundWhatsApp, MessagingProvider, OutboundMessage } from '../../../contracts/adapters.ts';
import type { Clock } from '../../../contracts/platform.ts';
import { hmacSha256, safeEqual } from '../../crypto/hash.ts';
import { maskRecipient, type OutboxSink } from '../outbox.ts';

export const MOCK_SIGNATURE_HEADER = 'x-mock-signature';

export interface MockMessagingProvider extends MessagingProvider {
  /** Receipts produced since the last call (immediate delivery). */
  drainReceipts(): { providerRef: string; status: 'delivered' | 'failed' }[];
  /** Signs a body as the provider would (devtools inbound simulation, tests). */
  sign(rawBody: Uint8Array | string): string;
  readonly sent: readonly OutboundMessage[];
}

export function createMockMessagingProvider(o: { secret: Buffer; clock: Clock; outbox?: OutboxSink }): MockMessagingProvider {
  const failedOnce = new Set<string>();
  const receipts: { providerRef: string; status: 'delivered' | 'failed' }[] = [];
  const sent: OutboundMessage[] = [];
  const sign = (raw: Uint8Array | string): string => hmacSha256(o.secret, typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw).toString('hex');
  const verify = (headers: Readonly<Record<string, string>>, rawBody: Uint8Array): boolean => {
    const got = Object.entries(headers).find(([k]) => k.toLowerCase() === MOCK_SIGNATURE_HEADER)?.[1];
    if (!got || !/^[0-9a-f]{64}$/.test(got)) return false;
    return safeEqual(Buffer.from(got, 'hex'), Buffer.from(sign(rawBody), 'hex'));
  };
  const record = (m: OutboundMessage, status: 'sent' | 'rejected', ref: string | null): void => {
    o.outbox?.write({ at: o.clock.now().toISOString(), channel: m.channel, to_masked: maskRecipient(m.toE164), template: m.templateId,
      version: m.templateVersion, text: m.text, status, provider_ref: ref }, m.toE164);
  };
  return {
    name: 'mock',
    channels: ['whatsapp', 'sms'],
    sent,
    async send(m) {
      if (!/^\+591[67]\d{7}$/.test(m.toE164)) { record(m, 'rejected', null); return { status: 'rejected', reason: 'invalid_number' }; }
      if (m.channel === 'whatsapp' && m.toE164.endsWith('9')) { record(m, 'rejected', null); return { status: 'rejected', reason: 'no_whatsapp' }; }
      const k = `${m.toE164}|${m.channel}`;
      if (m.toE164.endsWith('8') && !failedOnce.has(k)) { failedOnce.add(k); record(m, 'rejected', null); return { status: 'rejected', reason: 'transient' }; }
      const providerRef = `mock_${randomBytes(9).toString('base64url')}`;
      sent.push(m);
      record(m, 'sent', providerRef);
      receipts.push({ providerRef, status: 'delivered' });
      return { status: 'sent', providerRef };
    },
    verifyInbound({ headers, rawBody }): InboundWhatsApp | null {
      if (!verify(headers, rawBody)) return null;
      try {
        const j = JSON.parse(Buffer.from(rawBody).toString('utf8')) as { from?: unknown; text?: unknown; id?: unknown; at?: unknown };
        if (typeof j.from !== 'string' || !/^\+591[67]\d{7}$/.test(j.from) || typeof j.text !== 'string' || j.text.length > 4096
          || typeof j.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(j.id)) return null;
        return { fromE164: j.from, text: j.text, providerRef: j.id, receivedAt: typeof j.at === 'string' ? j.at : o.clock.now().toISOString() };
      } catch {
        return null;
      }
    },
    parseReceipt({ headers, rawBody }) {
      if (!verify(headers, rawBody)) return null;
      try {
        const j = JSON.parse(Buffer.from(rawBody).toString('utf8')) as { provider_ref?: unknown; status?: unknown };
        if (typeof j.provider_ref !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(j.provider_ref)) return null;
        if (j.status !== 'delivered' && j.status !== 'failed') return null;
        return { providerRef: j.provider_ref, status: j.status };
      } catch {
        return null;
      }
    },
    drainReceipts: () => receipts.splice(0, receipts.length),
    sign,
  };
}
