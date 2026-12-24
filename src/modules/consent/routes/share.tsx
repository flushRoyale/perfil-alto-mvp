// Share with Banco A (§10.6, §7.2, F4), borrower-initiated (assisted requests are postponed):
//   GET  /s/compartir                  → reuses the open draft or creates one (new application ref PA-YYYY-NNNNNN) → review
//   GET  /s/compartir/revisar/:draftId → the consent screen (what, for what, how long, the text version); after the
//                                        step-up the same page shows the final button
//   POST /s/compartir/revisar/:draftId → accion=guardar (optional boxes, new draft hash) | no (declined) |
//                                        confirmar (consent-capable device → step-up PIN + code → ledger grant + receipt)
//   GET  /s/compartir/listo/:code      → "Listo" + receipt
import type { Context, MiddlewareHandler } from 'hono';
import { AppError } from '../../../contracts/errors.ts';
import type { AppEnv, BorrowerCtx } from '../../../contracts/http.ts';
import type { ModuleContext, RouteBuilder } from '../../../contracts/module.ts';
import type { Tx } from '../../../contracts/platform.ts';
import type { ConsentId, LenderId, Uuid } from '../../../contracts/primitives.ts';
import { ROUTES, href } from '../../../contracts/routes.ts';
import type { OutboundScope, ScopeTier } from '../../../contracts/vocab.ts';
import { requireConsentCapableDevice, requireStepUp } from '../../../platform/auth/guards.ts';
import { sql } from '../../../platform/db/sql.ts';
import { validated } from '../../../platform/http/context.ts';
import { renderPage } from '../../../platform/http/views.tsx';
import { formatDate, formatTime, scopeLabel } from '../../../platform/i18n/index.ts';
import { Csrf, LayoutBorrower, StatusPage, TierBadge } from '../../../platform/ui/index.ts';
import { v } from '../../../platform/validation/index.ts';
import { COPY } from '../copy.ts';
import { COPY_ES } from '../copy.es.ts';
import { BANCOA, createDraft, grantDraft, liveDraft as liveDraftAt, loadDraft, paramsOf, type DraftRow } from '../drafts.ts';
import { TEXT_KIND, draftHash } from '../ledger.ts';

const T = COPY.share;
/** Optional boxes the borrower can toggle, by form field name. */
const OPTIONAL_FIELDS: Readonly<Record<string, OutboundScope>> = {
  s_business: 'business:self_reported', s_obligations_verified: 'obligations:verified', s_income_doc: 'income:self_reported',
};
const fieldOf = (s: OutboundScope): string | undefined => Object.entries(OPTIONAL_FIELDS).find(([, x]) => x === s)?.[0];

