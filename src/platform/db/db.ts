// Db (§2.4, §4.2, §20.2): withRole is the only API for running queries. Each transaction runs
// `SET LOCAL ROLE <role>` and ONE `SELECT set_config('app.<claim>', $n, true), …`. Nesting on the same plane throws
// NestedTransactionError (PGlite would deadlock); a watchdog aborts transactions open longer than 2 s in dev/test
// (logs them in staging/pilot). unsafeAdmin() is the superuser escape hatch for migrations, tools and the harness.
import { NestedTransactionError } from '../../contracts/errors.ts';
import type { Claims, Db, DbRole, SqlStatement, Tx } from '../../contracts/platform.ts';
import type { PlaneId } from '../../contracts/primitives.ts';
import type { Logger } from '../../contracts/platform.ts';
import type { Clock } from '../../contracts/platform.ts';
import type { TimerSource } from '../clock/index.ts';
import { systemClock } from '../clock/index.ts';
import type { SqlAdapter, SqlResult, SqlSession } from './adapter.ts';
import { DbUsageError, NoRowsError, TooManyRowsError, TransactionClosedError, TransactionTimeoutError } from './errors.ts';
import { isSqlStatement, sql } from './sql.ts';
import { isInTransaction, runInTransaction } from './txContext.ts';

export type PlaneName = PlaneId | 'control';

const DATA_ROLES: readonly DbRole[] = ['app_auth', 'app_borrower', 'app_lender', 'app_staff', 'app_public', 'app_system'];
const CONTROL_ROLES: readonly DbRole[] = ['ctl_public', 'ctl_org', 'ctl_gateway', 'ctl_system'];

/** Every claim name of the Claims contract (set_config('app.<name>')). */
export const CLAIM_NAMES: readonly (keyof Claims)[] = [
  'request_id', 'now', 'flow_id', 'borrower_id', 'session_id', 'device_id', 'step_up_id', 'pin_proof_id', 'actor_type', 'actor_id',
  'lender_id', 'consent_id', 'access_event_id', 'staff_id', 'staff_roles', 'review_item_id', 'support_case_id', 'emergency_grant_id',
  'promoter_user_id', 'job', 'org_user_id', 'org_id', 'org_kind', 'roles', 'api_client_id',
];

/** Claims each role must carry (§4.2 table; optional ones omitted). */
export const REQUIRED_CLAIMS: { readonly [R in DbRole]: readonly (keyof Claims)[] } = {
  app_auth: ['request_id'],
  app_borrower: ['request_id', 'borrower_id', 'session_id', 'device_id', 'actor_type'],
  app_lender: ['request_id', 'lender_id', 'actor_type', 'actor_id'],
  app_staff: ['request_id', 'staff_id', 'staff_roles'],
  app_public: ['request_id'],
  app_system: ['request_id', 'job'],
  ctl_public: ['request_id'],
  ctl_org: ['request_id', 'org_user_id', 'org_id', 'org_kind', 'roles'],
  ctl_gateway: ['request_id'],
  ctl_system: ['request_id', 'job'],
};

const MID_TX_CLAIMS = ['access_event_id', 'consent_id', 'review_item_id'] as const;

export interface WatchdogOptions {
  /** Default 2 000 ms (§2.4). */
  ms?: number;
  /** 'abort' in dev and tests, 'log' in staging and pilot. */
  mode: 'abort' | 'log';
  /** Timer source (default: real timers). Tests pass a FakeClock to fire it deterministically. */
  timers?: TimerSource;
}

export interface DbOptions {
  plane: PlaneName;
  launchMode: 'dev' | 'staging' | 'pilot';
  /** Source of the `now` claim (outside pilot), so SQL app_now() follows the fake clock in tests. */
  clock?: Clock;
  log?: Logger;
  watchdog?: WatchdogOptions;
}

/** Platform-internal transaction handle: the contract Tx plus read-only claims. */
export interface PlatformTx extends Tx {
  readonly claims: Readonly<Claims>;
}

export interface AdminDb {
  /** Superuser autocommit query (text + values, or a statement built by the sql tag). */
  query<R = Record<string, unknown>>(q: SqlStatement | string, values?: readonly unknown[]): Promise<readonly R[]>;
  /** Superuser multi-statement script (DDL, fixtures). */
  exec(script: string): Promise<void>;
  /** Superuser transaction. */
  transaction<T>(fn: (s: SqlSession) => Promise<T>): Promise<T>;
}

