// Review queues and the two-person rule (§15.5, §12.5, F9): ReviewService (open/get, §20.2) plus the engine the
// console's review shell calls - take / release / render / decide - and FraudFlagService (§15.5 fraud queue, §16).
//  - take(staff, queue): stale assignments (> 30 min idle) are released first (app_system), then ONE app_staff UPDATE
//    assigns the highest-priority oldest item of the queue (awaiting_second first) that the caller never decided.
//  - render(staff, itemId): app_staff with the review_item_id claim (staff_can_access clause a); the access event
//    `staff.review.view` is written BEFORE the queue owner's ReviewHandler.render reads anything.
//  - decide(staff, itemId, outcome): non-adverse outcomes resolve with one reviewer; adverse outcomes go to
//    awaiting_second and need a second, different reviewer with the same decision (trigger review_two_person); a
//    disagreement reopens the item at priority 1 with reason DISAGREEMENT, and neither reviewer can take it again.
//    A resolution runs in ONE app_system transaction: the item update, review_actions, the audit event, the owner's
//    ReviewHandler.apply and the `review.resolved` event (all or nothing).
import { AppError } from '../../contracts/errors.ts';
import type { OrgUserCtx } from '../../contracts/http.ts';
import type { ReviewHandler, ReviewItemView, View } from '../../contracts/module.ts';
import type { AuditService, Db, EventBus, FraudFlagService, Logger, PlaneRegistry, PlatformServices, ReferenceDataService, ReviewService, Tx } from '../../contracts/platform.ts';
import type { BorrowerId, OrgUserId, ReviewItemId, Uuid } from '../../contracts/primitives.ts';
import type { Services } from '../../contracts/services.ts';
import type { FraudEffect, ModuleKey, ReviewQueue } from '../../contracts/vocab.ts';
import type { Context } from 'hono';
import type { AppEnv } from '../../contracts/http.ts';
import type { PlatformClock } from '../clock/index.ts';
import { sql } from '../db/sql.ts';

export const REVIEW_QUEUES: readonly ReviewQueue[] = ['identity', 'duplicate', 'recovery', 'document', 'correction', 'fraud'];
/** Owner of each queue's ReviewHandler (§15.5 table). */
export const QUEUE_OWNERS: { readonly [Q in ReviewQueue]: ModuleKey } = {
  identity: 'onboarding', duplicate: 'onboarding', recovery: 'onboarding', document: 'documents', correction: 'profile', fraud: 'console',
};
/** Adverse outcomes per queue (two reviewers; mirrors the trigger review_two_person). */
export const ADVERSE_OUTCOMES: { readonly [Q in ReviewQueue]: readonly string[] } = {
  identity: ['reject'], duplicate: ['confirmed_duplicate'], document: ['reject_unreadable', 'reject_forgery'], correction: ['reject'], recovery: ['reject'], fraud: ['confirm'],
};
/** What a reviewer of each queue reads (data_scopes of the staff.review.view access event). */
export const QUEUE_SCOPES: { readonly [Q in ReviewQueue]: readonly string[] } = {
  identity: ['identity:verified'], duplicate: ['identity:verified'], recovery: ['identity:verified'], document: ['income:self_reported'],
  correction: ['income:verified'], fraud: ['identity:verified', 'income:verified'],
};
/** Actor label borrowers see in their access log (§10.7: "Personal de Perfil Alto (revisión de identidad)"). */
export const QUEUE_LABEL_ES: { readonly [Q in ReviewQueue]: string } = {
  identity: 'Personal de Perfil Alto (revisión de identidad)', duplicate: 'Personal de Perfil Alto (revisión de cuentas duplicadas)',
  recovery: 'Personal de Perfil Alto (recuperación de cuenta)', document: 'Personal de Perfil Alto (revisión de documentos)',
  correction: 'Personal de Perfil Alto (revisión de correcciones)', fraud: 'Personal de Perfil Alto (revisión de seguridad)',
};
export const ASSIGNMENT_IDLE_MS = 30 * 60_000;
export const DEFAULT_SLA_BUSINESS_DAYS = 2;

interface ItemRow {
  id: ReviewItemId; queue: ReviewQueue; subject_type: string; subject_id: Uuid; borrower_id: BorrowerId; priority: number; reason_codes: string[];
  status: ReviewItemView['status']; assigned_to: OrgUserId | null; first_reviewer_id: OrgUserId | null; first_decision: string | null;
  first_decided_at: Date | null; sla_due_at: Date | null; created_at: Date;
}
const ITEM_COLS = sql`id, queue, subject_type, subject_id, borrower_id, priority, reason_codes, status, assigned_to, first_reviewer_id, first_decision,
  first_decided_at, sla_due_at, created_at`;

