// Borrower login pages (§6.1, §10.3): known device (accounts bound to this browser's device cookie → PIN) and new device
// (phone → code → PIN; the new device cools off 24 h before it can give consent). Signup and the KYC capture steps are
// not built in this MVP: /crear explains that the demo uses the synthetic personas.
import type { Context } from 'hono';
import { AppError } from '../../../contracts/errors.ts';
import type { AppEnv } from '../../../contracts/http.ts';
import type { ModuleContext, RouteBuilder } from '../../../contracts/module.ts';
import type { BorrowerId, Uuid } from '../../../contracts/primitives.ts';
import { ROUTES } from '../../../contracts/routes.ts';
import { readDeviceSecret, type PlatformBorrowerAuthService } from '../../../platform/auth/borrower/index.ts';
import { sql } from '../../../platform/db/sql.ts';
import { renderPage } from '../../../platform/http/views.tsx';
import { BUTTONS_ES, messageEs } from '../../../platform/i18n/es.ts';
import { Csrf, Field, LayoutBorrower, PinPad, StatusPage } from '../../../platform/ui/index.ts';
import { normalizePhoneBo, v } from '../../../platform/validation/index.ts';
import { COPY_ES } from '../copy.es.ts';

const T = COPY_ES.login;
const NEXT_RE = /^\/s\/[A-Za-z0-9/_-]{0,120}$/;
const HOME = ROUTES.web.sHome.path;

const nextOf = (c: Context<AppEnv>): string => {
  const n = c.req.query('next');
  return n && NEXT_RE.test(n) ? n : HOME;
};
const withNext = (path: string, next: string): string => (next === HOME ? path : `${path}?${new URLSearchParams({ next }).toString()}`);
const field = async (c: Context<AppEnv>, k: string): Promise<string> => {
  const b = await c.req.parseBody();
  const x = b[k];
  return typeof x === 'string' ? x.trim() : '';
};
const errorText = (e: unknown): string => {
  if (e instanceof AppError) return messageEs(e.userMessageKey);
  throw e;
};

interface BoundAccount { borrowerId: BorrowerId; hint: string }

const formSchema = { body: v.object({ telefono: v.optional(v.string({ max: 30 })), codigo: v.optional(v.string({ max: 10 })),
  pin: v.optional(v.string({ max: 10 })), borrower: v.optional(v.string({ max: 40 })), reenviar: v.optional(v.string({ max: 1 })) }) };
const querySchema = { query: v.object({ next: v.optional(v.string({ max: 130 })) }) };

