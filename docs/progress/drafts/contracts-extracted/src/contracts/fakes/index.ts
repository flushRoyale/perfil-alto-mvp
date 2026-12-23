// src/contracts/fakes/index.ts (signatures; the fakes are implemented in Phase A)
import type { Services } from '../services.ts';
import type { Clock } from '../platform.ts';
export interface FakeCall { service: keyof Services; method: string; args: readonly unknown[] }
export type FakeServices = Services & { readonly calls: readonly FakeCall[]; reset(): void };
export declare function createFakeServices(opts?: { seed?: 'personas' | 'empty'; clock?: Clock }): FakeServices;
export class FakeRoleError extends Error {}           // a fake called with the wrong tx.role (see below)
