// notify.dispatch (§3.5, §17.2): every 2 s + kick. Sends queued notifications outside any transaction through the
// messaging breaker (5 s timeout), WhatsApp first: OTPs fall back to SMS on rejection or after 30 s undelivered,
// other messages on rejection or after 120 s undelivered. Transient failures retry with backoff 10 s·2^(n−1) ≤ 1 h,
// at most 6 attempts; dedupe_key UNIQUE makes a retry or a second fallback a no-op. The SMS fallback is rendered
// from the row's validated params and template version and guarded again. Delivery receipts set delivered_at.
// The pass on the web plane also delivers queued org e-mails (control plane).
import type { MessagingProvider } from '../../contracts/adapters.ts';
import type { JobDef } from '../../contracts/module.ts';
import type { Clock, ControlPlaneHandle, Logger, PlaneHandle, Tx } from '../../contracts/platform.ts';
import type { NotificationTemplateId } from '../../contracts/vocab.ts';
import type { Uuid } from '../../contracts/primitives.ts';
import type { PlatformFieldCrypto } from '../crypto/field.ts';
import { sql } from '../db/sql.ts';
import type { Outbound } from '../http/outbound.ts';
import { guardMessage } from './guard.ts';
import { maskRecipient, type OutboxSink } from './outbox.ts';
import type { TemplateRegistry } from './registry.ts';
import { renderChannel } from './render.ts';
import { BLOCKED_TEXT, NOTIFY_DISPATCH_JOB } from './service.ts';

export const NOTIFY_MAX_ATTEMPTS = 6;
export const OTP_FALLBACK_MS = 30_000;
export const OTHER_FALLBACK_MS = 120_000;

/** Backoff after the n-th failed attempt: 10 s · 2^(n−1), capped at 1 h. */
export function notifyBackoffMs(n: number): number {
  return Math.min(3_600_000, 10_000 * 2 ** Math.max(0, n - 1));
}

/** Org e-mail transport (mock: the dev outbox). */
export interface EmailSink { send(to: string, subject: string, text: string): Promise<void> }

export interface NotifyDispatcherDeps {
  registry: TemplateRegistry;
  crypto: PlatformFieldCrypto;
  clock: Clock;
  ids: { uuid(): Uuid };
  provider: MessagingProvider & { drainReceipts?: () => { providerRef: string; status: 'delivered' | 'failed' }[] };
  outbound: Outbound;
  /** Public origins (read at call time; WEB_ORIGIN for short links). */
  origins: { web: string };
  control?: ControlPlaneHandle;
  email?: EmailSink;
  /** The plane whose pass also delivers org e-mails (the web plane). */
  isWebPlane?: (plane: PlaneHandle) => boolean;
  log?: Logger;
  batch?: number;
}

interface QueuedRow {
  id: Uuid; borrower_id: string | null; to_phone_enc: Buffer; to_phone_bidx: Buffer | null; channel: 'whatsapp' | 'sms';
  template_id: NotificationTemplateId; template_version: number; params: Record<string, string>; rendered_text: string;
  attempts: number; dedupe_key: string | null; short_link_code: string | null; sent_at?: Date | null;
}

export interface DispatchStats { sent: number; failed: number; retried: number; fallbacks: number; delivered: number; blocked: number; orgSent: number }

const SYS = (job: string) => ({ request_id: `req_${job}`, job });

