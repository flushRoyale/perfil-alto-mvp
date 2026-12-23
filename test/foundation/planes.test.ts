// Data planes (§3.3, NN-3): separate databases and key hierarchies per country × profile. A test-only BO-A plane shows
// that rows, ciphertexts, blind indexes and audit chains never cross planes; the default config has no BO-A plane.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IntegrityError, KeyUnavailableError, PlaneDisabledError } from '../../src/contracts/errors.ts';
import type { PlaneHandle } from '../../src/contracts/platform.ts';
import { PERSONAS } from '../../src/contracts/personas.ts';
import { createActionRegistry, createAuditService } from '../../src/platform/audit/index.ts';
import { createPlaneRegistry, loadConfig, sharedKeyProblems } from '../../src/platform/config/index.ts';
import { sql } from '../../src/platform/db/index.ts';
import { LocalObjectStore } from '../../src/platform/objects/index.ts';
import { verifyLedgers } from '../../src/platform/ledger/index.ts';
import { FakeClock, adminSql, claims, insertBorrower, openTestPlane, type BorrowerFixture, type TestPlane } from '../harness/index.ts';

let clock: FakeClock;
let bob: TestPlane;
let boa: TestPlane;
let control: TestPlane;
let juana: BorrowerFixture;

beforeAll(async () => {
  clock = new FakeClock();
  [bob, boa, control] = await Promise.all([
    openTestPlane({ plane: 'BO-B', clock, seed: 'planes' }),
    openTestPlane({ plane: 'BO-A', clock, seed: 'planes' }),
    openTestPlane({ plane: 'control', clock, seed: 'planes' }),
  ]);
  juana = await insertBorrower(bob, { id: PERSONAS.borrowers.juana.id, phone: PERSONAS.borrowers.juana.phone });
});
afterAll(async () => { await Promise.all([bob.close(), boa.close(), control.close()]); });

describe('planes (§3.3)', () => {
  it('the default config enables only BO-B; the registry refuses BO-A and PY-B', () => {
    const cfg = loadConfig({ env: { LAUNCH_MODE: 'dev' } });
    expect(cfg.planes.filter((p) => p.enabled).map((p) => p.id)).toEqual(['BO-B']);
    expect(cfg.planes.filter((p) => !p.enabled).every((p) => !p.dbDir && !p.vaultDir && !p.objectsDir)).toBe(true);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-planes-'));
    const handle = { id: 'BO-B', db: bob.db, kms: bob.kms, objects: new LocalObjectStore({ root: dir, clock }) } as PlaneHandle;
    const reg = createPlaneRegistry([handle], 'BO-B');
    expect(reg.enabled()).toEqual(['BO-B']);
    expect(() => reg.get('BO-A')).toThrow(PlaneDisabledError);
    expect(() => reg.get('PY-B')).toThrow(PlaneDisabledError);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('each plane has its own key hierarchy: no fingerprint is shared, even with the same seed', () => {
    const fps = { 'BO-B': bob.kms.fingerprints(), 'BO-A': boa.kms.fingerprints(), control: control.kms.fingerprints() };
    expect(sharedKeyProblems(fps)).toEqual([]);
    expect(fps['BO-B']['kek.v1']).not.toBe(fps['BO-A']['kek.v1']);
  });

  it('rows written in BO-B are absent in BO-A (separate databases)', async () => {
    const [inBob] = await adminSql<{ n: number }>(bob.db, 'SELECT count(*)::int AS n FROM borrowers');
    const [inBoa] = await adminSql<{ n: number }>(boa.db, 'SELECT count(*)::int AS n FROM borrowers');
    expect(inBob?.n).toBe(1);
    expect(inBoa?.n).toBe(0);
  });

  it('a BO-B ciphertext cannot be opened in BO-A, even with the key row and the borrower copied over', async () => {
    const ref = { table: 'borrowers', column: 'phone_enc', rowId: juana.borrowerId, owner: { borrowerId: juana.borrowerId } };
    const [row] = await adminSql<{ phone_enc: Buffer }>(bob.db, 'SELECT phone_enc FROM borrowers WHERE id = $1', [juana.borrowerId]);
    const ct = row?.phone_enc as Buffer;
    expect(await bob.db.withRole('app_system', claims.system(), (tx) => bob.crypto.open(tx, ref, ct))).toBe(PERSONAS.borrowers.juana.phone);
    // BO-A has no key for the borrower → "not found", never a crypto error
    await expect(boa.db.withRole('app_system', claims.system(), (tx) => boa.crypto.open(tx, ref, ct))).rejects.toBeInstanceOf(KeyUnavailableError);
    // copy the wrapped DEK into BO-A: BO-A's KEK cannot unwrap it (the wrap AAD names the plane too)
    const [key] = await adminSql<{ version: number; wrapped_dek: Buffer; kek_version: number; created_at: Date }>(bob.db,
      'SELECT version, wrapped_dek, kek_version, created_at FROM borrower_keys WHERE borrower_id = $1', [juana.borrowerId]);
    await adminSql(boa.db, `INSERT INTO borrowers (id, status, phone_enc, phone_bidx) VALUES ($1, 'active', '\\x00', '\\x00')`, [juana.borrowerId]);
    await adminSql(boa.db, 'INSERT INTO borrower_keys (borrower_id, version, wrapped_dek, kek_version, created_at) VALUES ($1, $2, $3, $4, $5)',
      [juana.borrowerId, key?.version, key?.wrapped_dek, key?.kek_version, key?.created_at]);
    await expect(boa.db.withRole('app_system', claims.system(), (tx) => boa.crypto.open(tx, ref, ct))).rejects.toBeInstanceOf(IntegrityError);
  });

  it('blind indexes of the same CI differ across planes', () => {
    const ci = PERSONAS.borrowers.juana.ci;
    expect(bob.crypto.bidx('ci', ci).equals(boa.crypto.bidx('ci', ci))).toBe(false);
    expect(bob.crypto.bidx('ci', ci).equals(bob.crypto.bidx('ci', `${ci} LP`))).toBe(true);
  });

  it('audit chains are independent per plane (BO-B, BO-A, control)', async () => {
    const reg = createActionRegistry();
    const mk = (p: TestPlane) => createAuditService({ registry: reg, crypto: p.crypto, clock, ids: p.ids, dbFor: () => p.db });
    await mk(bob).appendDetached('BO-B', { action: 'job.failed', outcome: 'failure', actor: { type: 'system' } });
    await mk(bob).appendDetached('BO-B', { action: 'job.failed', outcome: 'failure', actor: { type: 'system' } });
    await mk(control).appendDetached('control', { action: 'config.boot', outcome: 'success', actor: { type: 'system' }, details: { launch_mode: 'dev' } });
    const head = async (p: TestPlane): Promise<number> => {
      const r = await p.db.withRole(p.plane === 'control' ? 'ctl_system' : 'app_system', claims.system(), (tx) =>
        tx.one<{ last_seq: number }>(sql`SELECT last_seq FROM ledger_heads WHERE ledger = 'audit'`));
      return r.last_seq;
    };
    expect([await head(bob), await head(boa), await head(control)]).toEqual([2, 0, 1]);
    for (const p of [bob, boa, control]) expect((await verifyLedgers({ db: p.db, plane: p.plane, kms: p.kms })).failures).toEqual([]);
    // a control-plane event never names a borrower (§3.3)
    await expect(mk(control).appendDetached('control', { action: 'auth.borrower.locked', outcome: 'success', actor: { type: 'system' },
      subjectBorrowerId: juana.borrowerId })).rejects.toThrow(/control plane never records borrower data/);
  });
});
