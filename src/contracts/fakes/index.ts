// src/contracts/fakes/index.ts (§20.10): one in-memory fake per cross-module service, deterministic data derived from
// PERSONAS, ids from a counter-based UUIDv7 on the injected clock, and a role assertion on every method (FakeRoleError).
// Used only by tests: createTestPlatform({ modules, fakes: 'others' }) injects them; the boot refuses fakes outside
// NODE_ENV=test and the static check forbids importing this directory from non-test code.
import type { Clock, DbRole, Tx } from '../platform.ts';
import type { BorrowerPersonaKey } from '../personas.ts';
import type { CertificateId, ConsentId, DocumentId, Uuid } from '../primitives.ts';
import { SERVICE_OWNERS, type Services } from '../services.ts';
import { createCeilingFake } from './ceiling.fake.ts';
import { createCertificatesFake } from './certificates.fake.ts';
import { createComplaintsFake } from './complaints.fake.ts';
import { createConsentFake } from './consent.fake.ts';
import { createDocumentsFake } from './documents.fake.ts';
import { createIdentityFake } from './identity.fake.ts';
import { FAKE_IDS, createKernel, type FakeCall, type FakeKernel } from './kernel.ts';
import { createLenderFake } from './lender.fake.ts';
import { createProfileFake } from './profile.fake.ts';
import { createShareCodesFake } from './shareCodes.fake.ts';
import { createSupportFake } from './support.fake.ts';

export { FakeRoleError, FakeNotFoundError, FAKE_IDS, type FakeCall } from './kernel.ts';

export type FakeServices = Services & { readonly calls: readonly FakeCall[]; reset(): void };

const FACTORIES: { readonly [K in keyof Services]: (k: FakeKernel) => Services[K] } = {
  identity: createIdentityFake, documents: createDocumentsFake, profile: createProfileFake, consent: createConsentFake, shareCodes: createShareCodesFake,
  certificates: createCertificatesFake, ceiling: createCeilingFake, lender: createLenderFake, support: createSupportFake, complaints: createComplaintsFake,
};

const systemClock: Clock = { now: () => new Date(), today: () => new Date(Date.now() - 4 * 3_600_000).toISOString().slice(0, 10) as ReturnType<Clock['today']> };

export function createFakeServices(opts: { seed?: 'personas' | 'empty'; clock?: Clock } = {}): FakeServices {
  const clock = opts.clock ?? systemClock;
  const seed = opts.seed ?? 'personas';
  let kernel = createKernel({ clock, seed });
  let built = new Map<keyof Services, unknown>();
  const get = <K extends keyof Services>(key: K): Services[K] => {
    if (!built.has(key)) built.set(key, FACTORIES[key](kernel));
    return built.get(key) as Services[K];
  };
  const out = {
    get calls(): readonly FakeCall[] { return kernel.calls; },
    reset(): void { kernel = createKernel({ clock, seed }); built = new Map(); },
  } as FakeServices;
  for (const key of Object.keys(SERVICE_OWNERS) as (keyof Services)[]) {
    Object.defineProperty(out, key, { enumerable: true, get: () => get(key) });
  }
  return out;
}

/** A transaction handle for calling fakes directly (no database behind it: every query throws). */
export function fakeTx(role: DbRole, plane: Tx['plane'] = 'BO-B'): Tx {
  const no = (): never => { throw new Error('fakeTx has no database'); };
  return { role, plane, query: no, one: no, maybeOne: no, execute: no, setClaim: async () => {}, afterCommit: (fn) => { fn(); } };
}

/** The fixed ids of the rows the persona seed of the fakes creates (contract suites reach them through `refs`). */
export const FAKE_REFS = {
  certificateId: (p: BorrowerPersonaKey): CertificateId => {
    if (p !== 'juana') throw new Error(`no seeded certificate for ${p}`);
    return FAKE_IDS.certificate.juana as CertificateId;
  },
  consentId: (p: BorrowerPersonaKey): ConsentId => {
    if (p !== 'juana') throw new Error(`no seeded consent for ${p}`);
    return FAKE_IDS.consent.juana as ConsentId;
  },
  referralId: (p: BorrowerPersonaKey): Uuid => {
    if (p !== 'mario') throw new Error(`no seeded referral for ${p}`);
    return FAKE_IDS.referral.mario as Uuid;
  },
  documentIds: (p: BorrowerPersonaKey): readonly DocumentId[] => (p === 'rosa' ? (FAKE_IDS.documents.rosa as readonly string[] as DocumentId[]) : []),
};
