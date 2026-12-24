// Step-up (§6.1, §7.10, NN-8): requireStepUp(action, params, summary) looks for a completed, unused, unexpired
// proof of THIS session + device bound to SHA-256(JCS({action, params})); without one it opens a challenge and
// redirects to /s/confirmar/:id, where the borrower enters the PIN (PinService, lockout ladder; only app_auth can
// write pin_verified_at) and then the OTP sent to the account phone, on the same screen. The proof is valid 10 min
// and single use (the consumer marks used_at; consent_append_grant does it itself). Staff-marked and cooling-off
// devices are refused before any challenge exists.
import type { Context, MiddlewareHandler } from 'hono';
import { AppError } from '../../../contracts/errors.ts';
import type { AppEnv, BorrowerCtx, StepUpProof } from '../../../contracts/http.ts';
import type { RouteBuilder } from '../../../contracts/module.ts';
import type { Tx } from '../../../contracts/platform.ts';
import type { Uuid } from '../../../contracts/primitives.ts';
import { ROUTES, href } from '../../../contracts/routes.ts';
import type { StepUpAction } from '../../../contracts/vocab.ts';
import { sha256 } from '../../crypto/hash.ts';
import { jcs } from '../../crypto/jcs.ts';
import { sql } from '../../db/sql.ts';
import { BUTTONS, localized, message as messageFor, storedText } from '../../i18n/index.ts';
import { StatusView, renderPage } from '../../http/views.tsx';
import { LayoutFor } from '../../ui/layouts.tsx';
import { v } from '../../validation/index.ts';
import { authClaims, type BorrowerAuthDeps } from './deps.ts';
import type { createOtp } from './otp.ts';
import type { createPinChecker } from './pin.ts';

export const STEP_UP_TTL_MS = 10 * 60_000;

/** SHA-256(JCS({action, params})) - the binding of a proof to exactly what the borrower confirms. */
export const stepUpActionHash = (action: StepUpAction, params: Record<string, unknown>): Buffer => sha256(jcs({ action, params }));

export const STEP_UP_COPY_ES = {
  title: 'Confirma que eres tú',
  pinLabel: 'Escribe tu PIN de 6 números',
  otpSent: 'Te enviamos un código por WhatsApp. Escríbelo aquí.',
  otpLabel: 'Código de 6 números',
  confirm: 'Confirmar',
  resend: 'Enviar otro código',
  expired: 'La confirmación venció. Empieza otra vez.',
  back: 'Volver',
} as const;
const STEP_UP_COPY = localized(STEP_UP_COPY_ES, {
  title: 'Confirm it is you',
  pinLabel: 'Type your 6-digit PIN',
  otpSent: 'We sent you a code by WhatsApp. Type it here.',
  otpLabel: '6-digit code',
  confirm: 'Confirm',
  resend: 'Send another code',
  expired: 'The confirmation expired. Start again.',
  back: 'Back',
});

interface ChallengeRow {
  id: Uuid; borrower_id: string; session_id: Uuid; device_id: Uuid; action: StepUpAction; action_hash: Buffer; summary_es: string; return_to: string;
  status: 'pending' | 'pin_ok' | 'completed' | 'failed' | 'expired'; otp_challenge_id: Uuid | null; expires_at: Date; created_at: Date;
}

/** Refusals shared by consent and step-up (§6.1): staff-marked device (A29) and cooling-off device. */
export function assertDeviceMayConfirm(d: BorrowerAuthDeps, b: BorrowerCtx, now: Date): void {
  if (b.device.staffMarked) {
    void d.alerts?.raise({ rule: 'A29', severity: 'high', dedupeKey: `staffdev:${b.deviceId}`, subject: { borrower_id: b.borrowerId, device_id: b.deviceId } }).catch(() => {});
    throw new AppError('consent.staff_device', 403, 'err.consent.staff_device');
  }
  if (b.device.consentCapableAt > now) throw new AppError('consent.device_cooling_off', 403, 'err.consent.device_cooling_off');
}

/** Marks a step-up proof used (consumers other than consent_append_grant), in the borrower's tx. */
export async function useStepUp(tx: Tx, proof: StepUpProof, at: Date): Promise<void> {
  const r = await tx.execute(sql`UPDATE step_up_challenges SET used_at = ${at} WHERE id = ${proof.id} AND status = 'completed' AND used_at IS NULL`);
  if (r.rowCount !== 1) throw new AppError('stepup.invalid', 403, 'err.stepup.invalid');
}

