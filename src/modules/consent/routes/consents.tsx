// Mis permisos (§10.7, §7.11): list, detail with receipts, revoke with the PIN only (≤ 3 taps: home card "Cancelar" →
// PIN → "Sí, cancelar"; allowed on cooling-off devices: a safety action is never harder), and the receipt page.
import type { Context } from 'hono';
import { AppError } from '../../../contracts/errors.ts';
import type { AppEnv, BorrowerCtx } from '../../../contracts/http.ts';
import type { ModuleContext, RouteBuilder } from '../../../contracts/module.ts';
import type { Tx } from '../../../contracts/platform.ts';
import type { ConsentId, Uuid } from '../../../contracts/primitives.ts';
import { ROUTES, href } from '../../../contracts/routes.ts';
import { SCOPES, type ConsentStatus, type ScopeToken } from '../../../contracts/vocab.ts';
import { sql } from '../../../platform/db/sql.ts';
import { validated } from '../../../platform/http/context.ts';
import { renderPage } from '../../../platform/http/views.tsx';
import { formatDateEs, formatDateTimeEs } from '../../../platform/i18n/es.ts';
import { Card, Csrf, LayoutBorrower, PinPad, StatusPage } from '../../../platform/ui/index.ts';
import { v } from '../../../platform/validation/index.ts';
import { COPY_ES } from '../copy.es.ts';
import { afterLedger, appendRecord, endRecord, grantedRecordOf, issueReceipt } from '../ledger.ts';

const C = COPY_ES.consents;
const R = COPY_ES.revoke;

