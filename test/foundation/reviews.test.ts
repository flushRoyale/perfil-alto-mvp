// Review engine (§15.5, §12.5): assigned-only visibility, take/release, the access event before render, one reviewer
// for non-adverse outcomes, two equal decisions for adverse ones (trigger), disagreement reopen, stale release, and
// FraudFlagService (dedupe per borrower + code, review item, events).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ReviewHandler } from '../../src/contracts/module.ts';
import type { PlatformServices } from '../../src/contracts/platform.ts';
import type { ReviewItemId, Uuid } from '../../src/contracts/primitives.ts';
import type { Services } from '../../src/contracts/services.ts';
import { createActionRegistry, createAuditService } from '../../src/platform/audit/index.ts';
import { createPlaneRegistry } from '../../src/platform/config/planes.ts';
import { sql } from '../../src/platform/db/sql.ts';
import { createEventBus } from '../../src/platform/events/bus.ts';
import { createReferenceDataService } from '../../src/platform/reference/index.ts';
import { createFraudFlagService, createReviewService, type PlatformReviewService } from '../../src/platform/reviews/index.ts';
import { REPO_ROOT, adminSql, claims, insertBorrower, openTestPlane, type BorrowerFixture, type TestPlane } from '../harness/index.ts';
import { orgUser } from '../harness/org.ts';
import type { ObjectStore } from '../../src/contracts/adapters.ts';

let t: TestPlane;
let reviews: PlatformReviewService;
let fraud: ReturnType<typeof createFraudFlagService>;
let b: BorrowerFixture;
const applied: { outcome: string; reviewers: readonly string[] }[] = [];
const rendered: number[] = [];

const handler: ReviewHandler = {
  queue: 'identity',
  outcomes: [{ code: 'verify', adverse: false, labelEs: 'Verificar' }, { code: 'reject', adverse: true, labelEs: 'Rechazar', reasonCodes: ['REJ_DOC_FAKE'] }],
  async render(ctx) {
    const r = await ctx.tx.one<{ n: number }>(sql`SELECT count(*)::int AS n FROM borrowers WHERE id = ${ctx.item.borrowerId}`);
    rendered.push(r.n);
    return 'ok';
  },
  async apply(ctx) { applied.push({ outcome: ctx.outcome, reviewers: ctx.reviewers }); },
};

beforeAll(async () => {
  t = await openTestPlane();
  b = await insertBorrower(t);
  const audit = createAuditService({ registry: createActionRegistry([]), crypto: t.crypto, clock: t.clock, ids: t.ids, dbFor: () => t.db });
  const events = createEventBus({ jobs: { kick() {} }, ids: t.ids }).forProducer('foundation');
  const reference = createReferenceDataService({ db: t.db, rootDir: REPO_ROOT, clock: t.clock });
  await reference.load();
  const planes = createPlaneRegistry([{ id: 'BO-B', db: t.db, kms: t.kms, objects: {} as ObjectStore }], 'BO-B');
  reviews = createReviewService({ planes: () => planes, clock: t.clock, ids: t.ids, audit, events, reference: () => reference, handlers: () => [handler],
    context: () => ({ platform: {} as PlatformServices, services: {} as Services }) });
  fraud = createFraudFlagService({ planes: () => planes, clock: t.clock, ids: t.ids, events, reviews, audit });
});
afterAll(() => t.close());

const open = (subject: string): Promise<ReviewItemId> => reviews.open({ queue: 'identity', subjectType: 'identity_check', subjectId: subject as Uuid,
  borrowerId: b.borrowerId, priority: 3, reasonCodes: ['LOW_FACE_SCORE'] });
const revUno = () => orgUser('revUno', { requestId: 'req_test_rev1' });
const revDos = () => orgUser('revDos', { requestId: 'req_test_rev2' });

