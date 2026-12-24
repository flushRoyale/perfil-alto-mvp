// Lender portal (§9.1, §9.4): the inbox (/p/inicio) and the applicant page (/p/clientes/:applicationId). The inbox
// shows no personal data (reference, dates, status): the borrower's data is read only on the applicant page, through
// withApplicationConsent (E3: role + branch + effective consent, else 404), which records ONE access event with all
// scopes shown BEFORE the reads (the borrower sees it in "Quién vio mis datos"). Each profile block is rendered by the
// module that owns its scope (renderPortal of the scoped-data provider).
import type { Context } from 'hono';
import type { AppEnv, OrgUserCtx } from '../../../contracts/http.ts';
import type { ModuleContext, RouteBuilder, ScopedDataProvider, ScopedSection } from '../../../contracts/module.ts';
import type { ApplicationAccessCtx } from '../../../contracts/platform.ts';
import type { ApplicationId, Uuid } from '../../../contracts/primitives.ts';
import { ROUTES, href } from '../../../contracts/routes.ts';
import type { ApplicationStatus, ScopeType } from '../../../contracts/vocab.ts';
import { sql } from '../../../platform/db/sql.ts';
import { validated } from '../../../platform/http/context.ts';
import { renderPage } from '../../../platform/http/views.tsx';
import { formatDateEs } from '../../../platform/i18n/es.ts';
import { LayoutPartner } from '../../../platform/ui/index.ts';
import { v } from '../../../platform/validation/index.ts';
import { COPY_ES } from '../copy.es.ts';

const H = COPY_ES.home;
const A = COPY_ES.applicant;
export const APPLICANT_VIEW = 'lender.portal.applicant.view';
const SECTION_ORDER: readonly ScopeType[] = ['identity', 'business', 'income', 'obligations', 'essentials'];

/** The provider of a scope type, looked up lazily in the registry (a module never imports another module's code). */
export async function providerFor(type: ScopeType): Promise<ScopedDataProvider | undefined> {
  const { MODULE_MANIFESTS } = await import('../../registry.ts');
  for (const m of MODULE_MANIFESTS) for (const p of m.scopedDataProviders ?? []) if (p.scopeType === type) return p;
  return undefined;
}

export async function renderSections(sections: readonly ScopedSection[]) {
  const sorted = [...sections].sort((a, b) => SECTION_ORDER.indexOf(a.scopeType) - SECTION_ORDER.indexOf(b.scopeType));
  const out = [];
  for (const s of sorted) {
    const p = await providerFor(s.scopeType);
    if (p) out.push(p.renderPortal(s));
  }
  return out;
}

/** Hook for the applicant page body after the profile blocks (the underwriting dashboard plugs in here). */
export type ApplicantExtra = (c: Context<AppEnv>, a: ApplicationAccessCtx, sections: readonly ScopedSection[]) => Promise<unknown>;

export function portalRoutes(r: RouteBuilder, ctx: ModuleContext, extra?: ApplicantExtra): void {
  const p = ctx.platform;
  const userOf = (c: Context<AppEnv>): OrgUserCtx => c.var.orgUser as OrgUserCtx;

  r.get(ROUTES.partner.home, { guard: 'org', permission: 'portal.applicants.view' }, async (c) => {
    const u = userOf(c);
    const branchOnly = u.roles.includes('loan_officer') && !u.roles.includes('risk_manager');
    const rows = await p.planes.webPlane().db.withRole('app_lender', u.claims(), (tx) => tx.query<{ id: ApplicationId; application_ref: string; branch_id: Uuid | null;
      status: ApplicationStatus; opened_at: Date; consent_status: string; expires_at: Date }>(sql`
      SELECT a.id, a.application_ref, a.branch_id, a.status, a.opened_at, s.status AS consent_status, s.expires_at
      FROM loan_applications a JOIN consent_state s ON s.consent_id = a.consent_id
      WHERE a.lender_id = app_lender_id() ${branchOnly ? sql`AND a.branch_id = ${u.branchId}` : sql.empty}
      ORDER BY a.opened_at DESC LIMIT 100`));
    const now = p.clock.now();
    return renderPage(c, (
      <LayoutPartner c={c} title={H.title}>
        <h1>{H.title}</h1>
        <p>{H.intro}</p>
        {rows.length === 0 ? <p>{H.none}</p> : (
          <table class="table inbox">
            <thead><tr><th>{H.ref}</th><th>{H.opened}</th><th>{H.permission}</th><th>{H.status}</th><th></th></tr></thead>
            <tbody>{rows.map((x) => {
              const effective = x.consent_status === 'active' && x.expires_at > now;
              return (
                <tr><td>{x.application_ref}</td><td>{formatDateEs(x.opened_at)}</td>
                  <td>{effective ? `${H.active} ${formatDateEs(x.expires_at)}` : H.ended}</td><td>{H.statuses[x.status]}</td>
                  <td>{effective ? <a class="button" href={href(ROUTES.partner.applicant, { applicationId: x.id })}>{H.open}</a> : null}</td></tr>
              );
            })}</tbody>
          </table>
        )}
        <p class="hint">{H.privacy}</p>
      </LayoutPartner>
    ));
  });

  r.get(ROUTES.partner.applicant, { guard: 'org', permission: 'portal.applicants.view', audit: 'data_access',
    schema: { params: v.object({ applicationId: v.uuid() }), query: v.object({ monto: v.optional(v.string({ max: 12 })), plazo: v.optional(v.string({ max: 3 })),
      tasa: v.optional(v.string({ max: 6 })) }) } }, async (c) => {
    const id = validated(c).params['applicationId'] as ApplicationId;
    return p.lenderAccess.withApplicationConsent(c, id, async (a) => {
      await a.recordAccess(APPLICANT_VIEW, a.scopes);
      const sections = await a.readSections(a.scopes);
      const app = await a.tx.one<{ branch_id: Uuid | null; origin: keyof typeof A.origins; first_viewed_at: Date | null }>(sql`SELECT branch_id, origin, first_viewed_at
        FROM loan_applications WHERE id = ${a.applicationId}`);
      if (!app.first_viewed_at) await a.tx.execute(sql`UPDATE loan_applications SET first_viewed_at = ${p.clock.now()} WHERE id = ${a.applicationId}`);
      let branch = '';
      if (app.branch_id) { try { branch = p.reference.branch(app.branch_id).name; } catch { branch = ''; } }
      const blocks = await renderSections(sections);
      const more = extra ? await extra(c, a, sections) : null;
      return renderPage(c, (
        <LayoutPartner c={c} title={`${A.title} ${a.applicationRef}`}>
          <h1>{A.title} {a.applicationRef}</h1>
          <p>{branch ? `${branch} · ` : ''}{A.until} {formatDateEs(a.consentExpiresAt)} · {A.origin}: {A.origins[app.origin]}</p>
          <p class="hint">{A.logged}</p>
          <div class="sections">{blocks}</div>
          {more as never}
          <p><a href={ROUTES.partner.home.path}>{A.back}</a></p>
        </LayoutPartner>
      ));
    });
  });
}