export const toItemView = (r: ItemRow): ReviewItemView => ({
  id: r.id, queue: r.queue, subjectType: r.subject_type, subjectId: r.subject_id, borrowerId: r.borrower_id, priority: r.priority,
  reasonCodes: r.reason_codes, status: r.status,
  firstDecision: r.first_reviewer_id && r.first_decision && r.first_decided_at ? { reviewerId: r.first_reviewer_id, outcome: r.first_decision, at: r.first_decided_at } : null,
  slaDueAt: r.sla_due_at, createdAt: r.created_at,
});

export interface ReviewDeps {
  planes: () => PlaneRegistry;
  clock: PlatformClock;
  ids: { uuid(): Uuid };
  audit: AuditService;
  /** Bus bound to producer 'foundation' (review.resolved, fraud.*). */
  events: EventBus;
  reference: () => Pick<ReferenceDataService, 'addBusinessDays'>;
  handlers: () => readonly ReviewHandler[];
  context: () => { platform: PlatformServices; services: Services };
  log?: Logger;
}

export interface DecideResult { status: 'awaiting_second' | 'resolved' | 'reopened'; outcome: string | null }

export interface ReviewEngine {
  take(staff: OrgUserCtx, queue: ReviewQueue): Promise<ReviewItemView | null>;
  release(staff: OrgUserCtx, itemId: ReviewItemId): Promise<void>;
  render(c: Context<AppEnv>, staff: OrgUserCtx, itemId: ReviewItemId): Promise<View>;
  decide(staff: OrgUserCtx, itemId: ReviewItemId, input: { outcome: string; reasonCode?: string | null }): Promise<DecideResult>;
  /** Counts per queue the caller belongs to (no item data). */
  counts(staff: OrgUserCtx): Promise<readonly { queue: ReviewQueue; open: number; awaitingSecond: number; mine: number }[]>;
  handler(queue: ReviewQueue): ReviewHandler | undefined;
}

export interface PlatformReviewService extends ReviewService { engine: ReviewEngine }

const sysClaims = (job: string) => ({ request_id: `req_review_${job}`, job: `reviews.${job}` });
const notFound = (): never => { throw new AppError('not_found', 404, 'err.not_found'); };