describe('ReviewService + engine', () => {
  it('open is idempotent per subject while unresolved; SLA = 2 business days', async () => {
    const a = await open('0192f000-0000-7000-8000-00000000a001');
    expect(await open('0192f000-0000-7000-8000-00000000a001')).toBe(a);
    const v = await t.db.withRole('app_system', claims.system(), (tx) => reviews.get(tx, a));
    expect(v).toMatchObject({ queue: 'identity', status: 'open', priority: 3, reasonCodes: ['LOW_FACE_SCORE'] });
    expect(v?.slaDueAt?.toISOString()).toBe('2026-10-14T14:00:00.000Z');     // Mon 10:00 → Wed 10:00 La Paz
  });

  it('only verification reviewers take; render logs the access before the handler reads; one reviewer resolves verify', async () => {
    await expect(reviews.engine.take(orgUser('sofia'), 'identity')).rejects.toMatchObject({ code: 'permission.denied' });
    const item = await reviews.engine.take(revUno(), 'identity');
    expect(item?.status).toBe('assigned');
    expect(await reviews.engine.take(revDos(), 'identity')).toBeNull();     // nothing else open
    await expect(reviews.engine.render({} as never, revDos(), item!.id)).rejects.toMatchObject({ code: 'not_found' });   // not assigned to them
    expect(await reviews.engine.render({} as never, revUno(), item!.id)).toBe('ok');
    expect(rendered).toEqual([1]);
    const acc = await adminSql<{ action: string; actor_label: string }>(t.db, `SELECT action, actor_label FROM audit_events WHERE action = 'staff.review.view'`);
    expect(acc).toEqual([{ action: 'staff.review.view', actor_label: 'Personal de Perfil Alto (revisión de identidad)' }]);
    expect(await reviews.engine.decide(revUno(), item!.id, { outcome: 'verify' })).toEqual({ status: 'resolved', outcome: 'verify' });
    expect(applied.at(-1)).toEqual({ outcome: 'verify', reviewers: [revUno().orgUserId] });
    const ev = await adminSql<{ name: string }>(t.db, `SELECT name FROM domain_events WHERE name = 'review.resolved'`);
    expect(ev).toHaveLength(1);
  });

  it('an adverse outcome needs a second, different reviewer with the same decision', async () => {
    await open('0192f000-0000-7000-8000-00000000a002');
    const i1 = await reviews.engine.take(revUno(), 'identity');
    await expect(reviews.engine.decide(revUno(), i1!.id, { outcome: 'reject' })).rejects.toMatchObject({ code: 'validation.failed' });   // reason required
    expect(await reviews.engine.decide(revUno(), i1!.id, { outcome: 'reject', reasonCode: 'REJ_DOC_FAKE' })).toEqual({ status: 'awaiting_second', outcome: null });
    expect(await reviews.engine.take(revUno(), 'identity')).toBeNull();       // never the first reviewer
    const i2 = await reviews.engine.take(revDos(), 'identity');
    expect(i2).toMatchObject({ id: i1!.id, status: 'awaiting_second', firstDecision: { outcome: 'reject' } });
    expect(await reviews.engine.decide(revDos(), i2!.id, { outcome: 'reject', reasonCode: 'REJ_DOC_FAKE' })).toEqual({ status: 'resolved', outcome: 'reject' });
    expect(applied.at(-1)).toEqual({ outcome: 'reject', reviewers: [revUno().orgUserId, revDos().orgUserId] });
    await expect(adminSql(t.db, `UPDATE review_items SET status = 'open' WHERE id = $1`, [i1!.id])).rejects.toThrow(/cannot reopen/);
  });

  it('a disagreement reopens at priority 1 with DISAGREEMENT and neither reviewer can take it again', async () => {
    const id = await open('0192f000-0000-7000-8000-00000000a003');
    await reviews.engine.take(revUno(), 'identity');
    await reviews.engine.decide(revUno(), id, { outcome: 'reject', reasonCode: 'REJ_DOC_FAKE' });
    await reviews.engine.take(revDos(), 'identity');
    expect(await reviews.engine.decide(revDos(), id, { outcome: 'verify' })).toEqual({ status: 'reopened', outcome: null });
    const v = await t.db.withRole('app_system', claims.system(), (tx) => reviews.get(tx, id));
    expect(v).toMatchObject({ status: 'open', priority: 1, firstDecision: null });
    expect(v?.reasonCodes).toContain('DISAGREEMENT');
    expect(await reviews.engine.take(revUno(), 'identity')).toBeNull();
    expect(await reviews.engine.take(revDos(), 'identity')).toBeNull();
  });

  it('idle assignments are released after 30 minutes; release returns the item; counts show no item data', async () => {
    const id = await open('0192f000-0000-7000-8000-00000000a004');
    await reviews.engine.take(revUno(), 'identity');
    expect(await reviews.engine.take(revDos(), 'identity')).toBeNull();
    t.clock.advance('31m');
    expect((await reviews.engine.take(revDos(), 'identity'))?.id).toBe(id);
    await reviews.engine.release(revDos(), id);
    const counts = await reviews.engine.counts(revDos());
    expect(counts.find((c) => c.queue === 'identity')).toMatchObject({ open: 2, mine: 0 });
    expect(counts.map((c) => c.queue).sort()).toEqual(['correction', 'document', 'duplicate', 'fraud', 'identity', 'recovery']);
  });
});

