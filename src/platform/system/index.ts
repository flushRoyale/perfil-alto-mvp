// platform.system(label, fn, plane?) (§20.0, §24.2): the ONLY way a module's request handler opens an app_system
// transaction. The module-bound platform accepts only the labels of SYSTEM_TX_ALLOWLIST[<module>]; the label is also
// the `job` claim (so the transaction is attributable in logs and audit). The static check rejects other call sites.
import type { PlaneRegistry, Tx } from '../../contracts/platform.ts';
import type { PlaneId } from '../../contracts/primitives.ts';
import { SYSTEM_TX_ALLOWLIST, type ModuleKey } from '../../contracts/vocab.ts';

export class SystemTxLabelError extends Error {
  constructor(owner: string, label: string) { super(`${owner} may not open app_system as "${label}" (SYSTEM_TX_ALLOWLIST)`); this.name = 'SystemTxLabelError'; }
}

export type SystemTxFn = <T>(label: string, fn: (tx: Tx) => Promise<T>, plane?: PlaneId) => Promise<T>;

/** A system() bound to one module (or to the foundation, which may use any foundation label `foundation.*`). */
export function systemTxFor(owner: ModuleKey | 'foundation', o: { planes: () => PlaneRegistry; requestId: () => string }): SystemTxFn {
  const allowed = owner === 'foundation' ? null : new Set(SYSTEM_TX_ALLOWLIST[owner]);
  return async <T>(label: string, fn: (tx: Tx) => Promise<T>, plane?: PlaneId): Promise<T> => {
    if (allowed ? !allowed.has(label) : !/^foundation\.[a-z_]+$/.test(label)) throw new SystemTxLabelError(owner, label);
    const h = plane ? o.planes().get(plane) : o.planes().webPlane();
    return h.db.withRole('app_system', { request_id: o.requestId(), job: label }, fn);
  };
}