export function shareRoutes(r: RouteBuilder, ctx: ModuleContext): void {
  const p = ctx.platform;
  const asBorrower = <X,>(b: BorrowerCtx, fn: (tx: Tx) => Promise<X>, extra: { step_up_id?: Uuid } = {}) => p.planes.webPlane().db.withRole('app_borrower', b.claims(extra), fn);
  const borrowerOf = (c: Context<AppEnv>): BorrowerCtx => c.var.borrower as BorrowerCtx;

  const liveDraft = (d: DraftRow | null): d is DraftRow => liveDraftAt(d, p.clock.now());

  async function activeConsentWith(tx: Tx, b: BorrowerCtx, lenderId: LenderId): Promise<ConsentId | null> {
    const r = await tx.maybeOne<{ consent_id: ConsentId }>(sql`SELECT consent_id FROM consent_state WHERE borrower_id = ${b.borrowerId} AND lender_id = ${lenderId}
      AND purpose_code = 'loan_evaluation' AND status = 'active' AND expires_at > app_now() LIMIT 1`);
    return r?.consent_id ?? null;
  }

  const status = (c: Context<AppEnv>, title: string, message: string, actionHref: string, actionLabel: string, code = 200) => renderPage(c, (
    <LayoutBorrower c={c} title={title}><StatusPage title={title} message={message} actionHref={actionHref} actionLabel={actionLabel} /></LayoutBorrower>
  ), code);

  // ── start ──────────────────────────────────────────────────────────────────────────────────────
  r.get(ROUTES.web.share, { guard: 'borrower' }, async (c) => {
    const b = borrowerOf(c);
    if (b.kycStatus !== 'verified' || b.status !== 'active') return status(c, T.title, T.notActive, ROUTES.web.sHome.path, COPY.done.home, 403);
    const out = await asBorrower(b, async (tx) => {
      const active = await activeConsentWith(tx, b, BANCOA);
      if (active) return { active };
      const open = await tx.maybeOne<{ id: Uuid }>(sql`SELECT id FROM consent_drafts WHERE borrower_id = ${b.borrowerId} AND lender_id = ${BANCOA}
        AND status IN ('open', 'step_up') AND expires_at > app_now() ORDER BY created_at DESC LIMIT 1`);
      if (open) return { draftId: open.id };
      const d = await createDraft(tx, p, b);
      const id = d.id;
      return { draftId: id };
    });
    if ('active' in out && out.active) return c.redirect(href(ROUTES.web.consent, { id: out.active }), 303);
    return c.redirect(href(ROUTES.web.shareReview, { draftId: (out as { draftId: string }).draftId }), 303);
  });

  // ── review ─────────────────────────────────────────────────────────────────────────────────────
  const reviewSchema = { params: v.object({ draftId: v.uuid() }) };
  r.get(ROUTES.web.shareReview, { guard: 'borrower', schema: reviewSchema }, async (c) => {
    const b = borrowerOf(c);
    const { draftId } = validated(c).params as { draftId: string };
    const now = p.clock.now();
    const data = await asBorrower(b, async (tx) => {
      const d = await loadDraft(tx, draftId);
      if (!liveDraft(d)) return null;
      if (!d.rendered_at) await tx.execute(sql`UPDATE consent_drafts SET rendered_at = ${now} WHERE id = ${d.id}`);
      const proof = await tx.maybeOne<{ id: Uuid }>(sql`SELECT id FROM step_up_challenges WHERE session_id = ${b.sessionId} AND device_id = ${b.deviceId}
        AND action = 'consent.grant' AND action_hash = ${d.draft_hash} AND status = 'completed' AND used_at IS NULL AND expires_at > ${now} LIMIT 1`);
      return { d, confirmed: !!proof };
    });
    if (!data) return status(c, T.title, T.expired, ROUTES.web.share.path, T.again, 410);
    const { d, confirmed } = data;
    const grantee = p.reference.grantee(d.lender_id);
    const text = p.legal.current(TEXT_KIND);
    const blocked = b.device.staffMarked ? T.staff : b.consentHoldUntil && b.consentHoldUntil > now ? T.hold
      : b.device.consentCapableAt > now ? `${T.cooling} ${formatDate(b.device.consentCapableAt)} ${T.coolingAt} ${formatTime(b.device.consentCapableAt)}.` : null;
    const action = href(ROUTES.web.shareReview, { draftId: d.id });
    return renderPage(c, (
      <LayoutBorrower c={c} title={T.title}>
        <h1>{T.with} {grantee.displayName}</h1>
        <form method="post" action={action}>
          <Csrf c={c} />
          <h2>{T.what}</h2>
          <div class="scopes">{[...d.items].sort((x, y) => Number(y.available) - Number(x.available)).map((i) => {
            const f = fieldOf(i.scope);
            const tier = i.scope.split(':')[1] as ScopeTier;
            const badge = <><TierBadge tier={tier} /> <small>({i.required ? T.required : T.optional})</small></>;
            if (!i.available) return <p class="hint scope unavailable">– {scopeLabel(i.scope)}. {T.notAvailable}</p>;
            return (
              <div class="scope">
                {!i.required && f ? (
                  <label for={f}><input type="checkbox" id={f} name={f} value="1" {...(i.selected ? { checked: true } : {})} /> {scopeLabel(i.scope)} {badge}</label>
                ) : <p><strong>✓ {scopeLabel(i.scope)}</strong> {badge}</p>}
                {i.scope === 'business:self_reported' ? <p class="hint">{T.businessDetail}</p> : null}
              </div>
            );
          })}</div>
          {d.items.some((i) => !i.required && i.available) && !confirmed ? <p class="hint">{T.whatHint}</p> : null}
          <h2>{T.purpose}</h2><p>{T.purposeText} {d.application_ref}</p>
          <h2>{T.duration}</h2><p>{T.durationText}</p>
          <p>{T.cancelAnytime}</p>
          <p><strong>{T.noPressure}</strong></p>
          <details><summary>{T.readText}</summary><p class="hint">{T.draftNote}</p><pre class="legal">{text.bodyMd}</pre></details>
          <p class="hint">{T.textVersion} {text.version}</p>
          {blocked ? <p class="error" role="alert">{blocked}</p> : confirmed ? (
            <><p>{T.confirmedStep}</p><button type="submit" name="accion" value="confirmar">{T.confirmFinal}</button></>
          ) : (
            <>
              {d.items.some((i) => !i.required && i.available) ? <button type="submit" name="accion" value="guardar" class="secondary">{T.save}</button> : null}
              <button type="submit" name="accion" value="confirmar">{T.confirm}</button>
            </>
          )}
          <button type="submit" name="accion" value="no" class="link">{T.decline}</button>
        </form>
      </LayoutBorrower>
    ));
  });

  const postSchema = { params: v.object({ draftId: v.uuid() }), body: v.object({ accion: v.enumOf(['guardar', 'confirmar', 'no'] as const),
    s_business: v.optional(v.literal('1')), s_obligations_verified: v.optional(v.literal('1')), s_income_doc: v.optional(v.literal('1')) }) };

  /** guardar / no (and confirmar with changed boxes): handled here, without a step-up. */
  const beforeConfirm: MiddlewareHandler<AppEnv> = async (c, next) => {
    const b = borrowerOf(c);
    const { params, body } = validated<{ accion: 'guardar' | 'confirmar' | 'no' } & Record<string, string | undefined>>(c);
    const draftId = params['draftId'] as string;
    const res = await asBorrower(b, async (tx) => {
      const d = await loadDraft(tx, draftId);
      if (!liveDraft(d)) return 'expired' as const;
      if (body.accion === 'no') {
        await tx.execute(sql`UPDATE consent_drafts SET status = 'declined' WHERE id = ${d.id}`);
        return 'declined' as const;
      }
      const items = d.items.map((i) => {
        const f = fieldOf(i.scope);
        return !i.required && i.available && f ? { ...i, selected: body[f] === '1' } : i;
      });
      const changed = items.some((i, k) => i.selected !== d.items[k]?.selected);
      // a confirm sent from the final screen (after the step-up) carries no boxes: keep the draft as confirmed
      if (body.accion === 'confirmar' && !Object.keys(OPTIONAL_FIELDS).some((f) => f in body) && d.status === 'step_up') return 'go' as const;
      if (changed) {
        const nd = { ...d, items };
        await tx.execute(sql`UPDATE consent_drafts SET items = ${JSON.stringify(items)}::jsonb, draft_hash = ${draftHash(paramsOf(nd))}, status = 'open' WHERE id = ${d.id}`);
        return 'changed' as const;
      }
      if (body.accion === 'guardar') return 'changed' as const;
      await tx.execute(sql`UPDATE consent_drafts SET status = 'step_up' WHERE id = ${d.id}`);
      return 'go' as const;
    });
    if (res === 'expired') return status(c, T.title, T.expired, ROUTES.web.share.path, T.again, 410);
    if (res === 'declined') return status(c, T.title, T.declined, ROUTES.web.sHome.path, COPY.done.home);
    if (res === 'changed') return c.redirect(href(ROUTES.web.shareReview, { draftId }), 303);
    await next();
    return undefined;
  };

  const stepUpParams = async (c: Context<AppEnv>): Promise<Record<string, unknown>> => {
    const b = borrowerOf(c);
    const d = await asBorrower(b, (tx) => loadDraft(tx, validated(c).params['draftId'] as string));
    if (!liveDraft(d)) throw new AppError('consent.draft_changed', 403, 'err.consent.draft_changed');
    return paramsOf(d) as unknown as Record<string, unknown>;
  };

  r.post(ROUTES.web.shareReview, { guard: 'borrower', schema: postSchema }, beforeConfirm, requireConsentCapableDevice(),
    // The summary is stored with the challenge and sent by WhatsApp, so it stays Spanish (shown in English by storedText).
    requireStepUp('consent.grant', stepUpParams, async () => COPY_ES.share.summary),
    async (c) => {
      const b = borrowerOf(c);
      const proof = c.var.stepUp;
      if (!proof) throw new AppError('consent.step_up_invalid', 403, 'err.consent.step_up_invalid');
      const draftId = validated(c).params['draftId'] as string;
      const code = await asBorrower(b, async (tx) => {
        const d = await loadDraft(tx, draftId);
        if (!liveDraft(d)) throw new AppError('consent.draft_changed', 403, 'err.consent.draft_changed');
        return (await grantDraft(tx, p, b, d, proof)).receiptCode;
      }, { step_up_id: proof.id });
      return c.redirect(href(ROUTES.web.shareDone, { receiptCode: code }), 303);
    });

  // ── done ───────────────────────────────────────────────────────────────────────────────────────
  r.get(ROUTES.web.shareDone, { guard: 'borrower', schema: { params: v.object({ receiptCode: v.crockford(8) }) } }, async (c) => {
    const b = borrowerOf(c);
    const code = validated(c).params['receiptCode'] as string;
    const row = await asBorrower(b, (tx) => tx.maybeOne<{ consent_id: ConsentId; lender_id: LenderId; expires_at: Date }>(sql`SELECT r.consent_id, s.lender_id, s.expires_at
      FROM consent_receipts r JOIN consent_state s ON s.consent_id = r.consent_id WHERE r.receipt_code = ${code} AND r.borrower_id = ${b.borrowerId}`));
    if (!row) throw new AppError('not_found', 404, 'err.not_found');
    const D = COPY.done;
    return renderPage(c, (
      <LayoutBorrower c={c} title={D.title}>
        <h1>{D.title}</h1>
        <p>{p.reference.grantee(row.lender_id).displayName} · {D.until} {formatDate(row.expires_at)}</p>
        <p>{D.receipt}: <a href={href(ROUTES.web.receipt, { code })}><strong>{code}</strong></a></p>
        <p>{D.cancelHint}</p>
        <p><a class="button" href={href(ROUTES.web.consent, { id: row.consent_id })}>{D.seeConsents}</a></p>
        <p><a href={ROUTES.web.sHome.path}>{D.home}</a></p>
      </LayoutBorrower>
    ));
  });
}
