// Navigation pre-wired to the route constants (§2.3 item 3): modules link to each other only through ROUTES, so the
// nav works before every page exists (Phase C turns unserved constants into a boot failure).
import type { OrgUserCtx } from '../../contracts/http.ts';
import { ROUTES, type RouteDef } from '../../contracts/routes.ts';
import type { Permission } from '../../contracts/vocab.ts';

export interface NavItem { route: RouteDef; labelEs: string; permission?: Permission }

export const PUBLIC_NAV: readonly NavItem[] = [
  { route: ROUTES.web.home, labelEs: 'Inicio' },
  { route: ROUTES.web.howItWorks, labelEs: 'Cómo funciona' },
  { route: ROUTES.web.security, labelEs: 'Seguridad' },
  { route: ROUTES.web.help, labelEs: 'Ayuda' },
  { route: ROUTES.web.login, labelEs: 'Entrar' },
];

export const BORROWER_NAV: readonly NavItem[] = [
  { route: ROUTES.web.sHome, labelEs: 'Inicio' },
  { route: ROUTES.web.profile, labelEs: 'Mi perfil' },
  { route: ROUTES.web.share, labelEs: 'Compartir' },
  { route: ROUTES.web.myData, labelEs: 'Mis datos' },
  { route: ROUTES.web.notices, labelEs: 'Avisos' },
];

export const PARTNER_NAV: readonly NavItem[] = [
  { route: ROUTES.partner.home, labelEs: 'Inicio', permission: 'portal.applicants.view' },
  { route: ROUTES.partner.search, labelEs: 'Buscar cliente', permission: 'portal.applicants.view' },
  { route: ROUTES.partner.requestNew, labelEs: 'Nueva solicitud', permission: 'portal.requests.create' },
  { route: ROUTES.partner.dashboard, labelEs: 'Panel', permission: 'portal.dashboard.view' },
  { route: ROUTES.partner.repayments, labelEs: 'Reportes de pago', permission: 'portal.repayments.upload' },
  { route: ROUTES.partner.adminUsers, labelEs: 'Usuarios', permission: 'portal.users.manage' },
  { route: ROUTES.partner.adminAccessReview, labelEs: 'Revisión de accesos', permission: 'portal.access_review' },
  { route: ROUTES.partner.promoterHome, labelEs: 'Inicio', permission: 'promoter.tickets' },
  { route: ROUTES.partner.promoterTickets, labelEs: 'Fichas', permission: 'promoter.tickets' },
  { route: ROUTES.partner.promoterDays, labelEs: 'Jornadas', permission: 'promoter.tickets' },
];

export const CONSOLE_NAV: readonly NavItem[] = [
  { route: ROUTES.console.home, labelEs: 'Inicio' },
  { route: ROUTES.console.reviews, labelEs: 'Revisiones', permission: 'review.take' },
  { route: ROUTES.console.support, labelEs: 'Soporte', permission: 'support.case.open' },
  { route: ROUTES.console.complaints, labelEs: 'Reclamos', permission: 'complaints.manage' },
  { route: ROUTES.console.recovery, labelEs: 'Recuperación', permission: 'recovery.attest' },
  { route: ROUTES.console.emergency, labelEs: 'Emergencia', permission: 'emergency.request' },
  { route: ROUTES.console.alerts, labelEs: 'Alertas', permission: 'alerts.read' },
  { route: ROUTES.console.audit, labelEs: 'Auditoría', permission: 'audit.read' },
  { route: ROUTES.console.incidents, labelEs: 'Incidentes', permission: 'incidents.manage' },
  { route: ROUTES.console.findings, labelEs: 'Hallazgos', permission: 'findings.manage' },
  { route: ROUTES.console.accessReviews, labelEs: 'Revisión de accesos', permission: 'access_review.run' },
  { route: ROUTES.console.users, labelEs: 'Usuarios', permission: 'users.manage' },
  { route: ROUTES.console.lenders, labelEs: 'Entidades', permission: 'lenders.manage' },
  { route: ROUTES.console.changes, labelEs: 'Cambios', permission: 'settings.request' },
  { route: ROUTES.console.gates, labelEs: 'Compuertas', permission: 'gates.evidence.add' },
  { route: ROUTES.console.metrics, labelEs: 'Métricas', permission: 'metrics.view' },
  { route: ROUTES.console.system, labelEs: 'Sistema', permission: 'system.view' },
];

/** Items an org user may see (permission-filtered; the route guard still decides). */
export function navFor(items: readonly NavItem[], u: Pick<OrgUserCtx, 'can'> | null): NavItem[] {
  return items.filter((i) => !i.permission || (u !== null && u.can(i.permission)));
}
