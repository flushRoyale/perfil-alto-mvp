// Event dispatcher (§3.5 `events.dispatch`, every 1 s + after-commit kick): each handler has its own cursor in
// event_consumers(handler, last_seq). One event per app_system transaction: the handler runs in that transaction
// and the cursor advances with it, so a handler failure rolls both back and the event is retried on the next pass
// (at-least-once; handlers are idempotent by event_id). After `maxAttempts` failures of the same event the handler
// skips it (cursor advanced), logs it and raises A15, so one poison event cannot block a consumer forever.
import type { DomainEvent, DomainEventName } from '../../contracts/events.ts';
import type { EventContext, EventHandlerDef } from '../../contracts/module.ts';
import type { AlertService, Db, Logger, Tx } from '../../contracts/platform.ts';
import type { Uuid } from '../../contracts/primitives.ts';
import type { Clock } from '../../contracts/platform.ts';
import { sql } from '../db/sql.ts';

export interface DispatchReport { delivered: number; failed: number; skipped: number; byHandler: Record<string, number> }

export interface DispatcherOptions {
  /** The data plane's database (domain events live per data plane). */
  db: Db;
  plane: string;
  handlers: () => readonly EventHandlerDef[];
  /** platform + services of the handler context (A4 wires the real ones). */
  contextFor: (tx: Tx, now: Date) => Omit<EventContext, 'tx' | 'now'>;
  clock: Clock;
  log?: Logger;
  alerts?: Pick<AlertService, 'raise'>;
  /** Events per handler per pass (default 100). */
  batch?: number;
  maxAttempts?: number;
}

export interface Dispatcher {
  dispatch(): Promise<DispatchReport>;
  /** Event ids the handler skipped after repeated failures (tests, /c/sistema). */
  poisoned(): readonly { handler: string; eventId: string; seq: number }[];
}

export function createDispatcher(o: DispatcherOptions): Dispatcher {
  const failures = new Map<string, number>();                      // `${handler}#${seq}` → failed attempts
  const poisoned: { handler: string; eventId: string; seq: number }[] = [];
  const maxAttempts = o.maxAttempts ?? 5;

  async function handleOne(h: EventHandlerDef): Promise<'delivered' | 'none' | 'failed' | 'skipped'> {
    let seen: { seq: number; event_id: string } | null = null;
    try {
      return await o.db.withRole('app_system', { request_id: `req_events_${h.id}`, job: 'events.dispatch' }, async (tx) => {
        await tx.execute(sql`INSERT INTO event_consumers (handler, last_seq, updated_at) VALUES (${h.id}, 0, ${o.clock.now()})
          ON CONFLICT (handler) DO NOTHING`);
        const cur = await tx.one<{ last_seq: number }>(sql`SELECT last_seq FROM event_consumers WHERE handler = ${h.id} FOR UPDATE`);
        const ev = await tx.maybeOne<{ seq: number; event_id: string; name: string; payload: Record<string, unknown>; occurred_at: Date }>(
          sql`SELECT seq, event_id, name, payload, occurred_at FROM domain_events WHERE seq > ${cur.last_seq} AND name = ${h.event}
              ORDER BY seq LIMIT 1`);
        if (!ev) return 'none';
        seen = { seq: Number(ev.seq), event_id: ev.event_id };
        const key = `${h.id}#${ev.seq}`;
        if ((failures.get(key) ?? 0) >= maxAttempts) {
          await tx.execute(sql`UPDATE event_consumers SET last_seq = ${ev.seq}, updated_at = ${o.clock.now()} WHERE handler = ${h.id}`);
          failures.delete(key);
          poisoned.push({ handler: h.id, eventId: ev.event_id, seq: Number(ev.seq) });
          return 'skipped';
        }
        const now = o.clock.now();
        const domainEvent: DomainEvent = {
          event_id: ev.event_id as Uuid, seq: Number(ev.seq), name: ev.name as DomainEventName,
          payload: ev.payload as DomainEvent['payload'], occurred_at: ev.occurred_at.toISOString() as DomainEvent['occurred_at'],
        };
        await h.handle(domainEvent, { tx, now, ...o.contextFor(tx, now) });
        await tx.execute(sql`UPDATE event_consumers SET last_seq = ${ev.seq}, updated_at = ${o.clock.now()} WHERE handler = ${h.id}`);
        failures.delete(key);
        return 'delivered';
      });
    } catch (e) {
      const s = seen as { seq: number; event_id: string } | null;
      if (!s) throw e;
      const key = `${h.id}#${s.seq}`;
      const n = (failures.get(key) ?? 0) + 1;
      failures.set(key, n);
      o.log?.error('events.handler_failed', { handler: h.id, event_id: s.event_id, seq: s.seq, attempt: n }, e);
      if (n === maxAttempts) {
        await o.alerts?.raise({ rule: 'A15', severity: 'medium', dedupeKey: `event:${h.id}:${s.seq}`,
          subject: { handler: h.id, event_id: s.event_id, plane: o.plane, kind: 'event_handler_failing' } })
          .catch((err: unknown) => o.log?.error('events.alert_failed', { handler: h.id }, err));
      }
      return 'failed';
    }
  }

  return {
    async dispatch() {
      const report: DispatchReport = { delivered: 0, failed: 0, skipped: 0, byHandler: {} };
      const handlers = [...o.handlers()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const ids = new Set<string>();
      for (const h of handlers) {
        if (ids.has(h.id)) throw new Error(`event handler ${h.id} registered twice`);
        ids.add(h.id);
      }
      for (const h of handlers) {
        for (let i = 0; i < (o.batch ?? 100); i++) {
          const r = await handleOne(h);
          if (r === 'none') break;
          if (r === 'failed') { report.failed++; break; }
          if (r === 'skipped') { report.skipped++; continue; }
          report.delivered++;
          report.byHandler[h.id] = (report.byHandler[h.id] ?? 0) + 1;
        }
      }
      return report;
    },
    poisoned: () => poisoned,
  };
}
