// GET /p/clientes/:applicationId/informe.pdf (DESIGN §27.4): the credit memo. Authorization and logging as the applicant
// page (withApplicationConsent: role + branch + effective consent, else 404; the download is recorded as a data access
// BEFORE any read and the borrower sees it). The evidence page is read afterwards in the allowlisted system transaction;
// the PDF is generated on request, never stored, sent as an attachment with no-store and a sandbox CSP.
import type { ModuleContext, RouteBuilder } from '../../../contracts/module.ts';
import type { ApplicationId, BorrowerId, ConsentId, LenderId, Uuid } from '../../../contracts/primitives.ts';
import { ROUTES } from '../../../contracts/routes.ts';
import { sql } from '../../../platform/db/sql.ts';
import { validated } from '../../../platform/http/context.ts';
import { SANDBOX_CSP } from '../../../platform/security/csp.ts';
import { v } from '../../../platform/validation/index.ts';
import { analysisFor } from '../underwriting/index.ts';
import { readEvidence } from './evidence.ts';
import { renderMemo, type MemoData } from './render.ts';

export const MEMO_DOWNLOAD = 'lender.memo.download';

export function memoRoutes(r: RouteBuilder, ctx: ModuleContext): void {
  const p = ctx.platform;
  r.get(ROUTES.partner.applicantMemo, { guard: 'org', permission: 'portal.applicants.view', audit: 'data_access',
    schema: { params: v.object({ applicationId: v.uuid() }), query: v.object({ monto: v.optional(v.string({ max: 12 })), plazo: v.optional(v.string({ max: 3 })),
      tasa: v.optional(v.string({ max: 6 })) }) } }, async (c) => {
    const id = validated(c).params['applicationId'] as ApplicationId;
    const u = c.var.orgUser;
    const got = await p.lenderAccess.withApplicationConsent(c, id, async (a) => {
      await a.recordAccess(MEMO_DOWNLOAD, a.scopes);
      const sections = await a.readSections(a.scopes);
      const { analysis, policy, input } = await analysisFor(ctx, a, sections, c.req.query());
      const app = await a.tx.one<{ branch_id: Uuid | null }>(sql`SELECT branch_id FROM loan_applications WHERE id = ${a.applicationId}`);
      return { ids: { consentId: a.consentId as ConsentId, borrowerId: a.borrowerId as BorrowerId, lenderId: a.lenderId as LenderId }, applicationRef: a.applicationRef,
        analysis, policy, input, branchId: app.branch_id };
    });
    const evidence = await readEvidence(p, got.ids);
    let branchName: string | null = null;
    if (got.branchId) { try { branchName = p.reference.branch(got.branchId).name; } catch { branchName = null; } }
    const data: MemoData = {
      applicationRef: got.applicationRef, lenderName: p.reference.grantee(got.ids.lenderId).displayName, branchName,
      preparedBy: u?.displayLabel ?? 'Banco A', generatedAt: p.clock.now(),
      identity: got.input.identity, business: got.input.business ? { type: got.input.business.type, yearsOperating: got.input.business.yearsOperating, gremio: got.input.business.gremio } : null,
      household: got.input.household ? { size: got.input.household.size, housingMode: got.input.household.housingMode } : null,
      analysis: got.analysis, policy: got.policy, evidence,
    };
    const bytes = await renderMemo(data);
    return new Response(bytes, { status: 200, headers: {
      'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="credit-memo-${got.applicationRef}.pdf"`,
      'Content-Security-Policy': SANDBOX_CSP, 'Cache-Control': 'no-store',
    } });
  });
}
