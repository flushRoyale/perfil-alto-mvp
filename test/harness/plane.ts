// A migrated test plane (§21.1): migrated in-memory DB + deterministic LocalKms (fromSeed) + FieldCrypto with the
// system DEKs created + IdService, all on one FakeClock. Plus claim builders for withRole in tests.
import type { Claims } from '../../src/contracts/platform.ts';
import { createFieldCrypto, type PlatformFieldCrypto } from '../../src/platform/crypto/field.ts';
import type { PlaneName, PlatformDb, WatchdogOptions } from '../../src/platform/db/index.ts';
import { createIdService, type PlatformIdService } from '../../src/platform/ids/index.ts';
import { LocalKms } from '../../src/platform/kms/index.ts';
import { FakeClock } from './clock.ts';
import { openMigratedDb } from './db.ts';

export interface TestPlane {
  plane: PlaneName;
  db: PlatformDb;
  kms: LocalKms;
  crypto: PlatformFieldCrypto;
  clock: FakeClock;
  ids: PlatformIdService;
  close(): Promise<void>;
}

/** Opens a migrated plane with keys. Same `seed` ⇒ same keys in every process; planes always differ. */
export async function openTestPlane(o: { plane?: PlaneName; clock?: FakeClock; seed?: string; watchdog?: WatchdogOptions } = {}): Promise<TestPlane> {
  const plane = o.plane ?? 'BO-B';
  const clock = o.clock ?? new FakeClock();
  const db = await openMigratedDb({ plane, clock, ...(o.watchdog ? { watchdog: o.watchdog } : {}) });
  const kms = LocalKms.fromSeed({ plane, seed: o.seed ?? `test-${plane}` });
  const crypto = createFieldCrypto({ kms: () => kms, defaultPlane: plane, clock });
  await db.withRole(plane === 'control' ? 'ctl_system' : 'app_system', claims.system('test.system_keys'), (tx) => crypto.ensureSystemKeys(tx));
  const ids = createIdService({ clock, kms });
  return { plane, db, kms, crypto, clock, ids, close: async () => { await db.close(); kms.destroy(); } };
}

let reqCounter = 0;
const req = (): string => `req_test_${++reqCounter}`;

/** Claim sets for withRole in tests (§4.2 required claims). */
export const claims = {
  system: (job = 'test'): Claims => ({ request_id: req(), job }),
  auth: (extra: Partial<Claims> = {}): Claims => ({ request_id: req(), ...extra }),
  public: (extra: Partial<Claims> = {}): Claims => ({ request_id: req(), ...extra }),
  borrower: (borrowerId: string, o: { sessionId?: string; deviceId?: string } & Partial<Claims> = {}): Claims => {
    const { sessionId, deviceId, ...extra } = o;
    return { request_id: req(), borrower_id: borrowerId, session_id: sessionId ?? borrowerId, device_id: deviceId ?? borrowerId, actor_type: 'borrower', ...extra };
  },
  lender: (lenderId: string, actorId: string, o: { actorType?: 'lender_user' | 'api_client' } & Partial<Claims> = {}): Claims => {
    const { actorType, ...extra } = o;
    return { request_id: req(), lender_id: lenderId, actor_type: actorType ?? 'lender_user', actor_id: actorId, ...extra };
  },
  staff: (staffId: string, roles: string, extra: Partial<Claims> = {}): Claims => ({ request_id: req(), staff_id: staffId, staff_roles: roles, ...extra }),
  org: (orgUserId: string, orgId: string, orgKind: string, roles: string, extra: Partial<Claims> = {}): Claims =>
    ({ request_id: req(), org_user_id: orgUserId, org_id: orgId, org_kind: orgKind, roles, ...extra }),
  gateway: (extra: Partial<Claims> = {}): Claims => ({ request_id: req(), ...extra }),
};

/** One FieldCrypto routed by plane over several test planes (as main.ts builds it: each plane's own KMS). */
export function planeCrypto(planes: readonly TestPlane[], defaultPlane?: PlaneName): PlatformFieldCrypto {
  const first = planes[0];
  if (!first) throw new Error('planeCrypto needs at least one plane');
  return createFieldCrypto({
    kms: (p) => {
      const t = planes.find((x) => x.plane === p);
      if (!t) throw new Error(`no test plane ${p}`);
      return t.kms;
    },
    defaultPlane: defaultPlane ?? first.plane,
    clock: first.clock,
  });
}
