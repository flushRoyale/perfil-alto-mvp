// Ledgers (§7.3-7.4, §18.3-18.4): the audit and consent hash chains, signed daily checkpoints, WORM segments, the
// nine-check verifier and the --demo-tamper attack it must catch.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../src/contracts/personas.ts';
import type { Uuid } from '../../src/contracts/primitives.ts';
import { createActionRegistry, createAuditService, type PlatformAuditService } from '../../src/platform/audit/index.ts';
import { jcs } from '../../src/platform/crypto/jcs.ts';
import { isPgError, sql } from '../../src/platform/db/index.ts';
import {
  GENESIS_HASH, archiveSegments, createCheckpoints, demoTamper, describeReport, readArchived, recordHash, segmentKey, verifyLedgers,
} from '../../src/platform/ledger/index.ts';
import { LocalObjectStore } from '../../src/platform/objects/index.ts';
import {
  BANCOA, adminExec, adminSql, borrowerClaims, claims, grantConsent, insertBorrower, insertGrantee, openTestPlane, revokeConsent,
  type BorrowerFixture, type TestPlane,
} from '../harness/index.ts';

let t: TestPlane;
let audit: PlatformAuditService;
let objectsDir: string;
let objects: LocalObjectStore;
let juana: BorrowerFixture;
const ana = PERSONAS.orgUsers.ana;

const lenderClaims = (consentId?: string) => claims.lender(BANCOA.id, ana.id, consentId ? { consent_id: consentId } : {});

beforeAll(async () => {
  t = await openTestPlane();
  audit = createAuditService({ registry: createActionRegistry([{ key: 'lender', auditActions: [
    { action: 'lender.portal.applicant.view', category: 'data_access', visibleToBorrower: true, requires: ['subject', 'consent_id', 'data_scopes', 'purpose_code'], detailKeys: [] },
  ] }]), crypto: t.crypto, clock: t.clock, ids: t.ids, dbFor: () => t.db });
  objectsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-ledger-'));
  objects = new LocalObjectStore({ root: objectsDir, clock: t.clock });
  await insertGrantee(t);
  juana = await insertBorrower(t, { id: PERSONAS.borrowers.juana.id });
});
afterAll(async () => { await t.close(); fs.rmSync(objectsDir, { recursive: true, force: true }); });

