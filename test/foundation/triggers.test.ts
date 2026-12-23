// Integrity triggers (§4.5, §4.7): guard_columns (immutable columns, set-once/clear-only columns, allowed status
// transitions, draft mode, frozen mode), data_items_doc_gate (NN-9 evidence eligibility), review_two_person (F9), the
// device cooling-off CHECK (NN-4) and the control-plane guards.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../src/contracts/personas.ts';
import { sha256 } from '../../src/platform/crypto/hash.ts';
import { adminExec, adminSql, insertBorrower, openMigratedDb, openTestPlane, type BorrowerFixture, type TestPlane } from '../harness/index.ts';
import type { PlatformDb } from '../../src/platform/db/index.ts';

let t: TestPlane;
let a: BorrowerFixture;
let docId: string;

beforeAll(async () => {
  t = await openTestPlane();
  a = await insertBorrower(t);
  docId = t.ids.uuid();
  await adminSql(t.db, `INSERT INTO documents (id, borrower_id, kind, content_type, size_bytes, sha256, object_key, dek_wrapped, uploaded_at)
    VALUES ($1, $2, 'bank_statement', 'application/pdf', 1000, $3, 'documents/x', '\\x01', $4)`, [docId, a.borrowerId, sha256('doc'), t.clock.now()]);
});
afterAll(() => t.close());

describe('guard_columns on documents (NN-9)', () => {
  it('the hash and the object key never change; statuses follow the allowed transitions', async () => {
    await expect(adminExec(t.db, `UPDATE documents SET sha256 = '\\x00' WHERE id = '${docId}'`)).rejects.toThrow(/documents\.sha256 is immutable/);
    await expect(adminExec(t.db, `UPDATE documents SET object_key = 'documents/y' WHERE id = '${docId}'`)).rejects.toThrow(/immutable/);
    await expect(adminExec(t.db, `UPDATE documents SET forensics_status = 'warn_accepted' WHERE id = '${docId}'`)).rejects.toThrow(/cannot change from pending to warn_accepted/);
    await adminExec(t.db, `UPDATE documents SET scan_status = 'clean', forensics_status = 'warn', parse_status = 'parsed', status = 'usable' WHERE id = '${docId}'`);
    await expect(adminExec(t.db, `UPDATE documents SET status = 'processing' WHERE id = '${docId}'`)).rejects.toThrow(/cannot change from usable to processing/);
  });
});

describe('data_items_doc_gate (§11.1)', () => {
  const item = (evidence: boolean) => adminSql(t.db, `INSERT INTO data_items (id, borrower_id, item_type, period, value_enc, tier, evidence, source, source_document_id,
    evidence_hash, created_by) VALUES ($1, $2, 'income.qr_month', '2026-09', '\\x01', 'self_reported', $3, 'statement_upload', $4, $5, 'system')`,
    [t.ids.uuid(), a.borrowerId, evidence ? 'document_attached' : null, docId, sha256('doc')]);

  it('refuses evidence from a document whose forensics are still "warn", and accepts it after review', async () => {
    await expect(item(true)).rejects.toThrow(/evidence needs a clean document/);
    await expect(item(false)).resolves.toBeDefined();                            // plain self-reported month while in review
    await adminExec(t.db, `UPDATE documents SET forensics_status = 'warn_accepted' WHERE id = '${docId}'`);
    await expect(item(true)).resolves.toBeDefined();
  });

  it('data_items: only status, flags and the round-trip exclusion change; obligations are editable while draft', async () => {
    const [row] = await adminSql<{ id: string }>(t.db, "SELECT id FROM data_items WHERE evidence = 'document_attached' LIMIT 1");
    await expect(adminExec(t.db, `UPDATE data_items SET period = '2026-08' WHERE id = '${row?.id}'`)).rejects.toThrow(/immutable/);
    await adminExec(t.db, `UPDATE data_items SET flags = '{round_trip_suspect}', status = 'disputed' WHERE id = '${row?.id}'`);
    const ob = t.ids.uuid();
    await adminSql(t.db, `INSERT INTO obligations (id, borrower_id, kind, frequency, details_enc, monthly_equiv_enc, tier, source, status, created_by)
      VALUES ($1, $2, 'pasanaku', 'weekly', '\\x01', '\\x01', 'self_reported', 'self_report', 'draft', 'borrower')`, [ob, a.borrowerId]);
    await adminExec(t.db, `UPDATE obligations SET kind = 'family_loan', frequency = 'monthly' WHERE id = '${ob}'`);   // draft: anything goes
    await adminExec(t.db, `UPDATE obligations SET status = 'active' WHERE id = '${ob}'`);
    await expect(adminExec(t.db, `UPDATE obligations SET frequency = 'weekly' WHERE id = '${ob}'`)).rejects.toThrow(/immutable/);
    const [f] = await adminSql<{ formality: string }>(t.db, 'SELECT formality FROM obligations WHERE id = $1', [ob]);
    expect(f?.formality).toBe('informal');
  });
});

