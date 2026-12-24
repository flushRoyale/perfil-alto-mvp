// Navigation pre-wired to the route constants (§2.3 item 3): modules link to each other only through ROUTES, so the
// nav works before every page exists (Phase C turns unserved constants into a boot failure).
import type { OrgUserCtx } from '../../contracts/http.ts';
import { ROUTES, type RouteDef } from '../../contracts/routes.ts';
import type { Permission } from '../../contracts/vocab.ts';
import { pick } from '../i18n/lang.ts';

export interface NavItem { route: RouteDef; labelEs: string; labelEn: string; permission?: Permission }

/** The item's label in the request language. */
export const navLabel = (i: NavItem): string => pick(i.labelEs, i.labelEn);

export const PUBLIC_NAV: readonly NavItem[] = [
  { route: ROUTES.web.home, labelEs: 'Inicio', labelEn: 'Home' },
  { route: ROUTES.web.howItWorks, labelEs: 'Cómo funciona', labelEn: 'How it works' },
  { route: ROUTES.web.security, labelEs: 'Seguridad', labelEn: 'Security' },
  { route: ROUTES.web.help, labelEs: 'Ayuda', labelEn: 'Help' },
  { route: ROUTES.web.login, labelEs: 'Entrar', labelEn: 'Sign in' },
];

export const BORROWER_NAV: readonly NavItem[] = [
  { route: ROUTES.web.sHome, labelEs: 'Inicio', labelEn: 'Home' },
  { route: ROUTES.web.profile, labelEs: 'Mi perfil', labelEn: 'My profile' },
  { route: ROUTES.web.share, labelEs: 'Compartir', labelEn: 'Share' },
  { route: ROUTES.web.myData, labelEs: 'Mis datos', labelEn: 'My data' },
  { route: ROUTES.web.notices, labelEs: 'Avisos', labelEn: 'Notices' },
];

export const PARTNER_NAV: readonly NavItem[] = [
  { route: ROUTES.partner.home, labelEs: 'Inicio', labelEn: 'Home', permission: 'portal.applicants.view' },
  { route: ROUTES.partner.search, labelEs: 'Buscar cliente', labelEn: 'Find a client', permission: 'portal.applicants.view' },
  { route: ROUTES.partner.requestNew, labelEs: 'Nueva solicitud', labelEn: 'New request', permission: 'portal.requests.create' },
  { route: ROUTES.partner.dashboard, labelEs: 'Panel', labelEn: 'Portfolio', permission: 'portal.dashboard.view' },
  { route: ROUTES.partner.repayments, labelEs: 'Reportes de pago', labelEn: 'Repayment reports', permission: 'portal.repayments.upload' },
  { route: ROUTES.partner.adminUsers, labelEs: 'Usuarios', labelEn: 'Users', permission: 'portal.users.manage' },
  { route: ROUTES.partner.adminAccessReview, labelEs: 'Revisión de accesos', labelEn: 'Access review', permission: 'portal.access_review' },
  { route: ROUTES.partner.promoterHome, labelEs: 'Inicio', labelEn: 'Home', permission: 'promoter.tickets' },
  { route: ROUTES.partner.promoterTickets, labelEs: 'Fichas', labelEn: 'Tickets', permission: 'promoter.tickets' },
  { route: ROUTES.partner.promoterDays, labelEs: 'Jornadas', labelEn: 'Field days', permission: 'promoter.tickets' },
];

export const CONSOLE_NAV: readonly NavItem[] = [
  { route: ROUTES.console.home, labelEs: 'Inicio', labelEn: 'Home' },
  { route: ROUTES.console.reviews, labelEs: 'Revisiones', labelEn: 'Reviews', permission: 'review.take' },
  { route: ROUTES.console.support, labelEs: 'Soporte', labelEn: 'Support', permission: 'support.case.open' },
  { route: ROUTES.console.complaints, labelEs: 'Reclamos', labelEn: 'Complaints', permission: 'complaints.manage' },
  { route: ROUTES.console.recovery, labelEs: 'Recuperación', labelEn: 'Recovery', permission: 'recovery.attest' },
  { route: ROUTES.console.emergency, labelEs: 'Emergencia', labelEn: 'Emergency', permission: 'emergency.request' },
  { route: ROUTES.console.alerts, labelEs: 'Alertas', labelEn: 'Alerts', permission: 'alerts.read' },
  { route: ROUTES.console.audit, labelEs: 'Auditoría', labelEn: 'Audit', permission: 'audit.read' },
  { route: ROUTES.console.incidents, labelEs: 'Incidentes', labelEn: 'Incidents', permission: 'incidents.manage' },
  { route: ROUTES.console.findings, labelEs: 'Hallazgos', labelEn: 'Findings', permission: 'findings.manage' },
  { route: ROUTES.console.accessReviews, labelEs: 'Revisión de accesos', labelEn: 'Access review', permission: 'access_review.run' },
  { route: ROUTES.console.users, labelEs: 'Usuarios', labelEn: 'Users', permission: 'users.manage' },
  { route: ROUTES.console.lenders, labelEs: 'Entidades', labelEn: 'Lenders', permission: 'lenders.manage' },
  { route: ROUTES.console.changes, labelEs: 'Cambios', labelEn: 'Changes', permission: 'settings.request' },
  { route: ROUTES.console.gates, labelEs: 'Compuertas', labelEn: 'Gates', permission: 'gates.evidence.add' },
  { route: ROUTES.console.metrics, labelEs: 'Métricas', labelEn: 'Metrics', permission: 'metrics.view' },
  { route: ROUTES.console.system, labelEs: 'Sistema', labelEn: 'System', permission: 'system.view' },
];

/** Items an org user may see (permission-filtered; the route guard still decides). */
export function navFor(items: readonly NavItem[], u: Pick<OrgUserCtx, 'can'> | null): NavItem[] {
  return items.filter((i) => !i.permission || (u !== null && u.can(i.permission)));
}