describe('audit chain (§7.3)', () => {
  it('appends contiguous seqs whose hashes link from the genesis', async () => {
    const first = await t.db.withRole('app_borrower', borrowerClaims(juana), (tx) => audit.append(tx, {
      action: 'auth.borrower.pin_changed', outcome: 'success', actor: { type: 'borrower', id: juana.borrowerId }, subjectBorrowerId: juana.borrowerId }));
    const second = await audit.appendDetached('BO-B', { action: 'auth.borrower.login_failed', outcome: 'failure', actor: { type: 'public' },
      details: { reason: 'wrong_pin', attempts_left: 4 } }, { requestId: 'req_x' });
    expect(second.seq).toBe(first.seq + 1);
    const rows = await adminSql<{ seq: number; payload_canonical: Buffer; prev_hash: Buffer; record_hash: Buffer; request_id: string | null }>(t.db,
      'SELECT seq, payload_canonical, prev_hash, record_hash, request_id FROM audit_events ORDER BY seq');
    expect(rows[0]?.prev_hash.equals(GENESIS_HASH)).toBe(true);
    for (const [i, r] of rows.entries()) {
      expect(r.record_hash.equals(recordHash(r.prev_hash, r.payload_canonical))).toBe(true);
      if (i > 0) expect(r.prev_hash.equals((rows[i - 1] as { record_hash: Buffer }).record_hash)).toBe(true);
    }
    expect(rows[1]?.request_id).toBe('req_x');
    const report = await verifyLedgers({ db: t.db, plane: 'BO-B', kms: t.kms });
    expect(report.failures).toEqual([]);
  });

  it('the database refuses a payload that does not match the event, foreign actors and direct writes', async () => {
    const ev = { v: 1, event_id: t.ids.uuid() };
    await expect(t.db.withRole('app_system', claims.system(), (tx) =>
      tx.query(sql`SELECT * FROM audit_append(${ev}::jsonb, ${jcs({ ...ev, v: 2 })})`))).rejects.toThrow(/payload\/event mismatch/);
    // a borrower session cannot log as a lender
    await expect(t.db.withRole('app_borrower', borrowerClaims(juana), (tx) => audit.append(tx, {
      action: 'auth.borrower.pin_changed', outcome: 'success', actor: { type: 'lender_user', id: ana.id }, subjectBorrowerId: juana.borrowerId,
    }))).rejects.toThrow(/actor is not the caller/);
    await expect(t.db.withRole('app_system', claims.system(), (tx) => tx.execute(sql`DELETE FROM audit_events`))).rejects.toSatisfy(
      (e: unknown) => isPgError(e) && e.code === '42501');
    // append-only even for the owner/superuser
    await expect(adminExec(t.db, 'UPDATE audit_events SET actor_label = NULL WHERE seq = 1')).rejects.toThrow(/append-only/);
    await expect(adminExec(t.db, 'TRUNCATE audit_events')).rejects.toThrow(/append-only/);
  });

  it('AuditService refuses undeclared actions, undeclared or free-text details and missing required fields', async () => {
    await t.db.withRole('app_system', claims.system(), async (tx) => {
      await expect(audit.append(tx, { action: 'nope.never', outcome: 'success', actor: { type: 'system' } })).rejects.toThrow(/undeclared audit action/);
      await expect(audit.append(tx, { action: 'job.failed', outcome: 'failure', actor: { type: 'system' }, details: { phone: 'x' } }))
        .rejects.toThrow(/undeclared details key/);
      await expect(audit.append(tx, { action: 'job.failed', outcome: 'failure', actor: { type: 'system' }, details: { job: 'Juana Mamani 70000001' } }))
        .rejects.toThrow(/not an id or code/);
      await expect(audit.append(tx, { action: 'auth.borrower.locked', outcome: 'success', actor: { type: 'system' } })).rejects.toThrow(/subjectBorrowerId/);
    });
  });

  it('appendDetached must run outside the request transaction on the same plane', async () => {
    await expect(t.db.withRole('app_system', claims.system(), () =>
      audit.appendDetached('BO-B', { action: 'job.failed', outcome: 'failure', actor: { type: 'system' } }))).rejects.toMatchObject({ name: 'NestedTransactionError' });
  });

  it('a staff reason text is sealed under the system DEK audit and bound into the payload by its hash', async () => {
    const reg = createActionRegistry([{ key: 'console', auditActions: [
      { action: 'staff.support.unmask', category: 'data_access', visibleToBorrower: true, requires: ['subject', 'data_scopes', 'reason_code'], detailKeys: ['field'] },
    ] }]);
    const a2 = createAuditService({ registry: reg, crypto: t.crypto, clock: t.clock, ids: t.ids, dbFor: () => t.db });
    const { eventId } = await t.db.withRole('app_system', claims.system(), (tx) => a2.append(tx, {
      action: 'staff.support.unmask', outcome: 'success', actor: { type: 'system' }, subjectBorrowerId: juana.borrowerId,
      dataScopes: ['identity:verified'], reasonCode: 'atender_reclamo', reasonText: 'Atender el reclamo RC-2026-000123 de la persona', details: { field: 'phone' } }));
    const [row] = await adminSql<{ reason_text_enc: Buffer; payload_canonical: Buffer }>(t.db, 'SELECT reason_text_enc, payload_canonical FROM audit_events WHERE event_id = $1', [eventId]);
    expect(row?.reason_text_enc.includes(Buffer.from('reclamo'))).toBe(false);
    const text = await t.db.withRole('app_system', claims.system(), (tx) => t.crypto.open(tx,
      { table: 'audit_events', column: 'reason_text_enc', rowId: eventId, owner: { system: 'audit' } }, row?.reason_text_enc as Buffer));
    expect(text).toBe('Atender el reclamo RC-2026-000123 de la persona');
    expect((await verifyLedgers({ db: t.db, plane: 'BO-B', kms: t.kms, checks: [2, 3] })).failures).toEqual([]);
  });
});

