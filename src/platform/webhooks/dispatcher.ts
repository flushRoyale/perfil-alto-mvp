// webhooks.dispatch (§3.5, §8.4): every 5 s + kick. Delivers webhook_outbox rows to the lender's approved webhook
// URL (control api_clients), signed with RFC 9421, at least once, in order per consent: a row goes out only when
// every lower consent_seq of its consent is delivered or dead. Retries 1 m, 5 m, 15 m, 1 h, 6 h, 24 h, 24 h, 24 h;
// then `dead` + A14. Each lender has its own breaker (webhook:<lender>, 10 s timeout). Receivers dedupe by `id`.
import type { JobDef } from '../../contracts/module.ts';
import type { AlertService, Clock, ControlPlaneHandle, JobsService, Logger, PlaneHandle, Tx } from '../../contracts/platform.ts';
import type { Uuid } from '../../contracts/primitives.ts';
import { jcs } from '../crypto/jcs.ts';
import { sql } from '../db/sql.ts';
import { BreakerOpenError, AdapterTimeoutError, type Outbound } from '../http/outbound.ts';
import { signWebhook } from './signing.ts';
import { WebhookTransportError, type WebhookTransport } from './transport.ts';

export const WEBHOOKS_DISPATCH_JOB = 'webhooks.dispatch';
/** Waits after the 1st..8th failed attempt (§8.4); the 9th failure makes the row dead. */
export const WEBHOOK_BACKOFF_MS: readonly number[] = [60_000, 300_000, 900_000, 3_600_000, 21_600_000, 86_400_000, 86_400_000, 86_400_000];

export type WebhookEventType = 'consent.granted' | 'consent.revoked' | 'consent.expired' | 'profile.updated';

/** Enqueues a webhook in the caller's transaction (webhook_enqueue checks the consent against the role) and kicks the dispatcher after commit. */
export async function enqueueWebhook(tx: Tx, jobs: JobsService, w: { id: Uuid; lenderId: string; eventId: Uuid; eventType: WebhookEventType; consentId: string;
  payload: Record<string, unknown>; dedupeKey?: string }): Promise<Uuid> {
  const r = await tx.one<{ id: Uuid }>(sql`SELECT webhook_enqueue(${{ id: w.id, lender_id: w.lenderId, event_id: w.eventId, event_type: w.eventType, consent_id: w.consentId,
    payload: w.payload, ...(w.dedupeKey ? { dedupe_key: w.dedupeKey } : {}) }}::jsonb) AS id`);
  tx.afterCommit(() => jobs.kick(WEBHOOKS_DISPATCH_JOB));
  return r.id;
}

export interface WebhookDispatcherDeps {
  control: ControlPlaneHandle;
  clock: Clock;
  outbound: Outbound;
  transport: WebhookTransport;
  alerts?: Pick<AlertService, 'raise'>;
  log?: Logger;
  batch?: number;
}

interface OutboxRow {
  id: Uuid; lender_id: string; event_id: Uuid; event_type: WebhookEventType; consent_id: string; consent_seq: number; payload: Record<string, unknown>;
  attempts: number; created_at: Date;
}

const SYS = { request_id: 'req_webhooks_dispatch', job: WEBHOOKS_DISPATCH_JOB };

/** The §8.4 body: {id, type, created_at, plane, consent_seq, data} as JCS bytes. */
export function webhookBody(plane: string, r: Pick<OutboxRow, 'event_id' | 'event_type' | 'created_at' | 'consent_seq' | 'payload'>): Buffer {
  return jcs({ id: r.event_id, type: r.event_type, created_at: r.created_at.toISOString(), plane, consent_seq: r.consent_seq, data: r.payload });
}

