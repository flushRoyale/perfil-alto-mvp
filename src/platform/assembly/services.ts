// The cross-module service registry (§2.3 item 8, §20.4, §20.10): each service is built lazily, once, by its owner's
// factory (`manifest.services[k](ownerCtx)`). In tests, `overrides` (the fakes) replace the services of modules that
// are not under test; boot refuses overrides outside NODE_ENV=test. A service nobody implements yet answers every
// call with ServiceUnavailableError (Phase A stubs), so the platform still boots and lists what is missing.
import type { ModuleContext, ModuleManifest } from '../../contracts/module.ts';
import { SERVICE_OWNERS, type Services } from '../../contracts/services.ts';
import type { ModuleKey } from '../../contracts/vocab.ts';

export class ServiceUnavailableError extends Error {
  constructor(readonly service: string, readonly method: string) {
    super(`service ${service} has no implementation yet (owner ${SERVICE_OWNERS[service as keyof Services] ?? '?'}); called ${method}`);
    this.name = 'ServiceUnavailableError';
  }
}

export const SERVICE_KEYS = Object.keys(SERVICE_OWNERS) as (keyof Services)[];

function unavailable<K extends keyof Services>(k: K): Services[K] {
  return new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then' || typeof prop === 'symbol') return undefined;          // not a thenable
      return () => Promise.reject(new ServiceUnavailableError(k, String(prop)));
    },
  }) as Services[K];
}

export interface ServiceRegistry {
  services: Services;
  /** Which services are real, overridden (fake) or missing. */
  status(): Readonly<Record<keyof Services, 'real' | 'override' | 'missing'>>;
}

export function createServiceRegistry(o: {
  manifests: readonly ModuleManifest[];
  contextFor: (key: ModuleKey) => ModuleContext;
  overrides?: Partial<Services>;
}): ServiceRegistry {
  const cache = new Map<keyof Services, unknown>();
  const kind = new Map<keyof Services, 'real' | 'override' | 'missing'>();
  const resolve = <K extends keyof Services>(k: K): Services[K] => {
    if (cache.has(k)) return cache.get(k) as Services[K];
    let svc: Services[K];
    const override = o.overrides?.[k];
    const owner = o.manifests.find((m) => m.key === SERVICE_OWNERS[k]);
    const factory = owner?.services?.[k];
    if (override) { svc = override as Services[K]; kind.set(k, 'override'); }
    else if (factory && owner) { svc = factory(o.contextFor(owner.key)) as Services[K]; kind.set(k, 'real'); }
    else { svc = unavailable(k); kind.set(k, 'missing'); }
    cache.set(k, svc);
    return svc;
  };
  const services = {} as Services;
  for (const k of SERVICE_KEYS) Object.defineProperty(services, k, { enumerable: true, get: () => resolve(k) });
  return {
    services,
    status: () => Object.fromEntries(SERVICE_KEYS.map((k) => {
      if (!kind.has(k)) resolve(k);
      return [k, kind.get(k) as 'real' | 'override' | 'missing'];
    })) as Record<keyof Services, 'real' | 'override' | 'missing'>,
  };
}
