// The 10 fakes vs their contract suites (§20.10, §24.1 item 15), plus what only the fakes promise: role assertions
// (FakeRoleError), recorded calls, reset(), determinism (counter UUIDv7 on the injected clock) and no I/O imports.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FakeRoleError, createFakeServices, fakeTx } from '../../src/contracts/fakes/index.ts';
import { PERSONAS } from '../../src/contracts/personas.ts';
import type { BorrowerId } from '../../src/contracts/primitives.ts';
import { SERVICE_OWNERS, type Services } from '../../src/contracts/services.ts';
import { CONTRACTS, fakeContractEnv } from '../harness/contracts/index.ts';
import { FakeClock, REPO_ROOT } from '../harness/index.ts';

for (const key of Object.keys(SERVICE_OWNERS) as (keyof Services)[]) {
  describe(`fake ${key} (owner ${SERVICE_OWNERS[key]})`, () => {
    (CONTRACTS[key] as (make: () => Promise<unknown>) => void)(async () => fakeContractEnv(key));
  });
}

describe('fakes: behavior shared by all', () => {
  const J = PERSONAS.borrowers.juana.id as BorrowerId;

  it('every service has a fake file and a contract suite', () => {
    for (const key of Object.keys(SERVICE_OWNERS)) {
      expect(fs.existsSync(path.join(REPO_ROOT, 'src/contracts/fakes', `${key}.fake.ts`))).toBe(true);
      expect(fs.existsSync(path.join(REPO_ROOT, 'test/harness/contracts', `${key}.contract.ts`))).toBe(true);
    }
  });

  it('a wrong tx.role throws FakeRoleError naming the allowed roles', async () => {
    const f = createFakeServices({ clock: new FakeClock() });
    const e = await f.ceiling.read(fakeTx('app_public'), J).then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(FakeRoleError);
    expect((e as FakeRoleError).allowed).toContain('app_lender');
    await expect(f.consent.createRequest(fakeTx('app_borrower'), {} as never, {} as never)).rejects.toBeInstanceOf(FakeRoleError);
  });

  it('records calls and reset() restores the persona seed', async () => {
    const clock = new FakeClock();
    const f = createFakeServices({ clock });
    await f.consent.pauseAll(fakeTx('app_system'), J);
    expect(await f.consent.getEffective(fakeTx('app_system'), '0192f1c5-0000-7000-8000-000000000001' as never)).toBeNull();
    expect(f.calls.map((c) => `${c.service}.${c.method}`)).toEqual(['consent.pauseAll', 'consent.getEffective']);
    f.reset();
    expect(f.calls).toEqual([]);
    expect(await f.consent.getEffective(fakeTx('app_system'), '0192f1c5-0000-7000-8000-000000000001' as never)).not.toBeNull();
  });

  it('is deterministic: same clock ⇒ same ids; empty seed has no persona rows', async () => {
    const a = createFakeServices({ clock: new FakeClock() });
    const b = createFakeServices({ clock: new FakeClock() });
    const ra = await a.ceiling.ensureCurrent(PERSONAS.borrowers.pedro.id as BorrowerId, 'borrower_view');
    const rb = await b.ceiling.ensureCurrent(PERSONAS.borrowers.pedro.id as BorrowerId, 'borrower_view');
    expect(ra.ceilingResultId).toBe(rb.ceilingResultId);
    expect(ra.ceilingResultId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const empty = createFakeServices({ seed: 'empty', clock: new FakeClock() });
    expect(await empty.ceiling.read(fakeTx('app_system'), J)).toBeNull();
    expect(await empty.identity.getVerifiedIdentity(fakeTx('app_system'), J)).toBeNull();
  });

  it('import nothing that does I/O (no fs, net, http, child_process, DB)', () => {
    const dir = path.join(REPO_ROOT, 'src/contracts/fakes');
    for (const f of fs.readdirSync(dir)) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8');
      expect(src).not.toMatch(/from 'node:(fs|net|http|https|child_process|dgram|tls)'/);
      expect(src).not.toMatch(/platform\/db|pglite/);
    }
  });
});