describe('consent chain (§7.1-7.5)', () => {
  it('grants with a child, revokes the parent with the PIN, and the trigger ends the child; replay = consent_state', async () => {
    const c = await grantConsent(t, juana, { children: ['repayment_reporting'] });
    const st = await adminSql<{ consent_id: string; status: string }>(t.db, 'SELECT consent_id, status FROM consent_state ORDER BY granted_seq');
    expect(st.map((s) => s.status)).toEqual(['active', 'active']);
    t.clock.advance('5m');
    await revokeConsent(t, juana, c);
    const after = await adminSql<{ consent_id: string; status: string; end_reason: string }>(t.db,
      'SELECT consent_id, status, end_reason FROM consent_state WHERE consent_id = ANY($1::uuid[])', [[c.consentId, ...c.childIds]]);
    expect(after.map((s) => [s.status, s.end_reason])).toEqual([['revoked', 'borrower_request'], ['revoked', 'borrower_request']]);
    const ledger = await adminSql<{ event_type: string; actor_type: string }>(t.db, 'SELECT event_type, actor_type FROM consent_ledger ORDER BY seq');
    expect(ledger.map((l) => `${l.event_type}:${l.actor_type}`)).toEqual(['granted:borrower', 'granted:borrower', 'revoked:borrower', 'revoked:system']);
    // the child's revocation was canonicalized by SQL jcs_text(): the verifier re-canonicalizes it with the app's JCS
    const report = await verifyLedgers({ db: t.db, plane: 'BO-B', kms: t.kms, ledgers: ['consent'] });
    expect(report.failures).toEqual([]);
    expect(report.ledgers[0]?.records).toBe(4);
  });

  it('a terminal consent refuses a second end event, and a used step-up cannot grant again', async () => {
    const c = await grantConsent(t, juana);
    t.clock.advance('1m');
    await revokeConsent(t, juana, c);
    await expect(revokeConsent(t, juana, c)).rejects.toThrow(/not active/);
    const [g] = await adminSql<{ payload_canonical: Buffer }>(t.db, 'SELECT payload_canonical FROM consent_ledger WHERE consent_id = $1 AND event_type = $2',
      [c.consentId, 'granted']);
    const again = { ...(JSON.parse((g as { payload_canonical: Buffer }).payload_canonical.toString('utf8')) as Record<string, unknown>),
      consent_id: t.ids.uuid(), record_id: t.ids.uuid(), occurred_at: t.clock.now().toISOString() };
    await expect(t.db.withRole('app_borrower', borrowerClaims(juana, { step_up_id: c.stepUpId }), (tx) =>
      tx.query(sql`SELECT * FROM consent_append_grant(${again}::jsonb, ${jcs(again)})`))).rejects.toThrow(/step-up already used/);
    // nobody but the borrower role can even call it (NN-8)
    await expect(t.db.withRole('app_system', claims.system(), (tx) =>
      tx.query(sql`SELECT * FROM consent_append_grant(${again}::jsonb, ${jcs(again)})`))).rejects.toSatisfy((e: unknown) => isPgError(e) && e.code === '42501');
  });
});