export function createReviewService(d: ReviewDeps): PlatformReviewService {
  const db = (): Db => d.planes().webPlane().db;
  const handler = (q: ReviewQueue): ReviewHandler | undefined => d.handlers().find((h) => h.queue === q);
  const staffActor = (s: OrgUserCtx) => ({ type: 'staff' as const, id: s.orgUserId, orgId: s.orgId, label: s.displayLabel });
  const canReview = (s: OrgUserCtx): boolean => s.orgKind === 'platform' && s.can('review.decide');

  async function openIn(tx: Tx, input: Parameters<ReviewService['open']>[0]): Promise<ReviewItemId> {
    if (!REVIEW_QUEUES.includes(input.queue)) throw new AppError('validation.failed', 400, 'err.validation.failed');
    const id = d.ids.uuid() as ReviewItemId;
    const now = d.clock.now();
    const sla = d.reference().addBusinessDays(now, input.slaBusinessDays ?? DEFAULT_SLA_BUSINESS_DAYS);
    const ins = await tx.maybeOne<{ id: ReviewItemId }>(sql`INSERT INTO review_items (id, queue, subject_type, subject_id, borrower_id, priority, reason_codes,
        status, sla_due_at, created_at)
      VALUES (${id}, ${input.queue}, ${input.subjectType}, ${input.subjectId}, ${input.borrowerId}, ${input.priority}, ${[...input.reasonCodes]}::text[],
        'open', ${sla}, ${now})
      ON CONFLICT (queue, subject_type, subject_id) WHERE status <> 'resolved' DO NOTHING RETURNING id`);
    if (ins) return ins.id;
    const cur = await tx.one<{ id: ReviewItemId }>(sql`SELECT id FROM review_items WHERE queue = ${input.queue} AND subject_type = ${input.subjectType}
      AND subject_id = ${input.subjectId} AND status <> 'resolved'`);
    return cur.id;
  }

  async function resolve(staff: OrgUserCtx, row: ItemRow, outcome: string, reasonCode: string | null, second: boolean): Promise<void> {
    const h = handler(row.queue);
    if (!h) throw new AppError('internal', 500, 'err.internal', { reason: 'no_review_handler' });
    const now = d.clock.now();
    await db().withRole('app_system', sysClaims('resolve'), async (tx) => {
      const upd = second
        ? await tx.maybeOne<ItemRow>(sql`UPDATE review_items SET second_reviewer_id = ${staff.orgUserId}, second_decision = ${outcome}, second_decided_at = ${now},
              outcome = ${outcome}, status = 'resolved', resolved_at = ${now}, assigned_to = NULL
            WHERE id = ${row.id} AND status = 'awaiting_second' AND assigned_to = ${staff.orgUserId} AND first_reviewer_id = ${row.first_reviewer_id}
            RETURNING ${ITEM_COLS}`)
        : await tx.maybeOne<ItemRow>(sql`UPDATE review_items SET first_reviewer_id = ${staff.orgUserId}, first_decision = ${outcome}, first_decided_at = ${now},
              outcome = ${outcome}, status = 'resolved', resolved_at = ${now}, assigned_to = NULL
            WHERE id = ${row.id} AND status = 'assigned' AND assigned_to = ${staff.orgUserId} RETURNING ${ITEM_COLS}`);
      if (!upd) throw new AppError('conflict', 409, 'err.conflict');
      await tx.execute(sql`INSERT INTO review_actions (id, review_item_id, staff_id, action, decision, at)
        VALUES (${d.ids.uuid()}, ${row.id}, ${staff.orgUserId}, ${second ? 'decide_second' : 'decide_first'}, ${outcome}, ${now})`);
      await d.audit.append(tx, { action: 'review.decided', outcome: 'success', actor: staffActor(staff), subjectBorrowerId: row.borrower_id,
        resource: { type: 'review_item', id: row.id }, ...(reasonCode ? { reasonCode } : {}),
        details: { queue: row.queue, decision: outcome, step: second ? 'second' : 'first', resolved: true } });
      const reviewers = second && row.first_reviewer_id ? [row.first_reviewer_id, staff.orgUserId] : [staff.orgUserId];
      const ctx = d.context();
      await h.apply({ tx, item: toItemView(upd), outcome, reasonCode, reviewers, platform: ctx.platform, services: ctx.services });
      await d.events.emit(tx, 'review.resolved', { review_item_id: row.id, queue: row.queue, subject_type: row.subject_type, subject_id: row.subject_id,
        borrower_id: row.borrower_id, outcome });
    });
  }

  const engine: ReviewEngine = {
    handler,

    async take(staff, queue) {
      if (!canReview(staff) || !REVIEW_QUEUES.includes(queue)) throw new AppError('permission.denied', 403, 'err.permission.denied');
      const now = d.clock.now();
      const stale = new Date(now.getTime() - ASSIGNMENT_IDLE_MS);
      await db().withRole('app_system', sysClaims('release_stale'), (tx) => tx.execute(sql`UPDATE review_items
        SET assigned_to = NULL, assigned_at = NULL, status = CASE WHEN status = 'assigned' THEN 'open' ELSE status END
        WHERE queue = ${queue} AND assigned_to IS NOT NULL AND assigned_at < ${stale} AND status IN ('assigned', 'awaiting_second')`));
      return db().withRole('app_staff', staff.claims(), async (tx) => {
        const row = await tx.maybeOne<ItemRow>(sql`UPDATE review_items SET assigned_to = app_staff_id(), assigned_at = ${now},
            status = CASE WHEN status = 'open' THEN 'assigned' ELSE status END
          WHERE id = (SELECT i.id FROM review_items i
            WHERE i.queue = ${queue} AND i.status IN ('open', 'awaiting_second') AND i.assigned_to IS NULL
              AND i.queue = ANY (review_queues_for(app_claim('staff_roles')))
              AND i.first_reviewer_id IS DISTINCT FROM app_staff_id()
              AND NOT EXISTS (SELECT 1 FROM review_actions a WHERE a.review_item_id = i.id AND a.staff_id = app_staff_id()
                AND a.action IN ('decide_first', 'decide_second'))
            ORDER BY (i.status = 'awaiting_second') DESC, i.priority, i.created_at, i.id LIMIT 1 FOR UPDATE SKIP LOCKED)
          RETURNING ${ITEM_COLS}`);
        if (!row) return null;
        await tx.execute(sql`INSERT INTO review_actions (id, review_item_id, staff_id, action, at) VALUES (${d.ids.uuid()}, ${row.id}, ${staff.orgUserId}, 'take', ${now})`);
        await d.audit.append(tx, { action: 'review.taken', outcome: 'success', actor: staffActor(staff), subjectBorrowerId: row.borrower_id,
          resource: { type: 'review_item', id: row.id }, details: { queue } });
        return toItemView(row);
      });
    },

    async release(staff, itemId) {
      if (!canReview(staff)) throw new AppError('permission.denied', 403, 'err.permission.denied');
      const now = d.clock.now();
      await db().withRole('app_staff', staff.claims({ review_item_id: itemId }), async (tx) => {
        const row = await tx.maybeOne<ItemRow>(sql`SELECT ${ITEM_COLS} FROM review_items WHERE id = ${itemId} AND assigned_to = app_staff_id() FOR UPDATE`);
        if (!row) notFound();
        await tx.execute(sql`INSERT INTO review_actions (id, review_item_id, staff_id, action, at) VALUES (${d.ids.uuid()}, ${itemId}, ${staff.orgUserId}, 'release', ${now})`);
        await tx.execute(sql`UPDATE review_items SET assigned_to = NULL, assigned_at = NULL,
          status = CASE WHEN first_reviewer_id IS NULL THEN 'open' ELSE 'awaiting_second' END WHERE id = ${itemId}`);
      });
    },

    async render(c, staff, itemId) {
      if (!canReview(staff)) notFound();
      return db().withRole('app_staff', staff.claims({ review_item_id: itemId }), async (tx) => {
        const row = await tx.maybeOne<ItemRow>(sql`SELECT ${ITEM_COLS} FROM review_items WHERE id = ${itemId} AND assigned_to = app_staff_id()`);
        if (!row) return notFound();
        const h = handler(row.queue);
        if (!h) return notFound();
        await d.audit.recordDataAccess(tx, { action: 'staff.review.view', outcome: 'success',
          actor: { type: 'staff', id: staff.orgUserId, orgId: staff.orgId, label: QUEUE_LABEL_ES[row.queue] }, subjectBorrowerId: row.borrower_id,
          dataScopes: [...QUEUE_SCOPES[row.queue]], resource: { type: 'review_item', id: row.id }, visibleToBorrower: true, reasonCode: 'review' });
        const ctx = d.context();
        return h.render({ tx, item: toItemView(row), staff, step: row.status === 'awaiting_second' ? 'second' : 'first', platform: ctx.platform, services: ctx.services, c });
      });
    },

    async decide(staff, itemId, input) {
      if (!canReview(staff)) notFound();
      const row = await db().withRole('app_staff', staff.claims({ review_item_id: itemId }), (tx) => tx.maybeOne<ItemRow>(
        sql`SELECT ${ITEM_COLS} FROM review_items WHERE id = ${itemId} AND assigned_to = app_staff_id()`));
      if (!row || (row.status !== 'assigned' && row.status !== 'awaiting_second')) return notFound();
      const h = handler(row.queue);
      const def = h?.outcomes.find((o) => o.code === input.outcome);
      if (!h || !def) throw new AppError('validation.failed', 400, 'err.validation.failed');
      const reasonCode = input.reasonCode ?? null;
      if (def.reasonCodes?.length && (!reasonCode || !def.reasonCodes.includes(reasonCode))) throw new AppError('validation.failed', 400, 'err.validation.failed');
      const adverse = def.adverse || ADVERSE_OUTCOMES[row.queue].includes(input.outcome);
      const now = d.clock.now();
      if (row.status === 'assigned') {
        if (!adverse) { await resolve(staff, row, input.outcome, reasonCode, false); return { status: 'resolved', outcome: input.outcome }; }
        await db().withRole('app_staff', staff.claims({ review_item_id: itemId }), async (tx) => {
          await tx.execute(sql`INSERT INTO review_actions (id, review_item_id, staff_id, action, decision, at)
            VALUES (${d.ids.uuid()}, ${itemId}, ${staff.orgUserId}, 'decide_first', ${input.outcome}, ${now})`);
          const n = await tx.execute(sql`UPDATE review_items SET first_reviewer_id = app_staff_id(), first_decision = ${input.outcome}, first_decided_at = ${now},
              status = 'awaiting_second', assigned_to = NULL, assigned_at = NULL
            WHERE id = ${itemId} AND status = 'assigned' AND assigned_to = app_staff_id()`);
          if (n.rowCount !== 1) throw new AppError('conflict', 409, 'err.conflict');
          await d.audit.append(tx, { action: 'review.decided', outcome: 'success', actor: staffActor(staff), subjectBorrowerId: row.borrower_id,
            resource: { type: 'review_item', id: itemId }, ...(reasonCode ? { reasonCode } : {}),
            details: { queue: row.queue, decision: input.outcome, step: 'first', resolved: false } });
        });
        return { status: 'awaiting_second', outcome: null };
      }
      // second decision
      if (row.first_reviewer_id === staff.orgUserId) return notFound();
      if (input.outcome === row.first_decision) { await resolve(staff, row, input.outcome, reasonCode, true); return { status: 'resolved', outcome: input.outcome }; }
      await db().withRole('app_staff', staff.claims({ review_item_id: itemId }), async (tx) => {
        await tx.execute(sql`INSERT INTO review_actions (id, review_item_id, staff_id, action, decision, at)
          VALUES (${d.ids.uuid()}, ${itemId}, ${staff.orgUserId}, 'decide_second', ${input.outcome}, ${now})`);
        const n = await tx.execute(sql`UPDATE review_items SET status = 'open', priority = 1, assigned_to = NULL, assigned_at = NULL,
            reason_codes = CASE WHEN 'DISAGREEMENT' = ANY (reason_codes) THEN reason_codes ELSE reason_codes || ARRAY['DISAGREEMENT'] END,
            first_reviewer_id = NULL, first_decision = NULL, first_decided_at = NULL
          WHERE id = ${itemId} AND status = 'awaiting_second' AND assigned_to = app_staff_id()`);
        if (n.rowCount !== 1) throw new AppError('conflict', 409, 'err.conflict');
        await d.audit.append(tx, { action: 'review.decided', outcome: 'success', actor: staffActor(staff), subjectBorrowerId: row.borrower_id,
          resource: { type: 'review_item', id: itemId }, details: { queue: row.queue, decision: input.outcome, step: 'second', resolved: false } });
      });
      return { status: 'reopened', outcome: null };
    },

    async counts(staff) {
      if (!canReview(staff)) return [];
      return db().withRole('app_staff', staff.claims(), async (tx) => {
        const rows = await tx.query<{ queue: ReviewQueue; open: number; awaiting: number; mine: number }>(sql`SELECT queue,
            count(*) FILTER (WHERE status = 'open')::int AS open, count(*) FILTER (WHERE status = 'awaiting_second' AND assigned_to IS NULL)::int AS awaiting,
            count(*) FILTER (WHERE assigned_to = app_staff_id())::int AS mine
          FROM review_items WHERE status <> 'resolved' GROUP BY queue`);
        const mine = new Set<string>((await tx.query<{ q: string }>(sql`SELECT unnest(review_queues_for(app_claim('staff_roles'))) AS q`)).map((r) => r.q));
        return REVIEW_QUEUES.filter((q) => mine.has(q)).map((q) => {
          const r = rows.find((x) => x.queue === q);
          return { queue: q, open: r?.open ?? 0, awaitingSecond: r?.awaiting ?? 0, mine: r?.mine ?? 0 };
        });
      });
    },
  };

  return {
    engine,
    async open(input, tx) {
      if (tx) return openIn(tx, input);
      return db().withRole('app_system', sysClaims('open'), (t) => openIn(t, input));
    },
    async get(tx, id) {
      const row = await tx.maybeOne<ItemRow>(sql`SELECT ${ITEM_COLS} FROM review_items WHERE id = ${id}`);
      return row ? toItemView(row) : null;
    },
  };
}

