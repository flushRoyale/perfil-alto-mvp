// Fake SupportService (owner console, §20.4, §15.3): a 6-digit, single-use support code valid 10 minutes. Role: app_borrower.
import { createHash } from 'node:crypto';
import type { SupportService } from '../services.ts';
import type { FakeKernel } from './kernel.ts';

export const SUPPORT_CODE_TTL_MS = 10 * 60_000;

export function createSupportFake(k: FakeKernel): SupportService & { readonly issued: readonly { borrowerId: string; code: string; expiresAt: Date }[] } {
  const issued: { borrowerId: string; code: string; expiresAt: Date }[] = [];
  return {
    issued,
    async issueCode(tx, borrowerId) {
      k.enter('support', 'issueCode', [borrowerId], tx, ['app_borrower']);
      const h = createHash('sha256').update(`support-${borrowerId}-${issued.length}`).digest();
      const code = String(h.readUInt32BE(0) % 1_000_000).padStart(6, '0');
      const expiresAt = new Date(k.clock.now().getTime() + SUPPORT_CODE_TTL_MS);
      issued.push({ borrowerId, code, expiresAt });
      return { code, expiresAt };
    },
  };
}
