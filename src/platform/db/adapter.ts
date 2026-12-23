// The SQL adapter seam (§24.1 item 4, AS2): PGlite in the MVP, node-postgres later, same interface.
// Only the db layer talks to an adapter; everything else goes through Db.withRole / unsafeAdmin.

export interface SqlResult<R = Record<string, unknown>> {
  rows: R[];
  /** Rows affected (INSERT/UPDATE/DELETE) or returned (SELECT). */
  rowCount: number;
}

/** One connection inside an open transaction. */
export interface SqlSession {
  query<R = Record<string, unknown>>(text: string, values: readonly unknown[]): Promise<SqlResult<R>>;
  /** Multi-statement script without parameters (migrations, SET LOCAL). */
  exec(text: string): Promise<void>;
}

export interface SqlAdapter {
  readonly kind: 'pglite' | 'pg';
  /** BEGIN … COMMIT, or ROLLBACK when `fn` throws. Transactions are serialized by the adapter. */
  transaction<T>(fn: (s: SqlSession) => Promise<T>): Promise<T>;
  /** Autocommit query (superuser; unsafeAdmin only). */
  query<R = Record<string, unknown>>(text: string, values: readonly unknown[]): Promise<SqlResult<R>>;
  /** Autocommit multi-statement script (superuser; unsafeAdmin only). */
  exec(text: string): Promise<void>;
  /** Tarball of the data directory (test snapshots, backups). */
  dump(): Promise<Blob>;
  close(): Promise<void>;
}