export function createNotifyDispatcher(d: NotifyDispatcherDeps) {
  const batch = d.batch ?? 50;

  async function openPhone(tx: Tx, row: QueuedRow): Promise<string> {
    return d.crypto.open<string>(tx, { table: 'notifications', column: 'to_phone_enc', rowId: row.id, owner: { system: 'notify' } }, row.to_phone_enc);
  }

  /** Inserts the SMS fallback of a WhatsApp row (idempotent by dedupe_key). Returns false when not possible. */
  async function insertFallback(tx: Tx, row: QueuedRow, phone: string): Promise<boolean> {
    const t = d.registry.get(row.template_id);
    if (!t || t.version !== row.template_version || !t.channels.includes('sms')) return false;
    const exists = await tx.maybeOne(sql`SELECT 1 AS x FROM notifications WHERE fallback_of = ${row.id}`);
    if (exists) return false;
    const r = renderChannel(t, row.params, 'sms');
    const reason = r ? guardMessage({ text: r.text, params: row.params, kinds: t.params }, {
      webOrigin: d.origins.web, templateId: t.id, shortLinkCodes: new Set(row.short_link_code ? [row.short_link_code] : []),
      isLenderName: () => true,                                    // validated against grantees at enqueue
    }) : 'too_long';
    const id = d.ids.uuid();
    const enc = await d.crypto.seal(tx, { table: 'notifications', column: 'to_phone_enc', rowId: id, owner: { system: 'notify' } }, phone);
    const now = d.clock.now();
    await tx.execute(sql`INSERT INTO notifications (id, borrower_id, to_phone_enc, to_phone_bidx, channel, template_id, template_version, params,
        rendered_text, short_link_code, status, guard_reason, attempts, next_attempt_at, fallback_of, dedupe_key, created_at)
      VALUES (${id}, ${row.borrower_id}, ${enc}, ${row.to_phone_bidx}, 'sms', ${t.id}, ${t.version}, ${reason ? {} : row.params}::jsonb,
        ${reason || !r ? BLOCKED_TEXT : r.text}, ${row.short_link_code}, ${reason ? 'blocked_by_guard' : 'queued'}, ${reason}, 0, ${now}, ${row.id},
        ${row.dedupe_key ? `${row.dedupe_key}:sms` : null}, ${now})
      ON CONFLICT (dedupe_key) DO NOTHING`);
    if (reason) d.log?.error('notify.fallback_blocked', { notification_id: row.id, template_id: t.id, reason });
    return !reason;
  }

  async function runOnce(plane: PlaneHandle): Promise<DispatchStats> {
    const s: DispatchStats = { sent: 0, failed: 0, retried: 0, fallbacks: 0, delivered: 0, blocked: 0, orgSent: 0 };
    const now = d.clock.now();
    const due = await plane.db.withRole('app_system', SYS('notify.dispatch'), async (tx) => {
      const rows = await tx.query<QueuedRow>(sql`SELECT id, borrower_id, to_phone_enc, to_phone_bidx, channel, template_id, template_version, params,
          rendered_text, attempts, dedupe_key, short_link_code
        FROM notifications WHERE status = 'queued' AND next_attempt_at <= ${now} ORDER BY created_at, id LIMIT ${batch}`);
      const out: { row: QueuedRow; phone: string }[] = [];
      for (const row of rows) out.push({ row, phone: await openPhone(tx, row) });
      return out;
    });

    for (const { row, phone } of due) {
      let result: Awaited<ReturnType<MessagingProvider['send']>>;
      try {
        result = await d.outbound.call('messaging', () => d.provider.send({
          channel: row.channel, toE164: phone, text: row.rendered_text, templateId: row.template_id, templateVersion: row.template_version,
          idempotencyKey: row.id,
        }), { isFailure: () => true });
      } catch {
        result = { status: 'rejected', reason: 'transient' };          // timeout or open breaker
      }
      await plane.db.withRole('app_system', SYS('notify.dispatch'), async (tx) => {
        const at = d.clock.now();
        if (result.status === 'sent') {
          await tx.execute(sql`UPDATE notifications SET status = 'sent', sent_at = ${at}, attempts = attempts + 1, provider = ${d.provider.name},
            provider_ref = ${result.providerRef} WHERE id = ${row.id} AND status = 'queued'`);
          s.sent++;
          return;
        }
        const attempts = row.attempts + 1;
        if (result.reason === 'transient' && attempts < NOTIFY_MAX_ATTEMPTS) {
          await tx.execute(sql`UPDATE notifications SET attempts = ${attempts}, next_attempt_at = ${new Date(at.getTime() + notifyBackoffMs(attempts))}
            WHERE id = ${row.id} AND status = 'queued'`);
          s.retried++;
          return;
        }
        await tx.execute(sql`UPDATE notifications SET status = 'failed', attempts = ${attempts} WHERE id = ${row.id} AND status = 'queued'`);
        s.failed++;
        if (row.channel === 'whatsapp' && (await insertFallback(tx, row, phone))) s.fallbacks++;
      });
    }

    // time-based fallback: WhatsApp sent but not delivered (OTP 30 s, others 120 s)
    await plane.db.withRole('app_system', SYS('notify.dispatch'), async (tx) => {
      const stale = await tx.query<QueuedRow>(sql`SELECT n.id, n.borrower_id, n.to_phone_enc, n.to_phone_bidx, n.channel, n.template_id, n.template_version,
          n.params, n.rendered_text, n.attempts, n.dedupe_key, n.short_link_code
        FROM notifications n
        WHERE n.channel = 'whatsapp' AND n.status = 'sent' AND n.delivered_at IS NULL
          AND n.sent_at <= ${new Date(now.getTime() - OTP_FALLBACK_MS)}
          AND (n.template_id = 'OTP_CODE' OR n.sent_at <= ${new Date(now.getTime() - OTHER_FALLBACK_MS)})
          AND NOT EXISTS (SELECT 1 FROM notifications f WHERE f.fallback_of = n.id)
        ORDER BY n.sent_at LIMIT ${batch}`);
      for (const row of stale) if (await insertFallback(tx, row, await openPhone(tx, row))) s.fallbacks++;
    });

    // delivery receipts (mock: immediate)
    const receipts = d.provider.drainReceipts?.() ?? [];
    if (receipts.length) {
      await plane.db.withRole('app_system', SYS('notify.receipts'), async (tx) => {
        for (const r of receipts) s.delivered += (await applyReceipt(tx, r, d.clock.now())) ? 1 : 0;
      });
    }

    if (d.control && d.email && (d.isWebPlane?.(plane) ?? true)) s.orgSent = await deliverOrgMail(d.control, d.email, d.clock, batch);
    return s;
  }

  const job: JobDef = {
    name: NOTIFY_DISPATCH_JOB, schedule: { every: '2s' }, plane: 'data',
    runKey: ({ now }) => `poll:${now.getTime()}`,
    async run(ctx) {
      const stats = await runOnce(ctx.plane);
      return { stats: { ...stats } };
    },
  };

  return { runOnce, job };
}