// ── fraud flags (§15.5 fraud queue, §16.3-16.6) ───────────────────────────────────────────────────
const SEV_RANK = { low: 1, medium: 2, high: 3 } as const;
const EVIDENCE_VALUE = /^[A-Za-z0-9][A-Za-z0-9_.:/#-]{0,79}$/;

export function createFraudFlagService(d: { planes: () => PlaneRegistry; clock: PlatformClock; ids: { uuid(): Uuid }; events: EventBus; reviews: ReviewService; audit: AuditService }): FraudFlagService {
  const db = (): Db => d.planes().webPlane().db;

  async function raiseIn(tx: Tx, input: Parameters<FraudFlagService['raise']>[0]): Promise<{ flagId: Uuid; reviewItemId: ReviewItemId | null }> {
    for (const [k, v] of Object.entries(input.evidence)) {
      if (!/^[a-z][a-z0-9_]{0,40}$/.test(k) || (typeof v === 'string' && (!EVIDENCE_VALUE.test(v) || /\d{7,}/.test(v.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ''))))
        || (typeof v === 'number' && !Number.isSafeInteger(v))) {
        throw new AppError('validation.failed', 400, 'err.validation.failed', { reason: 'fraud_evidence' });
      }
    }
    const now = d.clock.now();
    const status = input.confirmed ? 'confirmed' : 'open';
    const effect: FraudEffect = input.effect ?? 'none';
    const existing = input.confirmed ? null : await tx.maybeOne<{ id: Uuid; severity: 'low' | 'medium' | 'high'; review_item_id: ReviewItemId | null }>(sql`
      SELECT id, severity, review_item_id FROM fraud_flags WHERE borrower_id = ${input.borrowerId} AND code = ${input.code} AND status = 'open'
      ORDER BY created_at DESC LIMIT 1 FOR UPDATE`);
    let flagId: Uuid;
    let reviewItemId: ReviewItemId | null = existing?.review_item_id ?? null;
    let severity = input.severity;
    if (existing) {
      flagId = existing.id;
      if (SEV_RANK[existing.severity] > SEV_RANK[severity]) severity = existing.severity;
      await tx.execute(sql`UPDATE fraud_flags SET severity = ${severity}, evidence = ${{ ...input.evidence }}::jsonb WHERE id = ${flagId}`);
    } else {
      flagId = d.ids.uuid();
      await tx.execute(sql`INSERT INTO fraud_flags (id, borrower_id, code, severity, evidence, status, effect, created_at, resolved_at)
        VALUES (${flagId}, ${input.borrowerId}, ${input.code}, ${severity}, ${{ ...input.evidence }}::jsonb, ${status}, ${effect}, ${now}, ${input.confirmed ? now : null})`);
      await d.events.emit(tx, 'fraud.flag_raised', { flag_id: flagId, borrower_id: input.borrowerId, code: input.code, severity });
      await d.audit.append(tx, { action: 'fraud.flag_raised', outcome: 'success', actor: { type: 'system' }, subjectBorrowerId: input.borrowerId,
        resource: { type: 'fraud_flag', id: flagId }, details: { code: input.code, severity, confirmed: Boolean(input.confirmed) } });
    }
    const wantsReview = input.openReview ?? SEV_RANK[severity] >= SEV_RANK.medium;
    if (!input.confirmed && wantsReview && !reviewItemId) {
      reviewItemId = await d.reviews.open({ queue: 'fraud', subjectType: 'fraud_flag', subjectId: flagId, borrowerId: input.borrowerId,
        priority: severity === 'high' ? 1 : severity === 'medium' ? 2 : 3, reasonCodes: [input.code] }, tx);
      await tx.execute(sql`UPDATE fraud_flags SET review_item_id = ${reviewItemId} WHERE id = ${flagId}`);
    }
    if (input.confirmed) {
      await d.events.emit(tx, 'fraud.flag_resolved', { flag_id: flagId, borrower_id: input.borrowerId, code: input.code, status: 'confirmed', effect });
    }
    return { flagId, reviewItemId };
  }

  return {
    async raise(input, tx) {
      if (tx) return raiseIn(tx, input);
      return db().withRole('app_system', { request_id: 'req_fraud_raise', job: 'fraud.raise' }, (t) => raiseIn(t, input));
    },
    async resolve(tx, flagId, input) {
      const r = await tx.maybeOne<{ borrower_id: BorrowerId; code: Parameters<FraudFlagService['raise']>[0]['code'] }>(sql`UPDATE fraud_flags
        SET status = ${input.status}, effect = ${input.status === 'dismissed' ? 'none' : input.effect}, resolved_at = ${d.clock.now()}
        WHERE id = ${flagId} AND status = 'open' RETURNING borrower_id, code`);
      if (!r) throw new AppError('conflict', 409, 'err.conflict');
      const effect: FraudEffect = input.status === 'dismissed' ? 'none' : input.effect;
      await d.events.emit(tx, 'fraud.flag_resolved', { flag_id: flagId, borrower_id: r.borrower_id, code: r.code, status: input.status, effect });
      await d.audit.append(tx, { action: 'fraud.flag_resolved', outcome: 'success', actor: { type: 'system' }, subjectBorrowerId: r.borrower_id,
        resource: { type: 'fraud_flag', id: flagId }, details: { status: input.status, effect, reviewers: input.reviewers.length } });
    },
  };
}