export function loginRoutes(r: RouteBuilder, ctx: ModuleContext): void {
  const auth = ctx.platform.borrowerAuth as PlatformBorrowerAuthService;
  const plane = () => ctx.platform.planes.webPlane();

  /** Accounts bound to this browser's device cookie, with the masked last two digits of their phone. */
  async function boundAccounts(c: Context<AppEnv>): Promise<BoundAccount[]> {
    const secret = readDeviceSecret(c);
    if (!secret) return [];
    const hash = ctx.platform.crypto.bidx('device', secret);
    return plane().db.withRole('app_auth', { request_id: c.var.requestId }, async (tx) => {
      const rows = await tx.query<{ id: BorrowerId; phone_enc: Buffer }>(sql`SELECT b.id, b.phone_enc FROM borrower_devices d JOIN borrowers b ON b.id = d.borrower_id
        WHERE d.device_hash = ${hash} AND d.status <> 'revoked' AND d.revoked_at IS NULL AND b.status NOT IN ('deleted', 'locked') ORDER BY d.bound_at`);
      const out: BoundAccount[] = [];
      for (const row of rows) {
        const phone = await ctx.platform.crypto.open<string>(tx, { table: 'borrowers', column: 'phone_enc', rowId: row.id, owner: { borrowerId: row.id } }, row.phone_enc);
        out.push({ borrowerId: row.id, hint: `***${phone.slice(-2)}` });
      }
      return out;
    });
  }

  const loginPage = async (c: Context<AppEnv>, o: { error?: string; phoneError?: string; status?: number } = {}) => {
    const next = nextOf(c);
    const accounts = await boundAccounts(c);
    return renderPage(c, (
      <LayoutBorrower c={c} title={T.title} bare>
        <h1>{T.title}</h1>
        {o.error ? <p class="error" role="alert">{o.error}</p> : null}
        {accounts.map((a) => (
          <form method="post" action={withNext(ROUTES.web.loginPin.path, next)} class="card">
            <Csrf c={c} />
            <h2>{T.knownAs} {a.hint}</h2>
            <input type="hidden" name="borrower" value={a.borrowerId} />
            <PinPad label={T.pinLabel} autofocus={accounts.length === 1} />
            <button type="submit">{BUTTONS_ES.login}</button>
          </form>
        ))}
        <form method="post" action={withNext(ROUTES.web.login.path, next)} class={accounts.length ? 'card secondary' : 'card'}>
          <Csrf c={c} />
          {accounts.length ? <h2>{T.other}</h2> : null}
          <Field name="telefono" label={T.phoneLabel} type="tel" inputmode="tel" autocomplete="tel" maxlength={16} hint={T.phoneHint}
            error={o.phoneError ?? null} required />
          <button type="submit">{T.send}</button>
        </form>
        <p><a href={ROUTES.web.loginPause.path}>{COPY_ES.pause.title}</a></p>
      </LayoutBorrower>
    ), o.status ?? 200);
  };

  const codePage = (c: Context<AppEnv>, o: { error?: string; status?: number } = {}) => {
    const next = nextOf(c);
    return renderPage(c, (
      <LayoutBorrower c={c} title={T.codeTitle} bare>
        <h1>{T.codeTitle}</h1>
        <p>{T.codeSent}</p>
        <form method="post" action={withNext(ROUTES.web.loginCode.path, next)}>
          <Csrf c={c} />
          <Field name="codigo" label={T.codeLabel} inputmode="numeric" autocomplete="one-time-code" maxlength={6} pattern="[0-9]{6}" error={o.error ?? null} required />
          <button type="submit">{BUTTONS_ES.continue}</button>
        </form>
        <form method="post" action={withNext(ROUTES.web.loginCode.path, next)}>
          <Csrf c={c} />
          <input type="hidden" name="reenviar" value="1" />
          <button type="submit" class="secondary">{T.codeResend}</button>
        </form>
      </LayoutBorrower>
    ), o.status ?? 200);
  };

  const pinPage = (c: Context<AppEnv>, o: { error?: string; status?: number } = {}) => renderPage(c, (
    <LayoutBorrower c={c} title={T.pinTitle} bare>
      <h1>{T.pinTitle}</h1>
      <form method="post" action={withNext(ROUTES.web.loginPin.path, nextOf(c))}>
        <Csrf c={c} />
        <PinPad label={T.pinLabel} error={o.error ?? null} autofocus />
        <button type="submit">{BUTTONS_ES.login}</button>
      </form>
    </LayoutBorrower>
  ), o.status ?? 200);

  const expired = (c: Context<AppEnv>) => renderPage(c, (
    <LayoutBorrower c={c} title={T.title} bare>
      <StatusPage title={T.title} message={T.flowExpired} actionHref={withNext(ROUTES.web.login.path, nextOf(c))} actionLabel={BUTTONS_ES.back} />
    </LayoutBorrower>
  ), 410);

  /** A live new-device flow of this browser in one of `states`, or null. */
  async function flowIn(c: Context<AppEnv>, states: readonly string[]): Promise<{ flowId: Uuid; otpChallengeId: Uuid | null } | null> {
    const f = await auth.currentFlow(c);
    return f && f.kind === 'login_new_device' && states.includes(f.state) ? f : null;
  }

  // ── known device + start of the new-device flow ──────────────────────────────────────────────────
  r.get(ROUTES.web.login, { guard: 'pre_auth', schema: querySchema }, async (c) => (c.var.borrower ? c.redirect(nextOf(c), 303) : loginPage(c)));

  r.post(ROUTES.web.login, { guard: 'pre_auth', schema: { ...querySchema, ...formSchema } }, async (c) => {
    const phone = normalizePhoneBo(await field(c, 'telefono'));
    if (!phone) return loginPage(c, { phoneError: T.phoneInvalid, status: 400 });
    const { flowId } = await auth.flows.start(c, 'login_new_device', { phoneE164: phone });
    const sent = await auth.otp.send(c, { purpose: 'login_new_device', flowId });
    if ('refused' in sent) return loginPage(c, { error: T.codeRefused, status: 429 });
    return c.redirect(withNext(ROUTES.web.loginCode.path, nextOf(c)), 303);
  });

  // ── new device: code ─────────────────────────────────────────────────────────────────────────────
  r.get(ROUTES.web.loginCode, { guard: 'pre_auth', schema: querySchema }, async (c) => ((await flowIn(c, ['otp_sent'])) ? codePage(c) : expired(c)));

  r.post(ROUTES.web.loginCode, { guard: 'pre_auth', schema: { ...querySchema, ...formSchema } }, async (c) => {
    const f = await flowIn(c, ['otp_sent']);
    if (!f) return expired(c);
    if ((await field(c, 'reenviar')) === '1') {
      const sent = await auth.otp.send(c, { purpose: 'login_new_device', flowId: f.flowId });
      return 'refused' in sent ? codePage(c, { error: T.codeRefused, status: 429 }) : codePage(c);
    }
    if (!f.otpChallengeId) return expired(c);
    const ok = await auth.otp.verify(c, f.otpChallengeId, await field(c, 'codigo'));
    if (!ok.ok) {
      if (ok.reason === 'wrong') return codePage(c, { error: messageEs('err.auth.otp_invalid'), status: 400 });
      return codePage(c, { error: messageEs('err.auth.otp_expired'), status: 400 });
    }
    return c.redirect(withNext(ROUTES.web.loginPin.path, nextOf(c)), 303);
  });

  // ── PIN (known device or the end of the new-device flow) ─────────────────────────────────────────
  r.get(ROUTES.web.loginPin, { guard: 'pre_auth', schema: querySchema }, async (c) => ((await flowIn(c, ['otp_ok'])) ? pinPage(c) : c.redirect(withNext(ROUTES.web.login.path, nextOf(c)), 303)));

  r.post(ROUTES.web.loginPin, { guard: 'pre_auth', schema: { ...querySchema, ...formSchema } }, async (c) => {
    const pin = await field(c, 'pin');
    const borrower = await field(c, 'borrower');
    if (borrower) {
      const res = await auth.loginKnownDevice(c, { borrowerId: borrower as BorrowerId, pin });
      if (res.ok) return c.redirect(nextOf(c), 303);
      const key = res.reason === 'wrong_pin' ? 'err.auth.pin_invalid' : res.reason === 'locked' ? 'err.auth.locked' : res.reason === 'requires_recovery' ? 'err.auth.requires_recovery' : 'err.auth.passkey_invalid';
      return loginPage(c, { error: messageEs(key), status: 400 });
    }
    const f = await flowIn(c, ['otp_ok']);
    if (!f) return expired(c);
    try {
      await auth.flows.completeNewDeviceLogin(c, f.flowId, pin);
    } catch (e) {
      return pinPage(c, { error: errorText(e), status: 400 });
    }
    return c.redirect(nextOf(c), 303);
  });

  // ── signup (not in this MVP) and "Pausar todo" information ───────────────────────────────────────
  r.get(ROUTES.web.signup, { guard: 'public' }, async (c) => renderPage(c, (
    <LayoutBorrower c={c} title={COPY_ES.signup.title} bare>
      <StatusPage title={COPY_ES.signup.title} message={COPY_ES.signup.soon} actionHref={ROUTES.web.login.path} actionLabel={BUTTONS_ES.login} />
    </LayoutBorrower>
  )));

  r.get(ROUTES.web.loginPause, { guard: 'public' }, async (c) => renderPage(c, (
    <LayoutBorrower c={c} title={COPY_ES.pause.title} bare>
      <StatusPage title={COPY_ES.pause.title} message={COPY_ES.pause.body} actionHref={ROUTES.web.login.path} actionLabel={BUTTONS_ES.back} />
    </LayoutBorrower>
  )));
}
