// Transaction context (§2.4): an AsyncLocalStorage that knows which plane transactions are open in the
// current async call chain. withRole uses it to refuse nesting (PGlite would deadlock); crypto work that must
// run outside transactions (Argon2, KMS) uses it to refuse running inside one.
import { AsyncLocalStorage } from 'node:async_hooks';

export interface OpenTx { readonly plane: string; readonly role: string; readonly site: string }

const storage = new AsyncLocalStorage<readonly OpenTx[]>();

/** Transactions open in the current async context (outermost first). */
export function openTransactions(): readonly OpenTx[] {
  return storage.getStore() ?? [];
}

export function isInTransaction(plane?: string): boolean {
  const open = openTransactions();
  return plane === undefined ? open.length > 0 : open.some((t) => t.plane === plane);
}

/** Runs `fn` with `tx` recorded as open (used only by the db layer). */
export function runInTransaction<T>(tx: OpenTx, fn: () => Promise<T>): Promise<T> {
  return storage.run([...openTransactions(), tx], fn);
}

/** Runs `fn` as if no transaction were open (detached work such as AuditService.appendDetached). */
export function runDetached<T>(fn: () => Promise<T>): Promise<T> {
  return storage.run([], fn);
}

export class InsideTransactionError extends Error {
  constructor(what: string, open: readonly OpenTx[]) {
    super(`${what} must run outside transactions (open: ${open.map((t) => `${t.plane}/${t.role} at ${t.site}`).join(', ')})`);
    this.name = 'InsideTransactionError';
  }
}

/** Throws when called inside any withRole callback (Argon2 and KMS calls, §5.5). */
export function assertOutsideTransaction(what: string): void {
  const open = openTransactions();
  if (open.length > 0) throw new InsideTransactionError(what, open);
}