describe('FraudFlagService', () => {
  it('raises one open flag per borrower + code (severity escalates), opens a fraud review item, emits events', async () => {
    const r1 = await fraud.raise({ borrowerId: b.borrowerId, code: 'round_trip_qr', severity: 'medium', evidence: { pairs: 4, share_bp: 1800 } });
    expect(r1.reviewItemId).not.toBeNull();
    const r2 = await fraud.raise({ borrowerId: b.borrowerId, code: 'round_trip_qr', severity: 'high', evidence: { pairs: 9, share_bp: 4000 } });
    expect(r2).toEqual(r1);
    const row = await adminSql<{ severity: string; status: string }>(t.db, `SELECT severity, status FROM fraud_flags WHERE id = $1`, [r1.flagId]);
    expect(row[0]).toEqual({ severity: 'high', status: 'open' });
    const item = await t.db.withRole('app_system', claims.system(), (tx) => reviews.get(tx, r1.reviewItemId as ReviewItemId));
    expect(item).toMatchObject({ queue: 'fraud', subjectType: 'fraud_flag', subjectId: r1.flagId, priority: 2 });
    const low = await fraud.raise({ borrowerId: b.borrowerId, code: 'self_report_conflict', severity: 'low', evidence: { months: 2 } });
    expect(low.reviewItemId).toBeNull();
    await expect(fraud.raise({ borrowerId: b.borrowerId, code: 'device_velocity', severity: 'low', evidence: { phone: '+59170000001' } })).rejects.toMatchObject({ code: 'validation.failed' });
    const done = await fraud.raise({ borrowerId: b.borrowerId, code: 'duplicate_document', severity: 'high', evidence: { document_id: 'd1' }, confirmed: true, effect: 'tier_downgrade' });
    expect(done.reviewItemId).toBeNull();
    await t.db.withRole('app_system', claims.system(), (tx) => fraud.resolve(tx, r1.flagId, { status: 'dismissed', effect: 'income_exclusion', reviewers: [revUno().orgUserId] }));
    const evs = await adminSql<{ name: string; payload: { status?: string; effect?: string } }>(t.db,
      `SELECT name, payload FROM domain_events WHERE name LIKE 'fraud.%' ORDER BY seq`);
    expect(evs.map((e) => e.name)).toEqual(['fraud.flag_raised', 'fraud.flag_raised', 'fraud.flag_raised', 'fraud.flag_resolved', 'fraud.flag_resolved']);
    expect(evs[4]?.payload).toMatchObject({ status: 'dismissed', effect: 'none' });
  });
});
