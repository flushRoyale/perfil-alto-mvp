import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NestedTransactionError } from '../../src/contracts/errors.ts';
import type { Claims } from '../../src/contracts/platform.ts';
import { PERSONAS } from '../../src/contracts/personas.ts';
import {
  DbUsageError, NoRowsError, TooManyRowsError, TransactionClosedError, TransactionTimeoutError, claimsOf, createDb, isPgError, openPglite, PG, sql,
  type PlatformDb,
} from '../../src/platform/db/index.ts';
import { InsideTransactionError, isInTransaction } from '../../src/platform/db/txContext.ts';
import { hashPin } from '../../src/platform/crypto/pin.ts';
import { memorySink, createLogger } from '../../src/platform/logging/index.ts';
import { FakeClock, adminExec, adminSql, openTestDb } from '../harness/index.ts';

const juana = PERSONAS.borrowers.juana.id;
const rosa = PERSONAS.borrowers.rosa.id;
const borrowerClaims = (borrowerId: string): Claims => ({
  request_id: 'req_test', borrower_id: borrowerId, session_id: '0192f0aa-0000-7000-8000-0000000000aa',
  device_id: '0192f0aa-0000-7000-8000-0000000000bb', actor_type: 'borrower',
});
const system: Claims = { request_id: 'req_sys', job: 'test.job' };

let clock: FakeClock;
let db: PlatformDb;
let control: PlatformDb;

beforeAll(async () => {
  clock = new FakeClock('2026-10-12T14:00:00.000Z');
  db = await openTestDb({ plane: 'BO-B', clock, watchdog: { mode: 'abort', timers: clock } });
  control = await openTestDb({ plane: 'control', clock });
  await adminExec(db, `
    CREATE TABLE notes (id serial PRIMARY KEY, borrower_id uuid NOT NULL, body text NOT NULL);
    ALTER TABLE notes ENABLE ROW LEVEL SECURITY; ALTER TABLE notes FORCE ROW LEVEL SECURITY;
    CREATE POLICY own ON notes TO app_borrower USING (borrower_id = nullif(current_setting('app.borrower_id', true), '')::uuid)
      WITH CHECK (borrower_id = nullif(current_setting('app.borrower_id', true), '')::uuid);
    CREATE POLICY sys ON notes TO app_system USING (true) WITH CHECK (true);
    GRANT SELECT, INSERT ON notes TO app_borrower; GRANT SELECT, INSERT, UPDATE, DELETE ON notes TO app_system;
    GRANT USAGE ON SEQUENCE notes_id_seq TO app_borrower, app_system;
    INSERT INTO notes (borrower_id, body) VALUES ('${juana}', 'j1'), ('${juana}', 'j2'), ('${rosa}', 'r1');
  `);
});
afterAll(async () => { await db.close(); await control.close(); });