describe('identity checks, images and certificates', () => {
  it('a decided check is frozen except media_deleted_at (set once); image DEKs can only be destroyed', async () => {
    const chk = t.ids.uuid();
    await adminSql(t.db, `INSERT INTO identity_checks (id, borrower_id, attempt_no, purpose, media_delete_after) VALUES ($1, $2, 1, 'onboarding', $3)`,
      [chk, a.borrowerId, new Date(t.clock.now().getTime() + 90 * 86_400_000)]);
    await adminExec(t.db, `UPDATE identity_checks SET final_decision = 'verified', decided_by = 'auto', status = 'decided', decided_at = now() WHERE id = '${chk}'`);
    await expect(adminExec(t.db, `UPDATE identity_checks SET final_decision = 'rejected' WHERE id = '${chk}'`)).rejects.toThrow(/immutable/);
    await adminExec(t.db, `UPDATE identity_checks SET media_deleted_at = now() WHERE id = '${chk}'`);
    await expect(adminExec(t.db, `UPDATE identity_checks SET media_deleted_at = now() + interval '1 day' WHERE id = '${chk}'`)).rejects.toThrow(/set once/);
    const img = t.ids.uuid();
    await adminSql(t.db, `INSERT INTO identity_images (id, identity_check_id, borrower_id, kind, object_key, sha256, size_bytes, content_type, image_dek_wrapped, delete_after)
      VALUES ($1, $2, $3, 'selfie', 'k/1', '\\x01', 10, 'image/jpeg', '\\x01', now())`, [img, chk, a.borrowerId]);
    await expect(adminExec(t.db, `UPDATE identity_images SET image_dek_wrapped = '\\x02' WHERE id = '${img}'`)).rejects.toThrow(/can only be cleared/);
    await adminExec(t.db, `UPDATE identity_images SET image_dek_wrapped = NULL, deleted_at = now() WHERE id = '${img}'`);
  });

  it('a certificate\'s public summary is cleared only together with status shredded', async () => {
    const c = t.ids.uuid();
    await adminSql(t.db, `INSERT INTO certificates (id, public_id, borrower_id, version, issue_reason, snapshot_enc, snapshot_hash, pdf_object_key, pdf_sha256,
      signer, certified, public_summary, issued_at, expires_at) VALUES ($1, 'CRT-AAAAAAAAAA', $2, 1, 'rebuild', '\\x01', '\\x01', 'c/2', '\\x01', 'dev_p12', false,
      '{"holder_initials":"J. M. Q."}', now(), now() + interval '30 days')`, [c, a.borrowerId]);
    await expect(adminExec(t.db, `UPDATE certificates SET public_summary = '{}' WHERE id = '${c}'`)).rejects.toThrow(/only when shredded/);
    await adminExec(t.db, `UPDATE certificates SET public_summary = '{}', status = 'shredded' WHERE id = '${c}'`);
    await expect(adminExec(t.db, `UPDATE certificates SET status = 'active' WHERE id = '${c}'`)).rejects.toThrow(/cannot change from shredded/);
  });
});

