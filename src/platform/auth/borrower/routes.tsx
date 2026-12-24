// Foundation borrower routes on the web listener: POST /salir (logout + "Olvidar este teléfono") and GET /r/:code
// (short link → login → target). /s/confirmar/:id is registered by stepUp.tsx, /_marcar-equipo by staffMarker.ts.
import type { Context } from 'hono';
import type { AppEnv } from '../../../contracts/http.ts';
import type { RouteBuilder } from '../../../contracts/module.ts';
import { ROUTES, href } from '../../../contracts/routes.ts';
import { sql } from '../../db/sql.ts';
import { COOKIES, clearCookie } from '../../http/cookies.ts';
import { FLOW_COOKIES, rotateFlow } from '../../http/flow.ts';
import { renderPage } from '../../http/views.tsx';
import { LayoutFor } from '../../ui/layouts.tsx';
import { BUTTONS, localized } from '../../i18n/index.ts';
import { v } from '../../validation/index.ts';
import { authClaims, systemClaims, type BorrowerAuthDeps } from './deps.ts';
import { deviceHashOf, readDeviceSecret } from './sessions.ts';

export const LOGOUT_COPY_ES = {
  done: 'Cerraste sesión. En este teléfono no queda ningún dato tuyo.',
  forgetHint: 'Si este teléfono es compartido, puedes olvidarlo. La próxima vez tendrás que entrar con un código.',
  forgotten: 'Olvidamos este teléfono. Para entrar otra vez te pediremos un código.',
  login: 'Entrar otra vez',
} as const;
const LOGOUT_COPY = localized(LOGOUT_COPY_ES, {
  done: 'You signed out. None of your data stays on this phone.',
  forgetHint: 'If this phone is shared, you can forget it. Next time you will sign in with a code.',
  forgotten: 'We forgot this phone. To sign in again we will ask for a code.',
  login: 'Sign in again',
});

/** Revokes every binding of this browser's device cookie (all borrowers on it) and their sessions and passkeys. */
export async function forgetDevice(d: BorrowerAuthDeps, c: Context<AppEnv>): Promise<number> {
  const secret = readDeviceSecret(c);
  if (!secret) return 0;
  const hash = deviceHashOf(d, secret);
  const now = d.clock.now();
  return d.plane().db.withRole('app_auth', authClaims(c), async (tx) => {
    const devs = await tx.query<{ id: string }>(sql`UPDATE borrower_devices SET status = 'revoked', revoked_at = ${now}, revoke_reason = 'forget_phone'
      WHERE device_hash = ${hash} AND (status <> 'revoked' OR revoked_at IS NULL) RETURNING id`);
    for (const dv of devs) {
      await tx.execute(sql`UPDATE borrower_sessions SET revoked_at = ${now}, revoke_reason = 'forget_phone' WHERE device_id = ${dv.id} AND revoked_at IS NULL`);
      await tx.execute(sql`UPDATE borrower_passkeys SET revoked_at = ${now} WHERE device_id = ${dv.id} AND revoked_at IS NULL`);
    }
    return devs.length;
  });
}

export function registerBorrowerRoutes(r: RouteBuilder, d: BorrowerAuthDeps): void {
  // POST /salir: session revoked, cookie cleared, Clear-Site-Data; optional "Olvidar este teléfono" (§6.1)
  r.post(ROUTES.web.logout, { guard: 'public', schema: { body: v.object({ olvidar: v.optional(v.literal('1')) }) } }, async (c) => {
    const body = (await c.req.parseBody()) as Record<string, string | undefined>;
    const forget = body.olvidar === '1';
    const b = c.var.borrower;
    const now = d.clock.now();
    if (b) {
      await d.plane().db.withRole('app_borrower', b.claims(), async (tx) => {
        await tx.execute(sql`UPDATE borrower_sessions SET revoked_at = ${now}, revoke_reason = 'logout' WHERE id = ${b.sessionId} AND revoked_at IS NULL`);
        await d.audit.append(tx, { action: 'auth.borrower.logout', outcome: 'success', actor: { type: 'borrower', id: b.borrowerId }, subjectBorrowerId: b.borrowerId,
          details: { forget_device: forget } });
      });
    }
    if (forget) {
      await forgetDevice(d, c);
      clearCookie(c, COOKIES.device);
    }
    clearCookie(c, COOKIES.borrowerSession);
    c.set('borrower', undefined);
    // a fresh pre-auth flow binds the CSRF token of the optional "Olvidar este teléfono" form
    rotateFlow(c, FLOW_COOKIES.web!, (x) => d.kms().hmac('session', x));
    const res = await renderPage(c, (
      <LayoutFor c={c} title={LOGOUT_COPY.done} bare>
        <h1>{forget ? LOGOUT_COPY.forgotten : LOGOUT_COPY.done}</h1>
        {forget ? null : (
          <form method="post" action={ROUTES.web.logout.path}>
            <input type="hidden" name="_csrf" value={c.var.csrfToken ?? ''} />
            <input type="hidden" name="olvidar" value="1" />
            <p>{LOGOUT_COPY.forgetHint}</p>
            <button type="submit" class="secondary">{BUTTONS.forgetPhone}</button>
          </form>
        )}
        <p><a href={ROUTES.web.login.path}>{LOGOUT_COPY.login}</a></p>
      </LayoutFor>
    ));
    res.headers.set('Clear-Site-Data', '"cache", "storage"');
    return res;
  });

  // GET /r/:code: a pointer to a login-protected page; opening it without the PIN reveals nothing (§17.6)
  r.get(ROUTES.web.shortLink, { guard: 'public' }, async (c) => {
    const code = (c.req.param('code') ?? '').toUpperCase();
    const now = d.clock.now();
    const link = /^[0-9A-HJKMNP-TV-Z]{8}$/.test(code)
      ? await d.plane().db.withRole('app_system', systemClaims(c, 'auth.short_link'), async (tx) => {
        const l = await tx.maybeOne<{ borrower_id: string | null; target_path: string; expires_at: Date }>(
          sql`SELECT borrower_id, target_path, expires_at FROM short_links WHERE code = ${code}`);
        if (!l || l.expires_at <= now) return null;
        await tx.execute(sql`UPDATE short_links SET use_count = use_count + 1, last_used_at = ${now} WHERE code = ${code}`);
        return l;
      })
      : null;
    if (!link) return c.redirect(ROUTES.web.login.path, 302);
    if (link.target_path.startsWith('/reclamos/')) return c.redirect(link.target_path, 302);
    const b = c.var.borrower;
    if (b && (!link.borrower_id || link.borrower_id === b.borrowerId)) return c.redirect(link.target_path, 302);
    return c.redirect(href(ROUTES.web.login, {}, { next: link.target_path }), 302);
  });
}
