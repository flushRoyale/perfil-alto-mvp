// Fake ComplaintService (owner selfservice, §20.4, §7.17, §10.13.2): "Reportar abuso" creates a consent_abuse
// complaint with tracking number RC-YYYY-NNNNNN and the response deadline (+5 business days, Mon-Fri). Role: app_borrower.
import type { Uuid } from '../primitives.ts';
import type { ComplaintService } from '../services.ts';
import type { FakeKernel } from './kernel.ts';

/** +n business days (Mon-Fri, La Paz calendar; holidays are the real implementation's business). */
export function addWeekdays(from: Date, n: number): Date {
  let t = from.getTime();
  let left = n;
  while (left > 0) {
    t += 86_400_000;
    const wd = new Date(t - 4 * 3_600_000).getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return new Date(t);
}

export function createComplaintsFake(k: FakeKernel): ComplaintService & { readonly created: readonly { complaintId: Uuid; trackingNo: string; consentId: string }[] } {
  const created: { complaintId: Uuid; trackingNo: string; consentId: string }[] = [];
  return {
    created,
    async createFromAbuseReport(tx, input) {
      k.enter('complaints', 'createFromAbuseReport', [input], tx, ['app_borrower']);
      const complaintId = k.uuid();
      const year = new Date(k.clock.now().getTime() - 4 * 3_600_000).getUTCFullYear();
      const trackingNo = `RC-${year}-${String(created.length + 1).padStart(6, '0')}`;
      created.push({ complaintId, trackingNo, consentId: input.consentId });
      return { complaintId, trackingNo, responseDueAt: addWeekdays(k.clock.now(), 5) };
    },
  };
}