export interface PlatformDb extends Db {
  readonly plane: PlaneName;
  /** Superuser access (bypasses RLS). Static check: only src/platform/db/**, tools/**, test/harness/** (§4.2). */
  unsafeAdmin(): AdminDb;
  /** Snapshot of the data directory (harness, backups). */
  dump(): Promise<Blob>;
  close(): Promise<void>;
}

function callSite(): string {
  const lines = (new Error().stack ?? '').split('\n').slice(1);
  const frame = lines.find((l) => !l.includes('/src/platform/db/') && !l.includes('node:internal') && !l.includes('node_modules'));
  return (frame ?? lines[0] ?? 'unknown').trim().replace(/^at\s+/, '');
}

function validateClaims(role: DbRole, claims: Claims, launchMode: DbOptions['launchMode'], clock: Clock): [string, string][] {
  const entries: [string, string][] = [];
  for (const [k, val] of Object.entries(claims) as [keyof Claims, unknown][]) {
    if (val === undefined) continue;
    if (!CLAIM_NAMES.includes(k)) throw new DbUsageError(`unknown claim ${String(k)}`);
    if (typeof val !== 'string' || val.length > 1024 || val.includes('\u0000')) throw new DbUsageError(`claim ${k} must be a string`);
    entries.push([k, val]);
  }
  const has = (k: string): boolean => entries.some(([n, val]) => n === k && val !== '');
  if (launchMode === 'pilot') {
    if (has('now')) throw new DbUsageError('the now claim is forbidden in pilot (§4.2)');
  } else if (!has('now')) {
    entries.push(['now', clock.now().toISOString()]);
  }
  const missing = REQUIRED_CLAIMS[role].filter((k) => !has(k));
  if (missing.length) throw new DbUsageError(`withRole(${role}) is missing claims: ${missing.join(', ')}`);
  return entries;
}

class TxHandle implements PlatformTx {
  readonly role: DbRole;
  readonly plane: PlaneName;
  #s: SqlSession;
  #claims: Claims;
  #site: string;
  #closed = false;
  readonly hooks: (() => void)[] = [];

  constructor(s: SqlSession, role: DbRole, plane: PlaneName, claims: Claims, site: string) {
    this.#s = s; this.role = role; this.plane = plane; this.#claims = { ...claims }; this.#site = site;
  }

