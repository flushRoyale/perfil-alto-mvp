// NotifyService (§17.2, §20.2): enqueue() validates every param by kind, renders the final text (footer included),
// runs the guard and inserts the row through notify_enqueue() in the CALLER's transaction - the text is final at
// that point. A guard hit stores the row as blocked_by_guard with its reason ('[bloqueado]' as text), writes the
// audit event notification.blocked_by_guard and raises A15 after commit; nothing is sent. notify.dispatch sends
// after commit (WhatsApp first, SMS fallback; dispatcher.ts).
import type { Context } from 'hono';
import type { MessagingProvider } from '../../contracts/adapters.ts';
import type { AppEnv } from '../../contracts/http.ts';
import type { AlertService, Clock, ControlPlaneHandle, JobsService, Logger, NotifyService, Tx } from '../../contracts/platform.ts';
import type { BorrowerId, OrgUserId, Uuid } from '../../contracts/primitives.ts';
import type { NotificationTemplateId, OrgNotificationTemplateId } from '../../contracts/vocab.ts';
import type { PlatformAuditService } from '../audit/service.ts';
import type { PlatformFieldCrypto } from '../crypto/field.ts';
import { sql } from '../db/sql.ts';
import { shortCode } from '../ids/index.ts';
import { normalizePhoneBo } from '../validation/index.ts';
import { guardMessage, type GuardReason } from './guard.ts';
import { maskRecipient, type OutboxSink } from './outbox.ts';
import { renderChannel, fill } from './render.ts';
import type { TemplateRegistry } from './registry.ts';
import { ORG_FOOTER_ES } from './templates.ts';

export const NOTIFY_DISPATCH_JOB = 'notify.dispatch';
export const SHORT_LINK_TTL_DAYS = 30;
export const BLOCKED_TEXT = '[bloqueado]';
export const SHORT_LINK_TARGET = /^\/(s|reclamos)\/[A-Za-z0-9/_-]*$/;

export class NotifyUsageError extends Error {
  constructor(message: string) { super(message); this.name = 'NotifyUsageError'; }
}

interface LinkDraft { code: string; borrowerId: BorrowerId | null; targetPath: string; expiresAt: Date; persisted: boolean }
/** Short links created in a transaction (they are inserted together with the notification that carries them). */
const LINKS = new WeakMap<Tx, Map<string, LinkDraft>>();
const linksOf = (tx: Tx): Map<string, LinkDraft> => {
  let m = LINKS.get(tx);
  if (!m) { m = new Map(); LINKS.set(tx, m); }
  return m;
};

export interface NotifyDeps {
  registry: TemplateRegistry;
  crypto: PlatformFieldCrypto;
  ids: { uuid(): Uuid };
  clock: Clock;
  audit: PlatformAuditService;
  jobs: JobsService;
  provider: MessagingProvider;
  control: ControlPlaneHandle;
  /** WEB_ORIGIN (short links), and the org origins org e-mails may link to. */
  origins: { web: string; partner: string; console: string };
  alerts?: Pick<AlertService, 'raise'>;
  outbox?: OutboxSink;
  log?: Logger;
}

export interface PlatformNotifyService extends NotifyService {
  /** Org e-mail inside a ctl_system transaction (invites: the recipient is the invite e-mail). */
  enqueueOrgIn(tx: Tx, msg: { templateId: OrgNotificationTemplateId; toEmail: string; params: Readonly<Record<string, string>> }): Promise<{ id: Uuid; status: 'queued' | 'blocked_by_guard' }>;
  readonly registry: TemplateRegistry;
}

const hex = (b: Buffer): string => b.toString('hex');