export function createWebhookDispatcher(d: WebhookDispatcherDeps) {
  const batch = d.batch ?? 20;

  async function endpointOf(plane: PlaneHandle, lenderId: string): Promise<string | null> {
    const r = await d.control.db.withRole('ctl_system', SYS, (tx) => tx.maybeOne<{ webhook_url: string }>(sql`SELECT webhook_url FROM api_clients
      WHERE org_id = ${lenderId} AND plane = ${plane.id} AND status = 'active' AND webhook_enabled AND webhook_url IS NOT NULL ORDER BY created_at LIMIT 1`));
    return r?.webhook_url ?? null;
  }

  async function runOnce(plane: PlaneHandle): Promise<{ delivered: number; failed: number; dead: number }> {
    const now = d.clock.now();
    const rows = await plane.db.withRole('app_system', SYS, (tx) => tx.query<OutboxRow>(sql`SELECT o.id, o.lender_id, o.event_id, o.event_type, o.consent_id,
        o.consent_seq, o.payload, o.attempts, o.created_at
      FROM webhook_outbox o
      WHERE o.status IN ('pending', 'failed') AND o.next_attempt_at <= ${now}
        AND NOT EXISTS (SELECT 1 FROM webhook_outbox p WHERE p.consent_id = o.consent_id AND p.consent_seq < o.consent_seq AND p.status IN ('pending', 'failed'))
      ORDER BY o.created_at, o.consent_seq LIMIT ${batch}`));
    const stats = { delivered: 0, failed: 0, dead: 0 };
    for (const row of rows) {
      const url = await endpointOf(plane, row.lender_id);
      let status = 0;
      let error: string | null = null;
      if (!url) {
        error = 'no_webhook';
      } else {
        const signed = signWebhook(plane.kms, { url, body: webhookBody(plane.id, row), eventId: row.event_id, created: Math.floor(d.clock.now().getTime() / 1000) });
        try {
          const res = await d.outbound.call(`webhook:${row.lender_id}`, (signal) => d.transport.deliver({ url, headers: signed.headers, body: signed.body, timeoutMs: 10_000, signal }),
            { timeoutMs: 10_000 });
          status = res.status;
          if (status < 200 || status > 299) error = `http_${status}`;
        } catch (e) {
          error = e instanceof BreakerOpenError ? 'breaker_open' : e instanceof AdapterTimeoutError ? 'timeout' : e instanceof WebhookTransportError ? e.code : 'network';
        }
      }
      const at = d.clock.now();
      const attempts = row.attempts + 1;
      await plane.db.withRole('app_system', SYS, async (tx) => {
        if (!error) {
          await tx.execute(sql`UPDATE webhook_outbox SET status = 'delivered', delivered_at = ${at}, attempts = ${attempts}, last_status_code = ${status}, last_error = NULL
            WHERE id = ${row.id}`);
          stats.delivered++;
          return;
        }
        const wait = WEBHOOK_BACKOFF_MS[attempts - 1];
        if (wait === undefined) {
          await tx.execute(sql`UPDATE webhook_outbox SET status = 'dead', attempts = ${attempts}, last_status_code = ${status || null}, last_error = ${error} WHERE id = ${row.id}`);
          stats.dead++;
          tx.afterCommit(() => { void d.alerts?.raise({ rule: 'A14', severity: 'medium', dedupeKey: `webhook_dead:${row.lender_id}`, subject: { lender_id: row.lender_id, outbox_id: row.id }, plane: plane.id }).catch(() => {}); });
          return;
        }
        await tx.execute(sql`UPDATE webhook_outbox SET status = 'failed', attempts = ${attempts}, next_attempt_at = ${new Date(at.getTime() + wait)},
          last_status_code = ${status || null}, last_error = ${error} WHERE id = ${row.id}`);
        stats.failed++;
      });
      if (error) d.log?.warn('webhooks.delivery_failed', { outbox_id: row.id, attempt: attempts, error });
    }
    return stats;
  }

  const job: JobDef = {
    name: WEBHOOKS_DISPATCH_JOB, schedule: { every: '5s' }, plane: 'data',
    runKey: ({ now }) => `poll:${now.getTime()}`,
    async run(ctx) { return { stats: { ...(await runOnce(ctx.plane)) } }; },
  };
  return { runOnce, job };
}
