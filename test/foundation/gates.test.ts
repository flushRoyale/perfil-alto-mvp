// GatesService (§21.5, §15.11, NN-11): NO-GO with every gate, the auto-checks (findings + retest, MFA coverage,
// restore-test / drill evidence), evidence with the personal-data scan (WORM), and the two-person approval rules.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ControlPlaneHandle } from '../../src/contracts/platform.ts';
import { createActionRegistry, createAuditService } from '../../src/platform/audit/index.ts';
import { EvidenceRejectedError, createGatesService, formatGatesTable, scanForPersonalData, type PlatformGatesService } from '../../src/platform/gates/index.ts';
import { LocalObjectStore } from '../../src/platform/objects/index.ts';
import { adminSql, openTestPlane, type TestPlane } from '../harness/index.ts';
import { FakeClock } from '../harness/clock.ts';
import { insertOrgPersonas, orgUser } from '../harness/org.ts';

let ctl: TestPlane;
let clock: FakeClock;
let gates: PlatformGatesService;
let objects: LocalObjectStore;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gates-'));

beforeAll(async () => {
  clock = new FakeClock('2026-10-12T14:00:00.000Z');
  ctl = await openTestPlane({ plane: 'control', clock });
  await insertOrgPersonas(ctl.db, { now: clock.now() });
  objects = new LocalObjectStore({ root: dir, clock });
  const control: ControlPlaneHandle = { id: 'control', db: ctl.db, kms: ctl.kms, objects };
  const audit = createAuditService({ registry: createActionRegistry([]), crypto: ctl.crypto, clock, ids: ctl.ids, dbFor: () => ctl.db });
  gates = createGatesService({ control, clock, ids: ctl.ids, crypto: ctl.crypto, audit: () => audit });
});
afterAll(async () => { await ctl.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('evaluate', () => {
  it('prints NO-GO with all G01-G11 and NN01-NN12 rows on a fresh plane', async () => {
    const r = await gates.evaluate();
    expect(r.go).toBe(false);
    expect(r.rows.map((g) => g.id)).toEqual(['G01', 'G02', 'G03', 'G04', 'G05', 'G06', 'G07', 'G08', 'G09', 'G10', 'G11',
      'NN01', 'NN02', 'NN03', 'NN04', 'NN05', 'NN06', 'NN07', 'NN08', 'NN09', 'NN10', 'NN11', 'NN12']);
    expect(r.blockingNotApproved).toBe(23);
    expect(r.rows.find((g) => g.id === 'G08')?.autoCheck).toMatchObject({ pass: false, summary: { without_passkey: 13 } });
    const table = formatGatesTable(r, { launchMode: 'dev' });
    expect(table).toContain('RESULT: NO-GO (23 blocking gates not approved)');
    for (const id of ['G01', 'G11', 'NN01', 'NN12']) expect(table).toContain(id);
  });

  it('NN11: an open high finding fails; fixed without retest still fails; a passed retest passes (G02 stays blocking)', async () => {
    await adminSql(ctl.db, `INSERT INTO security_findings (id, source, severity, title, status, found_at) VALUES
      ('0192f000-0000-7000-8000-0000000000f1', 'pentest', 'high', 'Hallazgo sintético', 'open', now())`);
    const nn11 = async () => (await gates.evaluate()).rows.find((g) => g.id === 'NN11')?.autoCheck;
    expect(await nn11()).toMatchObject({ pass: false, summary: { open_critical_high: 1 } });
    await adminSql(ctl.db, `UPDATE security_findings SET status = 'fixed', fixed_at = now()`);
    expect((await nn11())?.pass).toBe(false);
    await adminSql(ctl.db, `UPDATE security_findings SET retest_passed_at = now()`);
    expect((await nn11())?.pass).toBe(true);
    const g02 = (await gates.evaluate()).rows.find((g) => g.id === 'G02');
    expect(g02).toMatchObject({ status: 'open', blocking: true, autoCheck: { pass: true } });
  });
});

describe('evidence and approval', () => {
  it('rejects evidence that looks like personal data', async () => {
    const teo = orgUser('teo', { freshAt: clock.now() });
    await expect(gates.addEvidence(teo, 'G03', { kind: 'document', title: 'Lista', bytes: Buffer.from('CI 9990012 LP\n') })).rejects.toThrow(EvidenceRejectedError);
    await expect(gates.addEvidence(teo, 'G03', { kind: 'document', title: 'Contactos', bytes: Buffer.from('llamar al 70000001') })).rejects.toThrow(EvidenceRejectedError);
    const names = ['Juana Mamani Quispe', 'Rosa Condori Lima', 'Mario Huanca Apaza', 'Pedro Choque Ticona', 'Luis Quispe Mamani'].join('\n');
    await expect(gates.addEvidence(teo, 'G03', { kind: 'document', title: 'Asistentes', bytes: Buffer.from(names) })).rejects.toThrow(EvidenceRejectedError);
    expect(scanForPersonalData('', Buffer.from('{"sha256":"7a71234567ab12345678ff","ok":true}'))).toBeNull();
    await expect(gates.addEvidence(orgUser('sofia'), 'G03', { kind: 'link', title: 'x', link: 'https://example.org/x' })).rejects.toMatchObject({ code: 'permission.denied' });
  });

  it('stores clean evidence in WORM and moves the gate to evidence_submitted', async () => {
    const teo = orgUser('teo', { freshAt: clock.now() });
    const id = await gates.addEvidence(teo, 'G01', { kind: 'signed_letter', title: 'Carta de no objeción (borrador)', bytes: Buffer.from('%PDF-1.4\nsintetico\n%%EOF') });
    const rows = await adminSql<{ object_key: string }>(ctl.db, `SELECT object_key FROM launch_gate_evidence WHERE id = $1`, [id]);
    const key = rows[0]?.object_key as string;
    expect(await objects.exists('evidence', key)).toBe(true);
    await expect(objects.delete('evidence', key)).rejects.toThrow();
    const g = (await gates.evaluate()).rows.find((x) => x.id === 'G01');
    expect(g).toMatchObject({ status: 'evidence_submitted', evidenceCount: 1 });
  });

  it('organizational gates: a compliance officer approves, never the one who added evidence; technical: only the security owner, while the check passes', async () => {
    await expect(gates.approve(orgUser('teo', { freshAt: clock.now() }), 'G01')).rejects.toMatchObject({ code: 'permission.denied' });
    await expect(gates.approve(orgUser('clara', { freshAt: new Date(clock.now().getTime() - 600_000) }), 'G01')).rejects.toMatchObject({ code: 'auth.fresh_assertion_required' });
    await gates.approve(orgUser('clara', { freshAt: clock.now() }), 'G01');
    expect((await gates.evaluate()).rows.find((x) => x.id === 'G01')?.status).toBe('approved');

    const teo = orgUser('teo', { freshAt: clock.now() });
    await gates.addEvidence(teo, 'G07', { kind: 'report', title: 'Informe de respaldo', bytes: Buffer.from('{"ok":true}') });
    await expect(gates.approve(orgUser('clara', { freshAt: clock.now() }), 'G07')).rejects.toMatchObject({ code: 'permission.denied' });   // technical
    await expect(gates.approve(orgUser('sara', { freshAt: clock.now() }), 'G07')).rejects.toMatchObject({ code: 'conflict' });             // no restore test yet
    await adminSql(ctl.db, `INSERT INTO launch_gate_evidence (id, gate_id, kind, title, added_at, note) VALUES
      ('0192f000-0000-7000-8000-0000000000e7', 'G07', 'test_run', 'Prueba de restauración 2026-10: correcta', $1, NULL)`, [clock.now()]);
    await gates.approve(orgUser('sara', { freshAt: clock.now() }), 'G07');
    const r = await gates.evaluate();
    expect(r.rows.find((x) => x.id === 'G07')).toMatchObject({ status: 'approved', autoCheck: { pass: true } });
    expect(r.go).toBe(false);
    clock.advance('36d');
    expect((await gates.evaluate()).rows.find((x) => x.id === 'G07')?.autoCheck?.pass).toBe(false);      // restore test too old again
  });
});
