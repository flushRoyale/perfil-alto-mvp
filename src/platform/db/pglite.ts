// PGlite adapter (§3.1, §22.1): the ONLY file allowed to construct PGlite (static check, §2.4).
// One instance per plane; one connection, so transactions serialize.
import { PGlite, type Transaction } from '@electric-sql/pglite';
import type { SqlAdapter, SqlResult, SqlSession } from './adapter.ts';

const OID = { BYTEA: 17, DATE: 1082 } as const;

/** bytea → Buffer (hex output format), date → 'YYYY-MM-DD' string (La Paz calendar dates, never a UTC Date). */
const parsers = {
  [OID.BYTEA]: (x: string): Buffer => Buffer.from(x.startsWith('\\x') ? x.slice(2) : x, 'hex'),
  [OID.DATE]: (x: string): string => x,
};

export interface PgliteOptions {
  /** Directory for on-disk persistence; omit for an in-memory database (tests). */
  dataDir?: string;
  /** Start from a snapshot made by `dump()` (harness, restore tests). */
  loadDataDir?: Blob;
  /** Skip fsync for throwaway databases (tests). */
  relaxedDurability?: boolean;
}

function toResult<R>(r: { rows: unknown[]; affectedRows?: number; rowCount?: number }): SqlResult<R> {
  return { rows: r.rows as R[], rowCount: r.affectedRows ?? r.rowCount ?? r.rows.length };
}

function session(tx: Transaction): SqlSession {
  return {
    async query<R>(text: string, values: readonly unknown[]): Promise<SqlResult<R>> {
      return toResult<R>(await tx.query(text, [...values]));
    },
    async exec(text: string): Promise<void> {
      await tx.exec(text);
    },
  };
}

export class PgliteAdapter implements SqlAdapter {
  readonly kind = 'pglite' as const;
  readonly #db: PGlite;

  private constructor(db: PGlite) { this.#db = db; }

  static async open(o: PgliteOptions = {}): Promise<PgliteAdapter> {
    const db = new PGlite({
      ...(o.dataDir ? { dataDir: o.dataDir } : {}),
      ...(o.loadDataDir ? { loadDataDir: o.loadDataDir } : {}),
      ...(o.relaxedDurability ? { relaxedDurability: true } : {}),
      parsers,
    });
    await db.waitReady;
    // Deterministic session time zone: SQL never depends on the host's TZ (La Paz dates use AT TIME ZONE explicitly).
    await db.exec("SET TimeZone TO 'UTC'");
    return new PgliteAdapter(db);
  }

  transaction<T>(fn: (s: SqlSession) => Promise<T>): Promise<T> {
    return this.#db.transaction((tx) => fn(session(tx)));
  }

  async query<R>(text: string, values: readonly unknown[]): Promise<SqlResult<R>> {
    return toResult<R>(await this.#db.query(text, [...values]));
  }

  async exec(text: string): Promise<void> {
    await this.#db.exec(text);
  }

  async dump(): Promise<Blob> {
    return this.#db.dumpDataDir('gzip');
  }

  async close(): Promise<void> {
    if (!this.#db.closed) await this.#db.close();
  }
}

/** Opens a plane database (in memory when `dataDir` is omitted). */
export function openPglite(o: PgliteOptions = {}): Promise<PgliteAdapter> {
  return PgliteAdapter.open(o);
}