export function createStepUp(d: BorrowerAuthDeps, pin: ReturnType<typeof createPinChecker>, otp: ReturnType<typeof createOtp>) {
  function requireStepUp(action: StepUpAction, params: (c: Context<AppEnv>) => Promise<Record<string, unknown>>, summaryEs: (c: Context<AppEnv>) => Promise<string>): MiddlewareHandler<AppEnv> {
    return async (c, next) => {
      const b = c.var.borrower;
      if (!b) throw new AppError('auth.required', 401, 'err.auth.required');
      const now = d.clock.now();
      assertDeviceMayConfirm(d, b, now);
      const hash = stepUpActionHash(action, await params(c));
      const plane = d.plane();
      const found = await plane.db.withRole('app_borrower', b.claims(), (tx) => tx.maybeOne<{ id: Uuid; completed_at: Date; channel: 'whatsapp' | 'sms' | null }>(
        sql`SELECT s.id, s.completed_at, o.channel FROM step_up_challenges s LEFT JOIN otp_challenges o ON o.id = s.otp_challenge_id
          WHERE s.borrower_id = ${b.borrowerId} AND s.session_id = ${b.sessionId} AND s.device_id = ${b.deviceId} AND s.action = ${action}
            AND s.action_hash = ${hash} AND s.status = 'completed' AND s.used_at IS NULL AND s.expires_at > ${now}
          ORDER BY s.completed_at DESC LIMIT 1`));
      if (found) {
        c.set('stepUp', { id: found.id, action, actionHashHex: hash.toString('hex'), completedAt: found.completed_at, otpChannel: found.channel ?? 'whatsapp' });
        await next();
        return;
      }
      const returnTo = c.req.path;
      if (!/^\/s\/[A-Za-z0-9/_-]*$/.test(returnTo)) throw new AppError('stepup.invalid', 403, 'err.stepup.invalid');
      const id = d.ids.uuid();
      const summary = (await summaryEs(c)).slice(0, 300);
      await plane.db.withRole('app_borrower', b.claims(), (tx) => tx.execute(sql`INSERT INTO step_up_challenges (id, borrower_id, session_id, device_id, action,
          action_hash, summary_es, return_to, status, created_at, expires_at)
        VALUES (${id}, ${b.borrowerId}, ${b.sessionId}, ${b.deviceId}, ${action}, ${hash}, ${summary}, ${returnTo}, 'pending', ${now}, ${new Date(now.getTime() + STEP_UP_TTL_MS)})`));
      return c.redirect(href(ROUTES.web.stepUp, { challengeId: id }), 303);
    };
  }

  async function load(c: Context<AppEnv>, id: string): Promise<ChallengeRow> {
    const b = c.var.borrower as BorrowerCtx;
    const row = await d.plane().db.withRole('app_borrower', b.claims(), (tx) => tx.maybeOne<ChallengeRow>(sql`SELECT id, borrower_id, session_id, device_id, action,
        action_hash, summary_es, return_to, status, otp_challenge_id, expires_at, created_at
      FROM step_up_challenges WHERE id = ${id} AND session_id = ${b.sessionId} AND device_id = ${b.deviceId}`));
    if (!row) throw new AppError('not_found', 404, 'err.not_found');
    return row;
  }

  const page = (c: Context<AppEnv>, row: ChallengeRow, o: { error?: string; status?: number } = {}) => renderPage(c, (
    <LayoutFor c={c} title={STEP_UP_COPY.title} bare>
      <h1>{STEP_UP_COPY.title}</h1>
      <p class="step-up-summary">{storedText(row.summary_es)}</p>
      {o.error ? <p class="field-error" role="alert">{o.error}</p> : null}
      {row.status === 'pending' ? (
        <form method="post" action={href(ROUTES.web.stepUp, { challengeId: row.id })}>
          <input type="hidden" name="_csrf" value={c.var.csrfToken ?? ''} />
          <label for="pin">{STEP_UP_COPY.pinLabel}</label>
          <input id="pin" name="pin" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength={6} autocomplete="off" required />
          <button type="submit">{BUTTONS.confirmWithPin}</button>
        </form>
      ) : (
        <>
          <p>{STEP_UP_COPY.otpSent}</p>
          <form method="post" action={href(ROUTES.web.stepUp, { challengeId: row.id })}>
            <input type="hidden" name="_csrf" value={c.var.csrfToken ?? ''} />
            <label for="codigo">{STEP_UP_COPY.otpLabel}</label>
            <input id="codigo" name="codigo" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength={6} autocomplete="one-time-code" required />
            <button type="submit">{STEP_UP_COPY.confirm}</button>
          </form>
          <form method="post" action={href(ROUTES.web.stepUp, { challengeId: row.id })}>
            <input type="hidden" name="_csrf" value={c.var.csrfToken ?? ''} />
            <input type="hidden" name="reenviar" value="1" />
            <button type="submit" class="secondary">{STEP_UP_COPY.resend}</button>
          </form>
        </>
      )}
      <p><a href={row.return_to}>{STEP_UP_COPY.back}</a></p>
    </LayoutFor>
  ), o.status ?? 200);

  const ended = (c: Context<AppEnv>, row: ChallengeRow) => renderPage(c, (
    <LayoutFor c={c} title={STEP_UP_COPY.expired} bare>
      <StatusView message={STEP_UP_COPY.expired} homeHref={row.return_to} homeLabel={STEP_UP_COPY.back} />
    </LayoutFor>
  ), 410);

  async function audit(c: Context<AppEnv>, row: ChallengeRow, ok: boolean, reason?: string): Promise<void> {
    const b = c.var.borrower as BorrowerCtx;
    await d.plane().db.withRole('app_borrower', b.claims(), (tx) => d.audit.append(tx, {
      action: ok ? 'auth.borrower.stepup.completed' : 'auth.borrower.stepup.failed', outcome: ok ? 'success' : 'failure',
      actor: { type: 'borrower', id: b.borrowerId }, subjectBorrowerId: b.borrowerId,
      details: { step_up_id: row.id, step_up_action: row.action, ...(ok ? {} : { reason: reason ?? 'unknown' }) },
    }));
  }

  function register(r: RouteBuilder): void {
    const params = v.object({ challengeId: v.uuid() });
    r.get(ROUTES.web.stepUp, { guard: 'borrower', schema: { params } }, async (c) => {
      const row = await load(c, c.req.param('challengeId') as string);
      if (row.status === 'completed') return c.redirect(row.return_to, 303);
      if (row.status === 'failed' || row.status === 'expired' || row.expires_at <= d.clock.now()) return ended(c, row);
      return page(c, row);
    });
    r.post(ROUTES.web.stepUp, { guard: 'borrower', schema: { params, body: v.object({ pin: v.optional(v.string({ max: 12 })), codigo: v.optional(v.string({ max: 12 })), reenviar: v.optional(v.literal('1')) }) } }, async (c) => {
      const b = c.var.borrower as BorrowerCtx;
      const row = await load(c, c.req.param('challengeId') as string);
      const now = d.clock.now();
      if (row.status === 'completed') return c.redirect(row.return_to, 303);
      if (row.status === 'failed' || row.status === 'expired' || row.expires_at <= now) return ended(c, row);
      assertDeviceMayConfirm(d, b, now);
      const body = (await c.req.parseBody()) as Record<string, string | undefined>;
      const plane = d.plane();
      if (row.status === 'pending') {
        const devRow = await plane.db.withRole('app_auth', authClaims(c), (tx) => tx.maybeOne<{ device_hash: Buffer }>(sql`SELECT device_hash FROM borrower_devices WHERE id = ${b.deviceId}`));
        const res = await pin.check(c, { borrowerId: b.borrowerId, pin: body.pin ?? '', deviceHash: devRow?.device_hash ?? null });
        if (!res.ok) {
          await audit(c, row, false, res.reason);
          if (res.reason === 'wrong_pin') return page(c, row, { error: messageFor('err.auth.pin_invalid'), status: 400 });
          throw new AppError(res.reason === 'locked' ? 'auth.locked' : 'auth.requires_recovery', 403, res.reason === 'locked' ? 'err.auth.locked' : 'err.auth.requires_recovery');
        }
        await plane.db.withRole('app_auth', authClaims(c), (tx) => tx.execute(sql`UPDATE step_up_challenges SET status = 'pin_ok', pin_verified_at = ${d.clock.now()}
          WHERE id = ${row.id} AND status = 'pending'`));
        const sent = await otp.send(c, { purpose: 'step_up', borrowerId: b.borrowerId, stepUpId: row.id });
        if ('refused' in sent) throw new AppError('auth.otp_rate_limited', 429, 'err.auth.otp_rate_limited');
        await plane.db.withRole('app_borrower', b.claims(), (tx) => tx.execute(sql`UPDATE step_up_challenges SET otp_challenge_id = ${sent.challengeId} WHERE id = ${row.id}`));
        return page(c, { ...row, status: 'pin_ok', otp_challenge_id: sent.challengeId });
      }
      // pin_ok: resend or verify the OTP
      if (body.reenviar === '1') {
        const sent = await otp.send(c, { purpose: 'step_up', borrowerId: b.borrowerId, stepUpId: row.id });
        if ('refused' in sent) return page(c, row, { error: messageFor('err.auth.otp_rate_limited'), status: 429 });
        await plane.db.withRole('app_borrower', b.claims(), (tx) => tx.execute(sql`UPDATE step_up_challenges SET otp_challenge_id = ${sent.challengeId} WHERE id = ${row.id}`));
        return page(c, { ...row, otp_challenge_id: sent.challengeId });
      }
      if (!row.otp_challenge_id) return ended(c, row);
      const vr = await otp.verify(c, row.otp_challenge_id, body.codigo ?? '');
      if (!vr.ok) {
        if (vr.reason === 'wrong') return page(c, row, { error: messageFor('err.auth.otp_invalid'), status: 400 });
        await plane.db.withRole('app_borrower', b.claims(), (tx) => tx.execute(sql`UPDATE step_up_challenges SET status = 'failed' WHERE id = ${row.id}`));
        await audit(c, row, false, vr.reason);
        return ended(c, row);
      }
      await plane.db.withRole('app_borrower', b.claims(), async (tx) => {
        await tx.execute(sql`UPDATE step_up_challenges SET status = 'completed', completed_at = ${d.clock.now()} WHERE id = ${row.id} AND status = 'pin_ok'`);
      });
      await audit(c, row, true);
      return c.redirect(row.return_to, 303);
    });
  }

  return { requireStepUp, register };
}
