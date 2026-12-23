// Consent seed (DESIGN §27.2): Mario and Pedro have already shared their profile with Banco A, so the lender inbox has
// applicants besides Juana (who shares live in the demo). Each grant runs the same states as the real flow, on the
// persona's first (consent-capable) device: a session (app_auth), a step-up challenge (app_borrower) that passes the PIN
// step (app_auth writes pin_verified_at) and the code step (app_borrower), then grantDraft → consent_append_grant.
// Synthetic personas only; no PIN or code is typed here. Idempotent: a persona with any consent to Banco A is skipped.
import { randomBytes } from 'node:crypto';
import type { SeedContext } from '../../contracts/module.ts';
import { PERSONAS, type BorrowerPersonaKey } from '../../contracts/personas.ts';
import type { BorrowerId, Uuid } from '../../contracts/primitives.ts';
import { sql } from '../../platform/db/sql.ts';
import { BANCOA, createDraft, grantDraft, loadDraft, paramsOf } from './drafts.ts';
import { draftHash } from './ledger.ts';

export const SEEDED_SHARERS: readonly BorrowerPersonaKey[] = ['mario', 'pedro'];

async function shareAsPersona(ctx: SeedContext, k: BorrowerPersonaKey): Promise<void> {
  const p = ctx.platform;
  const borrowerId = PERSONAS.borrowers[k].id as BorrowerId;
  const now = ctx.clock.now();
  const dev = await ctx.system((tx) => tx.maybeOne<{ id: Uuid }>(sql`SELECT id FROM borrower_devices WHERE borrower_id = ${borrowerId} AND first_device
    AND revoked_at IS NULL AND consent_capable_at <= ${now}`));
  if (!dev) return;
  const sessionId = p.ids.uuid();
  await ctx.plane.db.withRole('app_auth', { request_id: `req_seed_consent_${k}` }, (tx) => tx.execute(sql`INSERT INTO borrower_sessions (id, borrower_id, device_id,
      token_hash, auth_method, created_at, last_seen_at, idle_expires_at, absolute_expires_at, ua_family)
    VALUES (${sessionId}, ${borrowerId}, ${dev.id}, ${p.crypto.sha256(randomBytes(32))}, 'otp+pin', ${now}, ${now}, ${new Date(now.getTime() + 15 * 60_000)},
      ${new Date(now.getTime() + 12 * 3_600_000)}, 'chrome-android')`));                // nobody holds the token; it idles out in 15 min
  const stepUpId = p.ids.uuid();
  await ctx.asBorrower(k, async (tx, b) => {
    const d = await createDraft(tx, p, b);
    // the defaults: required items, plus the optional ones that are on (business, Banco A debts when available)
    if (d.draft_hash.toString('hex') !== draftHash(paramsOf(d)).toString('hex')) throw new Error('consent seed: draft hash mismatch');
    await tx.execute(sql`UPDATE consent_drafts SET status = 'step_up', rendered_at = ${now} WHERE id = ${d.id}`);
    await tx.execute(sql`INSERT INTO step_up_challenges (id, borrower_id, session_id, device_id, action, action_hash, summary_es, return_to, status, created_at, expires_at)
      VALUES (${stepUpId}, ${borrowerId}, ${b.sessionId}, ${b.deviceId}, 'consent.grant', ${d.draft_hash}, 'Compartir tus datos con Banco A por 30 días',
        ${`/s/compartir/revisar/${d.id}`}, 'pending', ${now}, ${new Date(now.getTime() + 10 * 60_000)})`);
    return d.id;
  }).then(async (draftId) => {
    await ctx.plane.db.withRole('app_auth', { request_id: `req_seed_consent_${k}` }, (tx) => tx.execute(sql`UPDATE step_up_challenges SET status = 'pin_ok',
      pin_verified_at = ${now} WHERE id = ${stepUpId}`));
    const b = await ctx.asBorrower(k, async (tx, bc) => {
      await tx.execute(sql`UPDATE step_up_challenges SET status = 'completed', otp_challenge_id = ${p.ids.uuid()}, completed_at = ${now} WHERE id = ${stepUpId}`);
      return bc;
    });
    await ctx.plane.db.withRole('app_borrower', b.claims({ step_up_id: stepUpId }), async (tx) => {
      const d = await loadDraft(tx, draftId);
      if (!d) throw new Error('consent seed: draft missing');
      await grantDraft(tx, p, b, d, { id: stepUpId, actionHashHex: d.draft_hash.toString('hex'), otpChannel: 'whatsapp' }, { notify: false });
    });
  });
}

export async function seedConsent(ctx: SeedContext): Promise<void> {
  for (const k of SEEDED_SHARERS) {
    const borrowerId = PERSONAS.borrowers[k].id;
    const have = await ctx.system((tx) => tx.maybeOne(sql`SELECT 1 AS x FROM consent_state WHERE borrower_id = ${borrowerId} AND lender_id = ${BANCOA}`));
    if (have) continue;
    await shareAsPersona(ctx, k);
  }
}