/** Marks a notification delivered/failed from a provider receipt (the /hooks/mensajes route and the dispatcher). */
export async function applyReceipt(tx: Tx, r: { providerRef: string; status: 'delivered' | 'failed' }, at: Date): Promise<boolean> {
  const res = r.status === 'delivered'
    ? await tx.execute(sql`UPDATE notifications SET status = 'delivered', delivered_at = ${at} WHERE provider_ref = ${r.providerRef} AND status = 'sent'`)
    : await tx.execute(sql`UPDATE notifications SET status = 'failed' WHERE provider_ref = ${r.providerRef} AND status = 'sent'`);
  return res.rowCount > 0;
}

/** Sends queued org e-mails (control plane) after their transaction committed. */
export async function deliverOrgMail(control: ControlPlaneHandle, email: EmailSink, clock: Clock, batch = 50): Promise<number> {
  const rows = await control.db.withRole('ctl_system', SYS('notify.org_mail'), (tx) =>
    tx.query<{ id: string; to_email: string; template_id: string; rendered_text: string }>(
      sql`SELECT id, to_email, template_id, rendered_text FROM org_notifications WHERE status = 'queued' ORDER BY created_at LIMIT ${batch}`));
  let n = 0;
  for (const r of rows) {
    try {
      await email.send(r.to_email, r.template_id, r.rendered_text);
      await control.db.withRole('ctl_system', SYS('notify.org_mail'), (tx) =>
        tx.execute(sql`UPDATE org_notifications SET status = 'sent', sent_at = ${clock.now()} WHERE id = ${r.id} AND status = 'queued'`));
      n++;
    } catch {
      // stays queued; the next pass retries
    }
  }
  return n;
}

/** Mock e-mail transport: one outbox line per message (dev / tests). */
export function outboxEmail(outbox: OutboxSink, clock: Clock): EmailSink {
  return {
    async send(to, template, text) {
      outbox.write({ at: clock.now().toISOString(), channel: 'email', to_masked: maskRecipient(to), template, version: 1, text, status: 'sent', provider_ref: null }, to);
    },
  };
}