export function createNotifyService(d: NotifyDeps): PlatformNotifyService {
  async function recipientPhone(tx: Tx, to: { borrowerId: BorrowerId } | { phoneE164: string }): Promise<{ phone: string; borrowerId: BorrowerId | null }> {
    if ('phoneE164' in to) {
      const p = normalizePhoneBo(to.phoneE164);
      if (!p) throw new NotifyUsageError('notify: not a Bolivian mobile number');
      return { phone: p, borrowerId: null };
    }
    const row = await tx.maybeOne<{ phone_enc: Buffer }>(sql`SELECT phone_enc FROM borrowers WHERE id = ${to.borrowerId} AND status <> 'deleted'`);
    if (!row) throw new NotifyUsageError('notify: unknown or deleted borrower');
    const phone = await d.crypto.open<string>(tx, { table: 'borrowers', column: 'phone_enc', rowId: to.borrowerId, owner: { borrowerId: to.borrowerId } }, row.phone_enc);
    return { phone, borrowerId: to.borrowerId };
  }

  async function lenderNameOk(tx: Tx, value: string | undefined): Promise<boolean> {
    if (!value) return false;
    const r = await tx.maybeOne<{ ok: number }>(sql`SELECT 1 AS ok FROM grantees WHERE display_name = ${value} LIMIT 1`);
    return r !== null;
  }

  async function enqueueOrgIn(tx: Tx, msg: { templateId: OrgNotificationTemplateId; toEmail: string; params: Readonly<Record<string, string>> }) {
    const t = d.registry.org(msg.templateId);
    if (!t) throw new NotifyUsageError(`notify: unknown org template ${msg.templateId}`);
    const id = d.ids.uuid();
    const text = `${fill(t.text, msg.params)}${ORG_FOOTER_ES}`;
    const reason = guardMessage({ text, params: msg.params, kinds: t.params },
      { webOrigin: d.origins.web, orgOrigins: [d.origins.partner, d.origins.console], templateId: t.id, orgMail: true });
    const status = reason ? 'blocked_by_guard' : 'queued';
    await tx.execute(sql`INSERT INTO org_notifications (id, to_email, template_id, params, rendered_text, status, created_at)
      VALUES (${id}, ${msg.toEmail.toLowerCase()}, ${t.id}, ${reason ? {} : msg.params}::jsonb, ${reason ? BLOCKED_TEXT : text}, ${status}, ${d.clock.now()})`);
    if (reason) {
      await d.audit.append(tx, { action: 'notification.blocked_by_guard', outcome: 'denied', actor: { type: 'system' },
        resource: { type: 'org_notification', id }, details: { template_id: t.id, reason } });
      tx.afterCommit(() => { void d.alerts?.raise({ rule: 'A15', severity: 'medium', dedupeKey: `notify_guard:${t.id}`, subject: { template_id: t.id, reason } }).catch(() => {}); });
    } else {
      tx.afterCommit(() => d.jobs.kick(NOTIFY_DISPATCH_JOB));
    }
    return { id, status: status as 'queued' | 'blocked_by_guard' };
  }

  const service: PlatformNotifyService = {
    registry: d.registry,

    async enqueue(tx, msg) {
      const t = d.registry.get(msg.templateId);
      if (!t) throw new NotifyUsageError(`notify: unknown template ${msg.templateId}`);
      if (!msg.dedupeKey || msg.dedupeKey.length > 200) throw new NotifyUsageError('notify: dedupeKey is required (≤ 200 chars)');
      const links = linksOf(tx);
      const lenderParam = Object.entries(t.params).find(([, k]) => k === 'lender_name')?.[0];
      const lenderOk = lenderParam ? await lenderNameOk(tx, msg.params[lenderParam]) : false;
      const channel = t.channels[0] as 'whatsapp' | 'sms';
      const g = {
        webOrigin: d.origins.web, templateId: t.id, shortLinkCodes: new Set([...links.keys()]),
        isLenderName: (v: string) => lenderOk && v === msg.params[lenderParam as string],
      };
      // both forms must pass, so a later SMS fallback can never be blocked
      let reason: GuardReason | null = null;
      let text = '';
      for (const ch of t.channels) {
        const r = renderChannel(t, msg.params, ch);
        const why = r ? guardMessage({ text: r.text, params: msg.params, kinds: t.params }, g) : 'too_long';
        if (why && !reason) reason = why;
        if (ch === channel && r) text = r.text;
      }
      const status: 'queued' | 'blocked_by_guard' = reason ? 'blocked_by_guard' : 'queued';
      const { phone, borrowerId } = await recipientPhone(tx, msg.to);
      const id = d.ids.uuid();
      const phoneEnc = await d.crypto.seal(tx, { table: 'notifications', column: 'to_phone_enc', rowId: id, owner: { system: 'notify' } }, phone);
      const linkParam = Object.entries(t.params).find(([, k]) => k === 'short_link')?.[0];
      const linkCode = linkParam ? msg.params[linkParam]?.slice(`${d.origins.web}/r/`.length) : undefined;
      const draft = linkCode ? links.get(linkCode) : undefined;
      const p: Record<string, unknown> = {
        id, borrower_id: borrowerId, to_phone_enc: hex(phoneEnc), to_phone_bidx: hex(d.crypto.bidxFor(tx.plane, 'phone', phone)),
        channel, template_id: t.id, template_version: t.version, params: reason ? {} : { ...msg.params },
        rendered_text: reason ? BLOCKED_TEXT : text, status, dedupe_key: msg.dedupeKey,
        ...(reason ? { guard_reason: reason } : {}),
        ...(!reason && draft && !draft.persisted ? { short_link: { code: draft.code, target_path: draft.targetPath, expires_at: draft.expiresAt.toISOString() } } : {}),
      };
      const row = await tx.one<{ id: Uuid }>(sql`SELECT notify_enqueue(${p}::jsonb) AS id`);
      if (!reason && draft) draft.persisted = true;
      if (reason) {
        await d.audit.append(tx, { action: 'notification.blocked_by_guard', outcome: 'denied', actor: { type: 'system' },
          resource: { type: 'notification', id: row.id }, details: { template_id: t.id, reason } });
        tx.afterCommit(() => {
          d.outbox?.write({ at: d.clock.now().toISOString(), channel, to_masked: maskRecipient(phone), template: t.id, version: t.version,
            text: BLOCKED_TEXT, status: 'blocked_by_guard', provider_ref: null }, phone);
          void d.alerts?.raise({ rule: 'A15', severity: 'medium', dedupeKey: `notify_guard:${t.id}`,
            subject: { template_id: t.id, reason: reason as string, notification_id: row.id } }).catch(() => {});
        });
        d.log?.warn('notify.blocked_by_guard', { template_id: t.id, reason, notification_id: row.id });
      } else {
        tx.afterCommit(() => d.jobs.kick(NOTIFY_DISPATCH_JOB));
      }
      return { notificationId: row.id, status };
    },

    async shortLink(tx, borrowerId, targetPath) {
      if (!SHORT_LINK_TARGET.test(targetPath)) throw new NotifyUsageError('notify: short links point only to /s/… or /reclamos/… pages');
      const code = shortCode();
      linksOf(tx).set(code, { code, borrowerId, targetPath, expiresAt: new Date(d.clock.now().getTime() + SHORT_LINK_TTL_DAYS * 86_400_000), persisted: false });
      return `${d.origins.web}/r/${code}`;
    },

    async enqueueOrg(msg) {
      const r = await d.control.db.withRole('ctl_system', { request_id: `req_notify_${d.ids.uuid()}`, job: 'notify.enqueue_org' }, async (tx) => {
        const u = await tx.maybeOne<{ email: string }>(sql`SELECT email FROM org_users WHERE id = ${msg.toOrgUserId as OrgUserId} AND status <> 'offboarded'`);
        if (!u) return null;
        return enqueueOrgIn(tx, { templateId: msg.templateId, toEmail: u.email, params: msg.params });
      });
      if (!r) d.log?.warn('notify.org_recipient_missing', { org_user_id: msg.toOrgUserId });
    },

    enqueueOrgIn,

    async verifyInbound(c: Context<AppEnv>) {
      const rawBody = new Uint8Array(await c.req.arrayBuffer());
      const headers: Record<string, string> = {};
      c.req.raw.headers.forEach((v, k) => { headers[k] = v; });
      return d.provider.verifyInbound({ headers, rawBody });
    },
  };
  return service;
}

export type { NotificationTemplateId };