export function consentRoutes(r: RouteBuilder, ctx: ModuleContext): void {
  const p = ctx.platform;
  const asBorrower = <X,>(b: BorrowerCtx, fn: (tx: Tx) => Promise<X>, extra: { pin_proof_id?: Uuid } = {}) => p.planes.webPlane().db.withRole('app_borrower', b.claims(extra), fn);
  const borrowerOf = (c: Context<AppEnv>): BorrowerCtx => c.var.borrower as BorrowerCtx;
  const idSchema = { params: v.object({ id: v.uuid() }) };

  r.get(ROUTES.web.consents, { guard: 'borrower' }, async (c) => {
    const b = borrowerOf(c);
    const list = await asBorrower(b, (tx) => ctx.services.consent.listForBorrower(tx, b.borrowerId));
    const active = list.filter((x) => x.status === 'active');
    const ended = list.filter((x) => x.status !== 'active');
    return renderPage(c, (
      <LayoutBorrower c={c} title={C.title}>
        <h1>{C.title}</h1>
        <h2>{C.active}</h2>
        {active.length === 0 ? <p>{C.none}</p> : (
          <ul class="list">{active.map((x) => (
            <li><a href={href(ROUTES.web.consent, { id: x.consentId })}>{x.lenderDisplayName}</a> · {C.canSee} {formatDateEs(x.expiresAt)}{' '}
              <a class="button secondary" href={href(ROUTES.web.consentRevoke, { id: x.consentId })}>{C.cancel}</a></li>
          ))}</ul>
        )}
        {active.length === 0 ? <p><a class="button" href={ROUTES.web.share.path}>{C.share}</a></p> : null}
        {ended.length ? <><h2>{C.endedTitle}</h2><ul class="list">{ended.map((x) => (
          <li><a href={href(ROUTES.web.consent, { id: x.consentId })}>{x.lenderDisplayName}</a> · {C.status[x.status]} {x.endedAt ? `· ${formatDateEs(x.endedAt)}` : ''}</li>
        ))}</ul></> : null}
        <p><a href={ROUTES.web.accessLog.path}>{C.accessLog}</a></p>
      </LayoutBorrower>
    ));
  });

  r.get(ROUTES.web.consent, { guard: 'borrower', schema: idSchema }, async (c) => {
    const b = borrowerOf(c);
    const id = validated(c).params['id'] as ConsentId;
    const data = await asBorrower(b, async (tx) => {
      const s = await tx.maybeOne<{ lender_id: string; status: ConsentStatus; scope_tokens: ScopeToken[]; granted_at: Date; expires_at: Date; ended_at: Date | null;
        application_ref: string | null }>(sql`SELECT lender_id, status, scope_tokens, granted_at, expires_at, ended_at, application_ref FROM consent_state
        WHERE consent_id = ${id} AND borrower_id = ${b.borrowerId} AND parent_consent_id IS NULL`);
      if (!s) return null;
      const receipts = await tx.query<{ receipt_code: string; event_type: keyof typeof COPY_ES.receipt.events; created_at: Date }>(sql`
        SELECT receipt_code, event_type, created_at FROM consent_receipts WHERE consent_id = ${id} ORDER BY ledger_seq`);
      return { s, receipts };
    });
    if (!data) throw new AppError('not_found', 404, 'err.not_found');
    const { s, receipts } = data;
    const active = s.status === 'active' && s.expires_at > p.clock.now();
    const name = p.reference.grantee(s.lender_id as never).displayName;
    return renderPage(c, (
      <LayoutBorrower c={c} title={C.detailTitle}>
        <h1>{C.detailTitle}: {name}</h1>
        {c.req.query('cancelado') === '1' ? <p class="notice" role="status">{R.done}</p> : null}
        <p>{C.status[active ? 'active' : s.status === 'active' ? 'expired' : s.status]} · {s.application_ref}</p>
        <h2>{C.data}</h2>
        <ul>{s.scope_tokens.map((t) => <li>{SCOPES[t].labelEs}</li>)}</ul>
        <p>{C.granted} {formatDateEs(s.granted_at)} · {active ? `${C.expires} ${formatDateEs(s.expires_at)}` : s.ended_at ? `${C.ended} ${formatDateEs(s.ended_at)}` : ''}</p>
        {active ? <p><a class="button" href={href(ROUTES.web.consentRevoke, { id })}>{C.cancel}</a></p> : null}
        <h2>{C.receipts}</h2>
        <ul>{receipts.map((x) => <li><a href={href(ROUTES.web.receipt, { code: x.receipt_code })}>{x.receipt_code}</a> · {COPY_ES.receipt.events[x.event_type]} · {formatDateTimeEs(x.created_at)}</li>)}</ul>
        <p><a href={ROUTES.web.accessLog.path}>{C.accessLog}</a> · <a href={ROUTES.web.consents.path}>{C.title}</a></p>
      </LayoutBorrower>
    ));
  });

  // ── revoke (PIN only) ───────────────────────────────────────────────────────────────────────────
  const revokePage = async (c: Context<AppEnv>, id: ConsentId, o: { error?: string; status?: number } = {}) => {
    const b = borrowerOf(c);
    const s = await asBorrower(b, (tx) => tx.maybeOne<{ lender_id: string; status: string; expires_at: Date }>(sql`SELECT lender_id, status, expires_at FROM consent_state
      WHERE consent_id = ${id} AND borrower_id = ${b.borrowerId} AND parent_consent_id IS NULL`));
    if (!s) throw new AppError('not_found', 404, 'err.not_found');
    if (s.status !== 'active') {
      return renderPage(c, <LayoutBorrower c={c} title={R.title}><StatusPage title={R.title} message={R.notActive} actionHref={href(ROUTES.web.consent, { id })} actionLabel={R.no} /></LayoutBorrower>);
    }
    const name = p.reference.grantee(s.lender_id as never).displayName;
    return renderPage(c, (
      <LayoutBorrower c={c} title={R.title} bare>
        <h1>{R.question} {name}?</h1>
        <p>{R.effect}</p>
        <form method="post" action={href(ROUTES.web.consentRevoke, { id })}>
          <Csrf c={c} />
          <PinPad label={R.pin} error={o.error ?? null} autofocus />
          <button type="submit" class="danger">{R.yes}</button>
        </form>
        <p><a href={href(ROUTES.web.consent, { id })}>{R.no}</a></p>
      </LayoutBorrower>
    ), o.status ?? 200);
  };

  r.get(ROUTES.web.consentRevoke, { guard: 'borrower', schema: idSchema }, async (c) => revokePage(c, validated(c).params['id'] as ConsentId));

  r.post(ROUTES.web.consentRevoke, { guard: 'borrower', schema: { ...idSchema, body: v.object({ pin: v.string({ min: 1, max: 10 }) }) } }, async (c) => {
    const b = borrowerOf(c);
    const id = validated(c).params['id'] as ConsentId;
    const pin = (validated<{ pin: string }>(c).body).pin;
    const proof = await p.borrowerAuth.pin.verify(c, { pin, purpose: 'consent.revoke' });          // outside any transaction (Argon2)
    if (!proof.ok) return revokePage(c, id, { error: proof.reason === 'wrong_pin' ? R.attempts : R.locked, status: 400 });
    const done = await asBorrower(b, async (tx) => {
      const s = await tx.maybeOne<{ status: string }>(sql`SELECT status FROM consent_state WHERE consent_id = ${id} AND borrower_id = ${b.borrowerId}`);
      const granted = await grantedRecordOf(tx, id);
      if (!s || s.status !== 'active' || !granted) return false;
      const rec = endRecord(granted, { recordId: p.ids.uuid(), eventType: 'revoked', reason: 'borrower_request', actor: { type: 'borrower', id: b.borrowerId },
        confirmation: { method: 'pin' }, occurredAt: p.clock.now() });
      const { seq, recordHashHex } = await appendRecord(tx, p, 'consent_append_revoke', rec);
      const code = await issueReceipt(tx, p, { consentId: id, seq, recordHashHex, eventType: 'revoked', borrowerId: b.borrowerId });
      await afterLedger(tx, p, rec, code, { notify: true });
      return true;
    }, { pin_proof_id: proof.pinProofId });
    if (!done) return revokePage(c, id);
    return c.redirect(`${href(ROUTES.web.consent, { id })}?cancelado=1`, 303);
  });

  // ── receipt ────────────────────────────────────────────────────────────────────────────────────
  r.get(ROUTES.web.receipt, { guard: 'borrower', schema: { params: v.object({ code: v.crockford(8) }) } }, async (c) => {
    const b = borrowerOf(c);
    const code = validated(c).params['code'] as string;
    const row = await asBorrower(b, (tx) => tx.maybeOne<{ consent_id: ConsentId; ledger_seq: number; event_type: keyof typeof COPY_ES.receipt.events; created_at: Date;
      key_id: string; payload_canonical: Buffer }>(sql`SELECT consent_id, ledger_seq, event_type, created_at, key_id, payload_canonical FROM consent_receipts
      WHERE receipt_code = ${code} AND borrower_id = ${b.borrowerId}`));
    if (!row) throw new AppError('not_found', 404, 'err.not_found');
    const payload = JSON.parse(row.payload_canonical.toString('utf8')) as { record_hash: string };
    const T = COPY_ES.receipt;
    return renderPage(c, (
      <LayoutBorrower c={c} title={T.title}>
        <h1>{T.title} {code}</h1>
        <Card title={T.events[row.event_type]}>
          <dl>
            <dt>{T.when}</dt><dd>{formatDateTimeEs(row.created_at)}</dd>
            <dt>{T.seq}</dt><dd>{String(row.ledger_seq)}</dd>
            <dt>{T.integrity}</dt><dd><code>{payload.record_hash.slice(0, 16)}</code></dd>
            <dt>{T.signed}</dt><dd><code>{row.key_id}</code></dd>
          </dl>
        </Card>
        <p><a href={href(ROUTES.web.consent, { id: row.consent_id })}>{COPY_ES.consents.detailTitle}</a></p>
      </LayoutBorrower>
    ));
  });
}