  get claims(): Readonly<Claims> { return this.#claims; }
  close(): void { this.#closed = true; }

  #check(q: SqlStatement): void {
    if (this.#closed) throw new TransactionClosedError(this.#site);
    if (!isSqlStatement(q)) throw new DbUsageError('Tx queries must be built with the sql tag (src/platform/db/sql.ts)');
  }

  async #run<R>(q: SqlStatement): Promise<SqlResult<R>> {
    this.#check(q);
    return this.#s.query<R>(q.text, q.values);
  }

  async query<R = Record<string, unknown>>(q: SqlStatement): Promise<readonly R[]> {
    return (await this.#run<R>(q)).rows;
  }

  async one<R = Record<string, unknown>>(q: SqlStatement): Promise<R> {
    const rows = (await this.#run<R>(q)).rows;
    if (rows.length === 0) throw new NoRowsError();
    if (rows.length > 1) throw new TooManyRowsError(rows.length);
    return rows[0] as R;
  }

  async maybeOne<R = Record<string, unknown>>(q: SqlStatement): Promise<R | null> {
    const rows = (await this.#run<R>(q)).rows;
    if (rows.length > 1) throw new TooManyRowsError(rows.length);
    return rows[0] ?? null;
  }

  async execute(q: SqlStatement): Promise<{ rowCount: number }> {
    return { rowCount: (await this.#run(q)).rowCount };
  }

  async setClaim(name: 'access_event_id' | 'consent_id' | 'review_item_id', value: string): Promise<void> {
    if (this.#closed) throw new TransactionClosedError(this.#site);
    if (!(MID_TX_CLAIMS as readonly string[]).includes(name)) throw new DbUsageError(`claim ${String(name)} cannot change mid-transaction`);
    if (typeof value !== 'string' || value.length > 1024) throw new DbUsageError(`claim ${name} must be a string`);
    await this.#s.query('SELECT set_config($1, $2, true)', [`app.${name}`, value]);
    this.#claims = { ...this.#claims, [name]: value };
  }

  afterCommit(fn: () => void): void {
    if (this.#closed) throw new TransactionClosedError(this.#site);
    this.hooks.push(fn);
  }
}

class PlaneDb implements PlatformDb {
  readonly plane: PlaneName;
  readonly #adapter: SqlAdapter;
  readonly #o: DbOptions;
  readonly #clock: Clock;
  #closed = false;

  constructor(adapter: SqlAdapter, o: DbOptions) {
    this.#adapter = adapter;
    this.#o = o;
    this.plane = o.plane;
    this.#clock = o.clock ?? systemClock;
  }

  async withRole<T>(role: DbRole, claims: Claims, fn: (tx: Tx) => Promise<T>): Promise<T> {
    if (this.#closed) throw new DbUsageError(`database ${this.plane} is closed`);
    const allowed = this.plane === 'control' ? CONTROL_ROLES : DATA_ROLES;
    if (!allowed.includes(role)) throw new DbUsageError(`role ${role} does not exist on plane ${this.plane}`);
    if (isInTransaction(this.plane)) throw new NestedTransactionError(this.plane);
    const entries = validateClaims(role, claims, this.#o.launchMode, this.#clock);
    const site = callSite();
    const wd = this.#o.watchdog ?? { mode: this.#o.launchMode === 'dev' ? 'abort' : 'log' };
    const limit = wd.ms ?? 2000;
    const timers = wd.timers ?? systemClock;
    let handle: TxHandle | undefined;
    const result = await runInTransaction({ plane: this.plane, role, site }, () => this.#adapter.transaction(async (s) => {
      await s.exec(sql`SET LOCAL ROLE ${sql.ident(role)}`.text);             // role is from the closed allowlist above
      const set = sql`SELECT ${sql.join(entries.map(([k, val]) => sql`set_config(${`app.${k}`}, ${val}, true)`))}`;
      await s.query(set.text, set.values);
      const tx = new TxHandle(s, role, this.plane, Object.fromEntries(entries) as unknown as Claims, site);
      handle = tx;
      let rejectWatchdog: ((e: Error) => void) | undefined;
      const watchdog = new Promise<never>((_, reject) => { rejectWatchdog = reject; });
      const timer = timers.setTimer(() => {
        if (wd.mode === 'abort') {
          tx.close();
          rejectWatchdog?.(new TransactionTimeoutError(this.plane, role, site, limit));
        }
        this.#o.log?.warn('db.tx_watchdog', { plane: this.plane, role, limit_ms: limit, site, aborted: wd.mode === 'abort' });
      }, limit);
      const work = (async () => fn(tx))();                                   // a synchronous throw becomes a rejection
      work.catch(() => { /* a late rejection after a watchdog abort is reported through the abort itself */ });
      try {
        return await Promise.race([work, watchdog]);
      } finally {
        timer.cancel();
        tx.close();
      }
    }));
    for (const h of handle?.hooks ?? []) {
      try { h(); } catch (e) { this.#o.log?.error('db.after_commit_failed', { plane: this.plane }, e); }
    }
    return result;
  }

  unsafeAdmin(): AdminDb {
    const guard = (): void => {
      if (this.#closed) throw new DbUsageError(`database ${this.plane} is closed`);
      if (isInTransaction(this.plane)) throw new NestedTransactionError(this.plane);
    };
    const adapter = this.#adapter;
    const plane = this.plane;
    return {
      async query<R>(q: SqlStatement | string, values: readonly unknown[] = []): Promise<readonly R[]> {
        guard();
        const text = typeof q === 'string' ? q : q.text;
        const vals = typeof q === 'string' ? values : q.values;
        return (await adapter.query<R>(text, vals)).rows;
      },
      async exec(script: string): Promise<void> {
        guard();
        await adapter.exec(script);
      },
      transaction<T>(fn: (s: SqlSession) => Promise<T>): Promise<T> {
        guard();
        return runInTransaction({ plane, role: 'superuser', site: callSite() }, () => adapter.transaction(fn));
      },
    };
  }

  dump(): Promise<Blob> { return this.#adapter.dump(); }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#adapter.close();
  }
}

/** True when a table/view exists (boot steps that depend on a later migration). Superuser read, db layer only. */
export async function relationExists(db: PlatformDb, relation: string): Promise<boolean> {
  const rows = await db.unsafeAdmin().query<{ t: string | null }>(sql`SELECT to_regclass(${relation})::text AS t`);
  return Boolean(rows[0]?.t);
}

/** Claims of a transaction opened by withRole (platform code; modules never need them). */
export function claimsOf(tx: Tx): Readonly<Claims> {
  if (!(tx instanceof TxHandle)) throw new DbUsageError('not a withRole transaction');
  return tx.claims;
}

/** Wraps an adapter as the plane's Db. */
export function createDb(adapter: SqlAdapter, o: DbOptions): PlatformDb {
  return new PlaneDb(adapter, o);
}
