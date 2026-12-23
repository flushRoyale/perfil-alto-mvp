// EventBus + dispatcher (§3.5 events.dispatch, §20.5): events are written in the caller's transaction (a rollback
// drops them) and kick the dispatcher after commit; each handler has its own cursor in event_consumers; a failing
// handler is retried without advancing; a poison event is skipped after maxAttempts with A15; EVENT_PRODUCERS and
// payload hygiene are enforced.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EventHandlerDef } from '../../src/contracts/module.ts';
import type { Uuid } from '../../src/contracts/primitives.ts';
import { sql } from '../../src/platform/db/index.ts';
import { EventPayloadError, EventProducerError, createDispatcher, createEventBus, type Dispatcher } from '../../src/platform/events/index.ts';
import { adminSql, claims, openTestPlane, type TestPlane } from '../harness/index.ts';

let t: TestPlane;
const kicks: string[] = [];
const alerts: { rule: string; dedupeKey: string }[] = [];
const bus = () => createEventBus({ jobs: { kick: (n) => { kicks.push(n); } }, ids: t.ids });
const silent = { debug() {}, info() {}, warn() {}, error() {} };

beforeAll(async () => { t = await openTestPlane(); });
afterAll(() => t.close());

const borrower = (): Uuid => t.ids.uuid();

describe('EventBus', () => {
  it('writes the event in the caller\'s transaction and kicks events.dispatch only after commit', async () => {
    const id = await t.db.withRole('app_system', claims.system(), async (tx) => {
      const e = await bus().emit(tx, 'borrower.deleted', { borrower_id: borrower() });
      expect(kicks).toEqual([]);
      return e;
    });
    expect(kicks).toEqual(['events.dispatch']);
    const [row] = await adminSql<{ name: string; event_id: string }>(t.db, 'SELECT name, event_id FROM domain_events WHERE event_id = $1', [id]);
    expect(row?.name).toBe('borrower.deleted');
    await expect(t.db.withRole('app_system', claims.system(), async (tx) => {
      await bus().emit(tx, 'borrower.deleted', { borrower_id: borrower() });
      throw new Error('rollback');
    })).rejects.toThrow('rollback');
    expect(kicks).toEqual(['events.dispatch']);
    const [n] = await adminSql<{ n: number }>(t.db, 'SELECT count(*)::int AS n FROM domain_events');
    expect(n?.n).toBe(1);
  });

  it('enforces EVENT_PRODUCERS on producer-bound buses and payload hygiene', async () => {
    await t.db.withRole('app_system', claims.system(), async (tx) => {
      await expect(bus().forProducer('lender').emit(tx, 'consent.granted', {} as never)).rejects.toBeInstanceOf(EventProducerError);
      await expect(bus().forProducer('selfservice').emit(tx, 'borrower.deleted', { borrower_id: 'Juana Mamani' as Uuid })).rejects.toBeInstanceOf(EventPayloadError);
      await expect(bus().emit(tx, 'income.changed', { borrower_id: borrower(), source: 'self_report', months: ['2026-09' as never] })).resolves.toMatch(/^[0-9a-f-]{36}$/);
      await expect(bus().emit(tx, 'borrower.deleted', { borrower_id: '70000001' as Uuid, extra: 'x'.repeat(10) } as never)).rejects.toBeInstanceOf(EventPayloadError);
    });
  });

  it('a borrower session can emit only about itself (event_emit)', async () => {
    const me = borrower();
    const c = claims.borrower(me);
    await expect(t.db.withRole('app_borrower', c, (tx) => tx.query(sql`SELECT event_emit('borrower.deleted', ${{ borrower_id: borrower() }}::jsonb)`)))
      .rejects.toThrow(/emits only about itself/);
    await expect(t.db.withRole('app_borrower', c, (tx) => tx.query(sql`SELECT event_emit('Bad Name', ${{}}::jsonb)`))).rejects.toThrow(/bad name/);
  });
});

describe('dispatcher', () => {
  let delivered: string[];
  let flaky: number;
  let dispatcher: Dispatcher;
  const handlers: EventHandlerDef[] = [];

  beforeAll(async () => {
    delivered = [];
    flaky = 0;
    handlers.push(
      { id: 'test.ok', event: 'borrower.deleted', handle: async (ev, ctx) => {
        delivered.push(ev.event_id);
        await ctx.tx.query(sql`SELECT 1`);                                  // runs inside the dispatcher's app_system tx
      } },
      { id: 'test.flaky', event: 'borrower.deleted', handle: async () => { flaky++; if (flaky <= 2) throw new Error('not yet'); } },
      { id: 'test.poison', event: 'income.changed', handle: async () => { throw new Error('always'); } },
    );
    dispatcher = createDispatcher({ db: t.db, plane: 'BO-B', clock: t.clock, handlers: () => handlers, log: silent, maxAttempts: 3,
      alerts: { raise: async (a) => { alerts.push(a); } },
      contextFor: () => ({ platform: {} as never, services: {} as never, log: silent }) });
  });

  it('delivers every matching event once per handler and keeps one cursor per handler', async () => {
    const r1 = await dispatcher.dispatch();
    expect(delivered).toHaveLength(1);                                       // the one committed borrower.deleted
    expect(r1.byHandler['test.ok']).toBe(1);
    expect(r1.failed).toBe(2);                                               // test.flaky (1st try) + test.poison (1st try)
    expect((await dispatcher.dispatch()).byHandler['test.ok']).toBeUndefined();   // nothing new for test.ok
    const cursors = await adminSql<{ handler: string; last_seq: number }>(t.db, 'SELECT handler, last_seq FROM event_consumers ORDER BY handler');
    const okSeq = cursors.find((c) => c.handler === 'test.ok')?.last_seq;
    expect(okSeq).toBeGreaterThan(0);
    expect(cursors.find((c) => c.handler === 'test.flaky')?.last_seq ?? 0).toBe(0);    // failed: not advanced (the row rolls back too)
  });

  it('retries a failing handler until it succeeds, and skips a poison event after maxAttempts with A15', async () => {
    const r = await dispatcher.dispatch();                                     // flaky: 3rd call succeeds; poison: 3rd failure → A15
    expect(r.byHandler['test.flaky']).toBe(1);
    expect(alerts).toEqual([expect.objectContaining({ rule: 'A15' })]);
    const r2 = await dispatcher.dispatch();                                    // poison skipped (cursor advanced)
    expect(r2.skipped).toBe(1);
    expect(dispatcher.poisoned()).toEqual([expect.objectContaining({ handler: 'test.poison' })]);
    const [p] = await adminSql<{ last_seq: number }>(t.db, "SELECT last_seq FROM event_consumers WHERE handler = 'test.poison'");
    expect(p?.last_seq).toBeGreaterThan(0);
  });

  it('new events after commit are picked up by the next pass in seq order', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      ids.push(await t.db.withRole('app_system', claims.system(), (tx) => bus().emit(tx, 'borrower.deleted', { borrower_id: borrower() })));
    }
    const before = delivered.length;
    await dispatcher.dispatch();
    expect(delivered.slice(before)).toEqual(ids);
  });
});