describe('review_two_person (F9) and the cooling-off floor (NN-4)', () => {
  it('an adverse outcome needs two different reviewers with equal decisions', async () => {
    const r = t.ids.uuid();
    const [one, two] = [PERSONAS.orgUsers.revUno.id, PERSONAS.orgUsers.revDos.id];
    await adminSql(t.db, `INSERT INTO review_items (id, queue, subject_type, subject_id, borrower_id, reason_codes, status, assigned_to)
      VALUES ($1, 'identity', 'identity_check', $2, $3, '{DUPLICATE_CI}', 'assigned', $4)`, [r, t.ids.uuid(), a.borrowerId, one]);
    await adminExec(t.db, `UPDATE review_items SET first_reviewer_id = '${one}', first_decision = 'reject', status = 'awaiting_second', assigned_to = NULL WHERE id = '${r}'`);
    await expect(adminExec(t.db, `UPDATE review_items SET status = 'resolved', outcome = 'reject', resolved_at = now() WHERE id = '${r}'`))
      .rejects.toThrow(/two reviewers/);
    await expect(adminExec(t.db, `UPDATE review_items SET second_reviewer_id = '${one}', second_decision = 'reject' WHERE id = '${r}'`)).rejects.toThrow(/check constraint/);
    await adminExec(t.db, `UPDATE review_items SET second_reviewer_id = '${two}', second_decision = 'reject', status = 'resolved', outcome = 'reject', resolved_at = now() WHERE id = '${r}'`);
    await expect(adminExec(t.db, `UPDATE review_items SET status = 'open' WHERE id = '${r}'`)).rejects.toThrow(/cannot reopen/);
  });

  it('a second device cannot be consent-capable before 24 h, even by direct SQL', async () => {
    const now = t.clock.now();
    await expect(adminSql(t.db, `INSERT INTO borrower_devices (id, borrower_id, device_hash, status, first_device, bound_at, consent_capable_at)
      VALUES ($1, $2, '\\x09', 'cooling_off', false, $3, $3)`, [t.ids.uuid(), a.borrowerId, now])).rejects.toThrow(/check constraint/);
    await expect(adminSql(t.db, `INSERT INTO borrower_devices (id, borrower_id, device_hash, status, first_device, bound_at, consent_capable_at)
      VALUES ($1, $2, '\\x0a', 'trusted', true, $3, $3)`, [t.ids.uuid(), a.borrowerId, now])).rejects.toThrow(/borrower_devices_one_first/);
  });
});

describe('control-plane guards', () => {
  let db: PlatformDb;
  beforeAll(async () => { db = await openMigratedDb({ plane: 'control' }); });
  afterAll(() => db.close());

  it('settings changes move pending → approved → applied once, never by the requester; grants respect the break-glass CHECKs', async () => {
    const id = '0192e0d0-0000-7000-8000-000000000001';
    const req = PERSONAS.orgUsers.pablo.id;
    await adminSql(db, `INSERT INTO settings_change_requests (id, kind, target_ref, requested_by) VALUES ($1, 'ops.mode', 'ops', $2)`, [id, req]);
    await expect(adminExec(db, `UPDATE settings_change_requests SET approved_by = '${req}', approved_at = now(), status = 'approved' WHERE id = '${id}'`)).rejects.toThrow(/check constraint/);
    await adminExec(db, `UPDATE settings_change_requests SET approved_by = '${PERSONAS.orgUsers.sara.id}', approved_at = now(), status = 'approved' WHERE id = '${id}'`);
    await adminExec(db, `UPDATE settings_change_requests SET status = 'applied', applied_at = now() WHERE id = '${id}'`);
    await expect(adminExec(db, `UPDATE settings_change_requests SET status = 'pending' WHERE id = '${id}'`)).rejects.toThrow(/cannot change from applied/);
    await expect(adminSql(db, `INSERT INTO emergency_access_grants (id, requester_id, plane, borrower_ids, reason_code, reason_text, ticket_ref, duration_minutes)
      VALUES ($1, $2, 'BO-B', $3, 'incident', 'corto', 'INC-2026-001', 30)`, [id, PERSONAS.orgUsers.ivan.id, [PERSONAS.borrowers.juana.id]])).rejects.toThrow(/check constraint/);
  });
});
