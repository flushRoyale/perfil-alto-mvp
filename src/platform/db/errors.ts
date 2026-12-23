// Database-layer errors. NestedTransactionError is a contract error (src/contracts/errors.ts).
import { AppError } from '../../contracts/errors.ts';

/** Tx.one() found no row. RLS hides rows, so "not visible" and "missing" both read as 404. */
export class NoRowsError extends AppError {
  constructor() { super('not_found', 404, 'err.not_found'); this.name = 'NoRowsError'; }
}

/** Tx.one()/maybeOne() found more than one row: a query bug. */
export class TooManyRowsError extends AppError {
  constructor(count: number) { super('internal', 500, 'err.internal', { count }); this.name = 'TooManyRowsError'; }
}

/** The transaction watchdog (§2.4) aborted a transaction open longer than the limit (dev/test). */
export class TransactionTimeoutError extends AppError {
  constructor(readonly plane: string, readonly role: string, readonly site: string, readonly limitMs: number) {
    super('internal', 500, 'err.internal', { plane, role, limitMs });
    this.name = 'TransactionTimeoutError';
    this.message = `transaction on ${plane} as ${role} open longer than ${limitMs} ms (opened at ${site})`;
  }
}

/** A Tx handle was used after its transaction ended (commit, rollback or watchdog). */
export class TransactionClosedError extends AppError {
  constructor(readonly site: string) {
    super('internal', 500, 'err.internal');
    this.name = 'TransactionClosedError';
    this.message = `transaction already finished (opened at ${site})`;
  }
}

/** Bad role for the plane, or a missing / forbidden / malformed claim. */
export class DbUsageError extends AppError {
  constructor(message: string) {
    super('internal', 500, 'err.internal');
    this.name = 'DbUsageError';
    this.message = message;
  }
}

/** A PostgreSQL error as thrown by the driver (SQLSTATE in `code`). */
export interface PgError { code: string; message: string; detail?: string; constraint?: string; table?: string; column?: string }

export function isPgError(e: unknown): e is PgError {
  return typeof e === 'object' && e !== null && typeof (e as { code?: unknown }).code === 'string'
    && /^[0-9A-Z]{5}$/.test((e as { code: string }).code) && !(e instanceof AppError);
}

/** SQLSTATE codes the platform reacts to. */
export const PG = {
  uniqueViolation: '23505',
  checkViolation: '23514',
  foreignKeyViolation: '23503',
  notNullViolation: '23502',
  insufficientPrivilege: '42501',
  raiseException: 'P0001',
  undefinedTable: '42P01',
  undefinedFunction: '42883',
} as const;