describe('checkpoints, segments and verification (§7.4, §18.4)', () => {
  it('signs one checkpoint per day per ledger (also for empty days) and archives the segments write-once', async () => {
    t.clock.advance('2d');
    const made = await createCheckpoints({ db: t.db, plane: 'BO-B', kms: t.kms, now: t.clock.now() });
    expect(made.length).toBeGreaterThanOrEqual(4);
    expect(new Set(made.map((m) => m.ledger))).toEqual(new Set(['audit', 'consent']));
    expect(await createCheckpoints({ db: t.db, plane: 'BO-B', kms: t.kms, now: t.clock.now() })).toEqual([]);   // idempotent
    const arch = await archiveSegments({ db: t.db, plane: 'BO-B', objects, crypto: t.crypto, kms: t.kms });
    expect(arch.mismatches).toEqual([]);
    expect(arch.archived.length).toBe(made.length);
    expect((await archiveSegments({ db: t.db, plane: 'BO-B', objects, crypto: t.crypto, kms: t.kms })).archived).toEqual([]);
    const first = made.find((m) => m.ledger === 'audit' && m.recordCount > 0);
    const seg = await readArchived({ db: t.db, plane: 'BO-B', objects, crypto: t.crypto }, segmentKey('BO-B', 'audit', first?.periodDate as string));
    expect(seg?.toString('utf8').split('\n').length).toBe((first?.recordCount ?? 0) + 1);
    const report = await verifyLedgers({ db: t.db, plane: 'BO-B', kms: t.kms, objects, crypto: t.crypto });
    expect(report.failures).toEqual([]);
    expect(report.ledgers.every((l) => l.segmentsChecked === l.checkpoints)).toBe(true);
    expect(describeReport(report)).toMatch(/^BO-B: OK/);
  });

  it('detects a forged checkpoint signature (check 4)', async () => {
    const other = await openTestPlane({ seed: 'someone-else' });
    try {
      const report = await verifyLedgers({ db: t.db, plane: 'BO-B', kms: other.kms, checks: [4] });
      expect(report.failures[0]).toMatchObject({ check: 4 });
    } finally {
      await other.close();
    }
  });

  it('flags a lender data access outside the consent window (check 8, A12)', async () => {
    const c = await grantConsent(t, juana);
    t.clock.advance('1m');
    await revokeConsent(t, juana, c);
    // simulate a read that slipped through after the revocation (written by app_system, which RLS does not stop)
    await t.db.withRole('app_system', claims.system(), (tx) => audit.append(tx, {
      action: 'lender.portal.applicant.view', outcome: 'success', actor: { type: 'lender_user', id: ana.id, orgId: BANCOA.id, label: 'Banco A · Ana P.' },
      subjectBorrowerId: juana.borrowerId, consentId: c.consentId as Uuid, purposeCode: 'loan_evaluation', dataScopes: ['income:verified'] }));
    const report = await verifyLedgers({ db: t.db, plane: 'BO-B', kms: t.kms, checks: [8] });
    expect(report.failures[0]).toMatchObject({ check: 8 });
  });

  it('--demo-tamper rewrites one recorded event and verification fails at exactly that seq (check 2)', async () => {
    const tampered = await demoTamper(t.db, { launchMode: 'dev' });
    expect(tampered).not.toBeNull();
    const report = await verifyLedgers({ db: t.db, plane: 'BO-B', kms: t.kms, ledgers: ['audit'] });
    expect(report.ok).toBe(false);
    expect(report.failures[0]).toMatchObject({ ledger: 'audit', check: 2, seq: tampered });
    expect(describeReport(report)).toMatch(new RegExp(`check 2 .* seq ${tampered}`));
    await expect(demoTamper(t.db, { launchMode: 'pilot' })).rejects.toThrow(/LAUNCH_MODE=dev/);
  });
});

describe('the lender sees the borrower only after recordDataAccess (§18.2)', () => {
  it('access_logged() passes only for the borrower named by the access event of this transaction', async () => {
    const b2 = await insertBorrower(t);
    const c = await grantConsent(t, b2, { scopes: ['identity:verified', 'income:verified'] });
    const count = (q: ReturnType<typeof sql>) => t.db.withRole('app_lender', lenderClaims(c.consentId), async (tx) => {
      const before = (await tx.query(q)).length;
      await audit.recordDataAccess(tx, { action: 'lender.portal.applicant.view', outcome: 'success',
        actor: { type: 'lender_user', id: ana.id, orgId: BANCOA.id, label: 'Banco A · Ana P.' }, subjectBorrowerId: b2.borrowerId,
        consentId: c.consentId as Uuid, purposeCode: 'loan_evaluation', dataScopes: ['income:verified'] });
      return { before, after: (await tx.query(q)).length };
    });
    expect(await count(sql`SELECT 1 FROM borrower_keys WHERE borrower_id = ${b2.borrowerId}`)).toEqual({ before: 0, after: 1 });
    expect(await count(sql`SELECT 1 FROM borrower_keys WHERE borrower_id = ${juana.borrowerId}`)).toEqual({ before: 0, after: 0 });
  });
});
