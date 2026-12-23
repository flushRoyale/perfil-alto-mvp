// Shared pieces of the fakes (§20.10): role assertions, counter-based UUIDv7 on the injected clock, call recording
// and the fixed ids of the persona-derived rows. In-memory only: no DB, no network, no file system. Tests only (the
// static check forbids importing src/contracts/fakes/ from non-test code; the boot refuses fakes outside NODE_ENV=test).
import { createHash } from 'node:crypto';
import type { Clock, DbRole, Tx } from '../platform.ts';
import type { Uuid } from '../primitives.ts';
import type { Services } from '../services.ts';
import type { BorrowerPersonaKey } from '../personas.ts';

/** A fake called with a transaction of the wrong role (the role documented in §20.4). */
export class FakeRoleError extends Error {
  constructor(readonly service: string, readonly method: string, readonly got: string, readonly allowed: readonly string[]) {
    super(`${service}.${method} needs tx.role ∈ {${allowed.join(', ')}}, got ${got}`);
    this.name = 'FakeRoleError';
  }
}

/** A fake row that does not exist (what a real implementation answers with 404). */
export class FakeNotFoundError extends Error {
  readonly status = 404;
  constructor(what: string) { super(`${what} not found`); this.name = 'FakeNotFoundError'; }
}

export interface FakeCall { service: keyof Services; method: string; args: readonly unknown[] }

export interface FakeKernel {
  clock: Clock;
  seed: 'personas' | 'empty';
  uuid(): Uuid;
  /** Records a call and checks the transaction role (when `tx` is given). */
  enter(service: keyof Services, method: string, args: readonly unknown[], tx?: Tx, roles?: readonly DbRole[]): void;
  readonly calls: FakeCall[];
}

/** Counter-based UUIDv7: 48-bit ms timestamp of the clock + version 7 + a 74-bit counter (deterministic). */
export function counterUuidV7(clock: Clock): () => Uuid {
  let counter = 0n;
  return () => {
    counter += 1n;
    const ms = BigInt(clock.now().getTime()) & 0xffff_ffff_ffffn;
    const hex = ms.toString(16).padStart(12, '0');
    const c = counter.toString(16).padStart(19, '0').slice(-19);   // 76 bits; 3 + 16 hex digits used below
    const variant = (8 + (Number.parseInt(c.slice(3, 4), 16) & 3)).toString(16);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${c.slice(0, 3)}-${variant}${c.slice(4, 7)}-${c.slice(7, 19)}` as Uuid;
  };
}

export function createKernel(o: { clock: Clock; seed: 'personas' | 'empty' }): FakeKernel {
  const calls: FakeCall[] = [];
  const uuid = counterUuidV7(o.clock);
  return {
    clock: o.clock, seed: o.seed, uuid, calls,
    enter(service, method, args, tx, roles) {
      calls.push({ service, method, args });
      if (tx && roles && !roles.includes(tx.role)) throw new FakeRoleError(String(service), method, tx.role, roles);
    },
  };
}

export const sha256Hex = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');

/** 'A1B2 C3D4 E5F6 0718' - the first 16 hex characters in groups of 4 (§11.10, §13.2). */
export const integrityCode = (hex: string): string => (hex.slice(0, 16).toUpperCase().match(/.{4}/g) ?? []).join(' ');

/** Fixed ids of the rows the persona seed creates (the contract suites reach them through `refs`). */
export const FAKE_IDS = {
  certificate: { juana: '0192f1c0-0000-7000-8000-000000000001' },
  consent: { juana: '0192f1c5-0000-7000-8000-000000000001', juanaRepayment: '0192f1c5-0000-7000-8000-000000000002' },
  application: { juana: '0192f1a0-0000-7000-8000-000000000001', mario: '0192f1a0-0000-7000-8000-000000000002' },
  referral: { mario: '0192f1f0-0000-7000-8000-000000000001' },
  documents: { rosa: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `0192f1d0-0000-7000-8000-${String(n).padStart(12, '0')}`) },
} as const;

/** Persona keys by borrower id. */
export type PersonaOf = (borrowerId: string) => BorrowerPersonaKey | null;

/** La Paz calendar date (UTC-4, no DST) of an instant. */
export const laPazDateOf = (d: Date): string => new Date(d.getTime() - 4 * 3_600_000).toISOString().slice(0, 10);

/** Floor to a multiple (integer centavos). */
export const floorTo = (n: number, step: number): number => n - (((n % step) + step) % step);
