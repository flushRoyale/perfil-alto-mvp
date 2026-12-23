// node-postgres adapter stub (§24.1 item 4, AS2): production swaps PGlite for managed PostgreSQL behind the same
// SqlAdapter interface. `pg` is not an MVP dependency (§22.1), so this stub only fixes the shape.
import type { SqlAdapter, SqlResult, SqlSession } from './adapter.ts';

export interface PgAdapterOptions { connectionString: string; loginRole: 'app_login'; maxConnections?: number }

export class PgAdapterNotAvailableError extends Error {
  constructor() {
    super('node-postgres adapter is not part of the MVP: add `pg` (orchestrator decision) and implement src/platform/db/pg.ts');
    this.name = 'PgAdapterNotAvailableError';
  }
}

export class PgAdapter implements SqlAdapter {
  readonly kind = 'pg' as const;
  constructor(readonly options: PgAdapterOptions) {}
  transaction<T>(_fn: (s: SqlSession) => Promise<T>): Promise<T> { return Promise.reject(new PgAdapterNotAvailableError()); }
  query<R>(_text: string, _values: readonly unknown[]): Promise<SqlResult<R>> { return Promise.reject(new PgAdapterNotAvailableError()); }
  exec(_text: string): Promise<void> { return Promise.reject(new PgAdapterNotAvailableError()); }
  dump(): Promise<Blob> { return Promise.reject(new PgAdapterNotAvailableError()); }
  close(): Promise<void> { return Promise.resolve(); }
}
