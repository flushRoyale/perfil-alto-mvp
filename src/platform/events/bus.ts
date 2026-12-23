// EventBus (§20.2, §20.5): domain events go to the transactional outbox domain_events through event_emit() in the
// caller's transaction (a rollback drops them), and the dispatcher is kicked after commit. Payloads are ids, codes,
// counts and booleans only (§20.0). A producer-bound bus enforces EVENT_PRODUCERS (who may emit each event).
import { EVENT_PRODUCERS, type DomainEventName, type DomainEventPayload } from '../../contracts/events.ts';
import type { EventBus, JobsService, Tx } from '../../contracts/platform.ts';
import type { Uuid } from '../../contracts/primitives.ts';
import type { ModuleKey } from '../../contracts/vocab.ts';
import { sql } from '../db/sql.ts';

export const EVENTS_DISPATCH_JOB = 'events.dispatch';
export const MAX_EVENT_PAYLOAD_BYTES = 4096;

export class EventPayloadError extends Error {
  constructor(message: string) { super(message); this.name = 'EventPayloadError'; }
}
export class EventProducerError extends Error {
  constructor(name: string, producer: string) { super(`${producer} may not emit ${name} (EVENT_PRODUCERS)`); this.name = 'EventProducerError'; }
}

const SAFE_STRING = /^[A-Za-z0-9][A-Za-z0-9_.:/#-]{0,79}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Payload hygiene (§20.0): ids, codes, counts, booleans, null and arrays of those - never names, amounts or text. */
export function checkEventPayload(name: string, payload: unknown, path = 'payload', depth = 0): void {
  if (payload === null || typeof payload === 'boolean') return;
  if (typeof payload === 'number') {
    if (!Number.isSafeInteger(payload)) throw new EventPayloadError(`${name}: ${path} must be an integer`);
    return;
  }
  if (typeof payload === 'string') {
    if (UUID.test(payload)) return;
    if (!SAFE_STRING.test(payload) || /\d{7,}/.test(payload)) throw new EventPayloadError(`${name}: ${path} is not an id or code`);
    return;
  }
  if (depth > 3) throw new EventPayloadError(`${name}: ${path} is nested too deep`);
  if (Array.isArray(payload)) { payload.forEach((v, i) => checkEventPayload(name, v, `${path}[${i}]`, depth + 1)); return; }
  if (typeof payload === 'object') {
    for (const [k, v] of Object.entries(payload as Record<string, unknown>)) checkEventPayload(name, v, `${path}.${k}`, depth + 1);
    return;
  }
  throw new EventPayloadError(`${name}: ${path} has an unsupported type`);
}

export interface EventBusOptions {
  jobs: JobsService;
  ids: { uuid(): Uuid };
  /** When set, emit() refuses events this producer does not own (module-bound buses, §20.5). */
  producer?: ModuleKey | 'foundation';
}

export interface PlatformEventBus extends EventBus {
  /** A bus bound to one producer (module or foundation). */
  forProducer(producer: ModuleKey | 'foundation'): PlatformEventBus;
}

export function createEventBus(o: EventBusOptions): PlatformEventBus {
  return {
    async emit<N extends DomainEventName>(tx: Tx, name: N, payload: DomainEventPayload<N>): Promise<Uuid> {
      if (!(name in EVENT_PRODUCERS)) throw new EventPayloadError(`unknown event ${name}`);
      if (o.producer && EVENT_PRODUCERS[name] !== o.producer) throw new EventProducerError(name, o.producer);
      checkEventPayload(name, payload);
      const json = JSON.stringify(payload);
      if (Buffer.byteLength(json, 'utf8') > MAX_EVENT_PAYLOAD_BYTES) throw new EventPayloadError(`${name}: payload over 4 KiB`);
      const id = o.ids.uuid();
      await tx.one(sql`SELECT event_emit(${name}, ${payload}::jsonb, ${id}) AS id`);
      tx.afterCommit(() => o.jobs.kick(EVENTS_DISPATCH_JOB));
      return id;
    },
    forProducer: (producer) => createEventBus({ ...o, producer }),
  };
}
