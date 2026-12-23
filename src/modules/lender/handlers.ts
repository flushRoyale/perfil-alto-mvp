// Event handler lender.open_application (§9.1, DESIGN §27.2): a granted outbound loan_evaluation consent opens the
// loan application in the lender's inbox (idempotent by lender + application ref). Borrower-initiated applications
// have no branch of their own: the MVP routes them to the pilot branch (Agencia 16 de Julio), a recorded deviation.
import type { EventHandlerDef } from '../../contracts/module.ts';
import { PERSONAS } from '../../contracts/personas.ts';
import type { Uuid } from '../../contracts/primitives.ts';
import { sql } from '../../platform/db/sql.ts';

export const PILOT_BRANCH_ID = PERSONAS.orgs.bancoa.branches['16JUL'].id;

export const openApplication: EventHandlerDef<'consent.granted'> = {
  id: 'lender.open_application',
  event: 'consent.granted',
  async handle(ev, ctx) {
    const pl = ev.payload;
    if (pl.direction !== 'outbound' || pl.purpose_code !== 'loan_evaluation' || pl.parent_consent_id || !pl.application_ref) return;
    const id = ctx.platform.ids.uuid();
    const r = await ctx.tx.execute(sql`INSERT INTO loan_applications (id, lender_id, branch_id, application_ref, borrower_id, consent_id, origin, status, opened_at)
      VALUES (${id}, ${pl.lender_id}, ${pl.lender_id === PERSONAS.orgs.bancoa.id ? PILOT_BRANCH_ID : null}, ${pl.application_ref}, ${pl.borrower_id}, ${pl.consent_id},
        ${pl.request_id ? 'assisted' : 'borrower_initiated'}, 'open', ${ctx.now})
      ON CONFLICT (lender_id, application_ref) DO NOTHING`);
    if (r.rowCount === 1) {
      await ctx.platform.events.emit(ctx.tx, 'lender.application_opened', { application_id: id as Uuid, consent_id: pl.consent_id, borrower_id: pl.borrower_id, lender_id: pl.lender_id });
    }
  },
};