describe('withRole (§2.4, §4.2)', () => {
  it('sets the role and every claim for the transaction only, plus the now claim from the clock', async () => {
    const r = await db.withRole('app_borrower', borrowerClaims(juana), (tx) => tx.one<{ who: string; b: string; rid: string; now: string; actor: string }>(sql`
      SELECT current_user AS who, current_setting('app.borrower_id', true) AS b, current_setting('app.request_id', true) AS rid,
             current_setting('app.now', true) AS now, current_setting('app.actor_type', true) AS actor`));
    expect(r).toEqual({ who: 'app_borrower', b: juana, rid: 'req_test', now: '2026-10-12T14:00:00.000Z', actor: 'borrower' });
    const after = await adminSql<{ who: string; b: string }>(db, `SELECT current_user AS who, current_setting('app.borrower_id', true) AS b`);
    expect(after[0]).toEqual({ who: 'postgres', b: '' });
    clock.advance('1h');
    const now = await db.withRole('app_system', system, (tx) => tx.one<{ now: string }>(sql`SELECT current_setting('app.now', true) AS now`));
    expect(now.now).toBe('2026-10-12T15:00:00.000Z');
  });

  it('RLS applies under the role (the superuser bypasses it, so withRole is the only query API)', async () => {
    const mine = await db.withRole('app_borrower', borrowerClaims(juana), (tx) => tx.query<{ body: string }>(sql`SELECT body FROM notes ORDER BY id`));
    expect(mine.map((r) => r.body)).toEqual(['j1', 'j2']);
    const all = await adminSql(db, 'SELECT * FROM notes');
    expect(all).toHaveLength(3);
    await expect(db.withRole('app_borrower', borrowerClaims(juana), (tx) => tx.execute(sql`INSERT INTO notes (borrower_id, body) VALUES (${rosa}, 'x')`)))
      .rejects.toMatchObject({ code: '42501' });
    await expect(db.withRole('app_lender', { request_id: 'r', lender_id: PERSONAS.orgs.bancoa.id, actor_type: 'api_client', actor_id: 'x' },
      (tx) => tx.query(sql`SELECT * FROM notes`))).rejects.toSatisfy((e) => isPgError(e) && e.code === PG.insufficientPrivilege);
  });

  it('validates roles per plane and the claims (names, required per role, now forbidden in pilot)', async () => {
    await expect(db.withRole('ctl_org', system, async () => 1)).rejects.toThrow(DbUsageError);
    await expect(control.withRole('app_system', system, async () => 1)).rejects.toThrow(/does not exist on plane control/);
    await expect(db.withRole('app_borrower', { request_id: 'r' }, async () => 1)).rejects.toThrow(/missing claims: borrower_id, session_id, device_id, actor_type/);
    await expect(db.withRole('app_system', { ...system, evil: 'x' } as unknown as Claims, async () => 1)).rejects.toThrow(/unknown claim evil/);
    const pilot = await openTestDb({ plane: 'BO-B', launchMode: 'pilot' });
    await expect(pilot.withRole('app_system', { ...system, now: '2026-01-01T00:00:00.000Z' }, async () => 1)).rejects.toThrow(/forbidden in pilot/);
    const pilotNow = await pilot.withRole('app_system', system, (tx) => tx.one<{ n: string | null }>(sql`SELECT nullif(current_setting('app.now', true), '') AS n`));
    expect(pilotNow).toEqual({ n: null });                                 // app_now() falls back to now() in pilot
    await pilot.close();
    expect(await control.withRole('ctl_system', system, (tx) => tx.one<{ who: string }>(sql`SELECT current_user AS who`))).toEqual({ who: 'ctl_system' });
  });

  it('nesting withRole on the same plane throws NestedTransactionError instead of deadlocking; other planes are fine', async () => {
    await expect(db.withRole('app_system', system, () => db.withRole('app_system', system, async () => 1))).rejects.toThrow(NestedTransactionError);
    await expect(db.withRole('app_system', system, () => adminSql(db, 'SELECT 1'))).rejects.toThrow(NestedTransactionError);
    const r = await db.withRole('app_system', system, async () => control.withRole('ctl_system', system, async () => isInTransaction('BO-B') && isInTransaction('control')));
    expect(r).toBe(true);
    expect(isInTransaction()).toBe(false);
    const ok = await db.withRole('app_system', system, async () => 'still works');
    expect(ok).toBe('still works');
  });

  it('the 2 s watchdog aborts and rolls back a transaction left open, naming the call site; the db stays usable', async () => {
    let release!: () => void;
    const stuck = new Promise<void>((r) => { release = r; });
    let late: unknown;
    const p = db.withRole('app_system', system, async (tx) => {
      await tx.execute(sql`INSERT INTO notes (borrower_id, body) VALUES (${rosa}, 'stuck')`);
      await stuck;                                                         // e.g. a vendor call inside a transaction
      try { await tx.query(sql`SELECT 1`); } catch (e) { late = e; }
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    clock.advance('1999ms');
    clock.advance('1ms');
    const err = await p.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransactionTimeoutError);
    expect((err as TransactionTimeoutError).message).toMatch(/open longer than 2000 ms \(opened at .*db\.test\.ts/);
    release();
    await new Promise((r) => setImmediate(r));
    expect(late).toBeInstanceOf(TransactionClosedError);
    expect(await adminSql(db, `SELECT * FROM notes WHERE body = 'stuck'`)).toHaveLength(0);
    expect(await db.withRole('app_system', system, async () => 'usable')).toBe('usable');
  });

  it('in staging/pilot the watchdog only logs (and the transaction completes)', async () => {
    const sink = memorySink();
    const c = new FakeClock();
    const staging = createDb(await openPglite(), {
      plane: 'BO-B', launchMode: 'staging', clock: c, log: createLogger({ sink }), watchdog: { mode: 'log', timers: c },
    });
    await adminExec(staging, 'CREATE ROLE app_system NOLOGIN');
    let release!: () => void;
    const p = staging.withRole('app_system', system, async () => { await new Promise<void>((r) => { release = r; }); return 'done'; });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    c.advance('2s');
    release();
    expect(await p).toBe('done');
    expect(sink.records.map((r) => r.event)).toEqual(['db.tx_watchdog']);
    expect(sink.records[0]?.ids).toMatchObject({ plane: 'BO-B', role: 'app_system', limit_ms: 2000, aborted: false });
    await staging.close();
  });

  it('one / maybeOne / execute / setClaim / afterCommit', async () => {
    await expect(db.withRole('app_system', system, (tx) => tx.one(sql`SELECT 1 WHERE false`))).rejects.toThrow(NoRowsError);
    await expect(db.withRole('app_system', system, (tx) => tx.one(sql`SELECT * FROM notes`))).rejects.toThrow(TooManyRowsError);
    expect(await db.withRole('app_system', system, (tx) => tx.maybeOne(sql`SELECT 1 WHERE false`))).toBeNull();
    const n = await db.withRole('app_system', system, (tx) => tx.execute(sql`UPDATE notes SET body = body WHERE borrower_id = ${juana}`));
    expect(n).toEqual({ rowCount: 2 });
    const claimed = await db.withRole('app_system', system, async (tx) => {
      await tx.setClaim('access_event_id', '0192f0aa-0000-7000-8000-0000000000cc');
      await expect(tx.setClaim('borrower_id' as 'consent_id', 'x')).rejects.toThrow(/cannot change/);
      return [claimsOf(tx).access_event_id, (await tx.one<{ v: string }>(sql`SELECT current_setting('app.access_event_id', true) AS v`)).v];
    });
    expect(claimed).toEqual(['0192f0aa-0000-7000-8000-0000000000cc', '0192f0aa-0000-7000-8000-0000000000cc']);
    const events: string[] = [];
    await db.withRole('app_system', system, async (tx) => { tx.afterCommit(() => events.push('committed')); events.push('in tx'); });
    await db.withRole('app_system', system, async (tx) => { tx.afterCommit(() => events.push('never')); throw new Error('rollback'); }).catch(() => {});
    expect(events).toEqual(['in tx', 'committed']);
  });

  it('a synchronous throw inside the callback rolls back and leaves no watchdog timer behind', async () => {
    const boom = (): Promise<never> => { throw new Error('sync boom'); };
    await expect(db.withRole('app_system', system, boom)).rejects.toThrow('sync boom');
    expect(clock.pendingTimers()).toBe(0);
  });

  it('only statements built by the sql tag are accepted; a leaked tx cannot be reused', async () => {
    await expect(db.withRole('app_system', system, (tx) => tx.query({ text: 'SELECT 1', values: [] }))).rejects.toThrow(/sql tag/);
    let leaked: Parameters<Parameters<PlatformDb['withRole']>[2]>[0] | undefined;
    await db.withRole('app_system', system, async (tx) => { leaked = tx; });
    await expect(leaked!.query(sql`SELECT 1`)).rejects.toThrow(TransactionClosedError);
  });

  it('Argon2 refuses to run inside a transaction (§5.5)', async () => {
    const pepper = { version: 1, secret: Buffer.alloc(32, 1) };
    await expect(db.withRole('app_system', system, () => hashPin('274915', { borrowerId: juana, pepper, profile: 'test' }))).rejects.toThrow(InsideTransactionError);
  });
});

describe('sql tag (§19.4)', () => {
  it('parameterizes every value and inlines fragments with renumbered parameters', () => {
    const id = "x'; DROP TABLE notes; --";
    const where = sql`borrower_id = ${juana} AND body <> ${id}`;
    const q = sql`SELECT ${1} AS one, * FROM ${sql.ident('notes')} WHERE ${where} AND id IN (${sql.join([sql`${7}`, sql`${8}`])})`;
    expect(q.text).toBe('SELECT $1 AS one, * FROM "notes" WHERE borrower_id = $2 AND body <> $3 AND id IN ($4, $5)');
    expect(q.values).toEqual([1, juana, id, 7, 8]);
    expect(sql`SELECT 1`.values).toEqual([]);
    expect(sql.join([]).text).toBe('');
    expect(sql`a${sql.empty}b`.text).toBe('ab');
    expect(() => sql.ident('notes; DROP')).toThrow();
    expect(() => sql.ident('Notes')).toThrow();
    expect(sql.ident('public.notes').text).toBe('"public"."notes"');
    expect(() => sql`SELECT ${undefined}`).toThrow(/undefined value/);
    expect(JSON.stringify(sql`SELECT ${'secret'}`)).toBe('{"text":"SELECT $1","values":1}');
  });

  it('round-trips bytea, timestamptz, jsonb, arrays and dates through PGlite', async () => {
    const r = await db.withRole('app_system', system, (tx) => tx.one<{ b: Buffer; t: Date; j: unknown; a: string[]; d: string; hit: boolean }>(sql`
      SELECT ${Buffer.from([1, 2, 3])}::bytea AS b, ${new Date('2026-10-12T14:00:00.000Z')}::timestamptz AS t, ${{ x: [1, 'dos'] }}::jsonb AS j,
             ${['a', 'b,c']}::text[] AS a, '2026-10-12'::date AS d, ${'b,c'} = ANY(${['a', 'b,c']}::text[]) AS hit`));
    expect(Buffer.isBuffer(r.b) && r.b.equals(Buffer.from([1, 2, 3]))).toBe(true);
    expect(r.t.toISOString()).toBe('2026-10-12T14:00:00.000Z');
    expect(r.j).toEqual({ x: [1, 'dos'] });
    expect(r.a).toEqual(['a', 'b,c']);
    expect(r.d).toBe('2026-10-12');
    expect(r.hit).toBe(true);
  });
});
