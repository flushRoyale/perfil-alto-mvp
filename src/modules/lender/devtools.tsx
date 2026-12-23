// Dev-only portal sign-in (owner decision 2026-12-23, recorded deviation): devtools (127.0.0.1, LAUNCH_MODE=dev only)
// opens a partner session for a seeded Banco A persona WITHOUT a passkey, so the demo can be recorded without enrolling
// Touch ID. It activates the invited persona row if needed, inserts an org_sessions row exactly as createOrgSession does
// and sets the partner session cookie (cookies are not port-isolated on localhost). Refused outside dev; audited.
import { randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { AppError } from '../../contracts/errors.ts';
import type { AppEnv } from '../../contracts/http.ts';
import type { ModuleContext, RouteBuilder } from '../../contracts/module.ts';
import { PERSONAS } from '../../contracts/personas.ts';
import { ROUTES, type RouteDef } from '../../contracts/routes.ts';
import { uaFamily } from '../../platform/auth/borrower/deps.ts';
import { ORG_ABSOLUTE_MS, ORG_IDLE_MS } from '../../platform/auth/org/index.tsx';
import { sha256 } from '../../platform/crypto/index.ts';
import { sql } from '../../platform/db/sql.ts';
import { COOKIES, writeCookie } from '../../platform/http/cookies.ts';
import { validated } from '../../platform/http/context.ts';
import { renderPage } from '../../platform/http/views.tsx';
import { Csrf, LayoutFor } from '../../platform/ui/index.ts';
import { v } from '../../platform/validation/index.ts';
import { COPY_ES } from './copy.es.ts';

export const DEV_SIGN_IN: RouteDef = { app: 'devtools', path: '/m/lender/entrar', owner: 'lender' };
export const DEV_SIGN_IN_ACTION = 'lender.dev_sign_in';
const PERSONAS_ALLOWED = ['ana', 'raul'] as const;

export function lenderDevtools(r: RouteBuilder, ctx: ModuleContext): void {
  const p = ctx.platform;
  const devOnly = () => { if (p.config.launchMode !== 'dev') throw new AppError('not_found', 404, 'err.not_found'); };

  r.get(DEV_SIGN_IN, { guard: 'public' }, async (c) => {
    devOnly();
    return renderPage(c, (
      <LayoutFor c={c} title={COPY_ES.dev.title}>
        <h1>{COPY_ES.dev.title}</h1>
        <p class="hint">{COPY_ES.dev.note}</p>
        {PERSONAS_ALLOWED.map((k) => (
          <form method="post" action={DEV_SIGN_IN.path}>
            <Csrf c={c} />
            <input type="hidden" name="persona" value={k} />
            <button type="submit">{COPY_ES.dev.as} {PERSONAS.orgUsers[k].label} ({PERSONAS.orgUsers[k].roles.join(', ')})</button>
          </form>
        ))}
      </LayoutFor>
    ));
  });

  r.post(DEV_SIGN_IN, { guard: 'public', schema: { body: v.object({ persona: v.enumOf(PERSONAS_ALLOWED) }) } }, async (c: Context<AppEnv>) => {
    devOnly();
    const k = (validated<{ persona: (typeof PERSONAS_ALLOWED)[number] }>(c).body).persona;
    const user = PERSONAS.orgUsers[k];
    const now = p.clock.now();
    const token = randomBytes(32).toString('base64url');
    await p.control.db.withRole('ctl_system', { request_id: c.var.requestId, job: 'lender.dev_sign_in' }, async (tx) => {
      await tx.execute(sql`UPDATE org_users SET status = 'active', full_name = coalesce(full_name, ${user.label}), mfa_enrolled_at = coalesce(mfa_enrolled_at, ${now})
        WHERE id = ${user.id} AND status = 'invited'`);
      const active = await tx.maybeOne(sql`SELECT 1 AS x FROM org_users WHERE id = ${user.id} AND status = 'active'`);
      if (!active) throw new AppError('not_found', 404, 'err.not_found');
      await tx.execute(sql`INSERT INTO org_sessions (id, org_user_id, app, token_hash, created_at, last_seen_at, idle_expires_at, absolute_expires_at, ua_family, fresh_assertion_at)
        VALUES (${p.ids.uuid()}, ${user.id}, 'partner', ${sha256(token)}, ${now}, ${now}, ${new Date(now.getTime() + ORG_IDLE_MS.partner)},
          ${new Date(now.getTime() + ORG_ABSOLUTE_MS)}, ${uaFamily(c.req.header('user-agent'))}, ${now})`);
      await p.audit.append(tx, { action: DEV_SIGN_IN_ACTION, outcome: 'success', actor: { type: 'system' }, resource: { type: 'org_user', id: user.id }, details: { app: 'partner' } });
    });
    writeCookie(c, COOKIES.partnerSession, token, { sameSite: 'Strict' });
    // a page, not a redirect: the CSP form-action 'self' also applies to the redirect after a form POST, and the
    // portal is another origin (port), so the browser would block a 303 there
    const to = `${p.config.partnerOrigin}${ROUTES.partner.home.path}`;
    return renderPage(c, (
      <LayoutFor c={c} title={COPY_ES.dev.title} refreshTo={to}>
        <h1>{COPY_ES.dev.opened}</h1>
        <p><a class="button" href={to}>{COPY_ES.dev.go}</a></p>
      </LayoutFor>
    ));
  });
}

