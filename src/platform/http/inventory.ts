// Route inventory (§2.3 item 3, §18.7, §19.12 API9): every route any listener serves, with its owner, guard,
// permission and audit flag. Boot warns about ROUTES constants nobody serves (Phase C turns it into a failure);
// duplicate method + path registrations are boot errors.
import type { AppKind, PageRouteMeta, ApiRouteDef } from '../../contracts/http.ts';
import { ROUTES, type RouteDef, type RouteOwner } from '../../contracts/routes.ts';
import type { Permission } from '../../contracts/vocab.ts';

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'HEAD' | 'PUT' | 'DELETE';

export interface RouteInventoryEntry {
  app: AppKind;
  method: HttpMethod;
  path: string;
  owner: RouteOwner;
  guard: PageRouteMeta['guard'] | 'api' | 'hook' | 'static' | 'devtools';
  permission?: Permission;
  audit?: 'data_access' | 'none';
  bodyLimitBytes?: number;
  api?: Pick<ApiRouteDef, 'auth' | 'purpose' | 'scopes' | 'dataAccess' | 'idempotent'>;
}

export class RouteRegistrationError extends Error {
  constructor(message: string) { super(message); this.name = 'RouteRegistrationError'; }
}

export class RouteInventory {
  readonly #entries: RouteInventoryEntry[] = [];
  readonly #keys = new Set<string>();

  add(e: RouteInventoryEntry): void {
    const key = `${e.app} ${e.method} ${e.path}`;
    if (this.#keys.has(key)) throw new RouteRegistrationError(`duplicate route ${key}`);
    this.#keys.add(key);
    this.#entries.push(e);
  }

  has(app: AppKind, method: HttpMethod, path: string): boolean { return this.#keys.has(`${app} ${method} ${path}`); }

  entries(app?: AppKind): readonly RouteInventoryEntry[] {
    return app ? this.#entries.filter((e) => e.app === app) : [...this.#entries];
  }

  /** Route constants that no registered route serves (any method), for the boot warning. */
  unserved(routes: readonly RouteDef[] = allRouteDefs()): RouteDef[] {
    const served = new Set(this.#entries.map((e) => `${e.app} ${e.path}`));
    return routes.filter((r) => !served.has(`${r.app} ${r.path}`));
  }
}

/** Every route constant of ROUTES. */
export function allRouteDefs(): RouteDef[] {
  const out: RouteDef[] = [];
  for (const group of Object.values(ROUTES)) for (const r of Object.values(group)) out.push(r as RouteDef);
  return out;
}

/** True when `path` is one of the ROUTES constants of `app`. */
export function isRouteConstant(app: AppKind, path: string): boolean {
  return allRouteDefs().some((r) => r.app === app && r.path === path);
}
