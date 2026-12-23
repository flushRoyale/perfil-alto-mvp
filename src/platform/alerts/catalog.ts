// Alert catalog (§16.2, §16.7): the default severity and the surfaces of every alert code. Scheduled rules are
// contributed by modules (console: A03-A06, A08-A11, A13, A15, A16, A19, A21, A22, A24-A27; lender: A01, A23; consent
// raises A07, A17, A18, A29, A30 inline; the gateway raises A20). The foundation owns the pipeline: storage + dedupe
// (control `alerts`), the SIEM sink, the on-call e-mail and the drill (G09).
import type { AlertCode, AlertSeverity } from '../../contracts/vocab.ts';

export type AlertSurface = 'security_officer' | 'security_owner' | 'compliance' | 'platform_admin' | 'lender_banner' | 'on_call_email'
  | 'incident_draft' | 'fraud_queue' | 'system_page';

export interface AlertCatalogEntry { code: AlertCode; titleEs: string; severity: AlertSeverity; surfaces: readonly AlertSurface[] }

const e = (code: AlertCode, severity: AlertSeverity, titleEs: string, ...surfaces: AlertSurface[]): AlertCatalogEntry => ({ code, titleEs, severity, surfaces });

export const ALERT_CATALOG: readonly AlertCatalogEntry[] = [
  e('A01', 'high', 'Volumen inusual de una entidad', 'security_officer', 'lender_banner', 'on_call_email'),
  e('A02', 'high', 'Exportación masiva', 'security_officer', 'lender_banner'),
  e('A03', 'medium', 'Nueva cuenta con privilegios', 'security_officer', 'security_owner'),
  e('A04', 'medium', 'Acceso fuera de horario', 'security_officer'),
  e('A05', 'high', 'Viaje imposible', 'security_officer'),
  e('A05-b', 'medium', 'Cambio de huella de la sesión', 'security_officer'),
  e('A06', 'medium', 'Sesiones desde dos países', 'security_officer'),
  e('A07', 'high', 'Un teléfono da permisos por varias personas (CS1)', 'security_officer', 'fraud_queue'),
  e('A08', 'medium', 'Muchas altas desde un equipo o red', 'security_officer'),
  e('A09', 'high', 'Abuso de códigos por SMS', 'security_officer', 'on_call_email'),
  e('A10', 'medium', 'Fallas repetidas de entrada del personal', 'security_officer'),
  e('A11', 'high', 'Intentos de adivinar PIN', 'security_officer'),
  e('A12', 'critical', 'Acceso después del fin del permiso', 'security_officer', 'security_owner', 'incident_draft'),
  e('A13', 'critical', 'Falla de integridad del registro', 'security_officer', 'incident_draft'),
  e('A14', 'medium', 'Webhook sin entregar', 'security_officer', 'lender_banner'),
  e('A15', 'medium', 'Plataforma degradada', 'security_officer', 'system_page'),
  e('A16', 'medium', 'Posible ida y vuelta de cobros QR', 'fraud_queue'),
  e('A17', 'high', 'Reporte de abuso (CS5)', 'compliance', 'security_officer'),
  e('A18', 'high', 'Patrón de un oficial (CS4)', 'compliance', 'lender_banner'),
  e('A19', 'medium', 'Muchos datos mostrados por soporte', 'security_officer'),
  e('A20', 'high', 'Fallas de autenticación o IP de una entidad', 'security_officer', 'lender_banner'),
  e('A21', 'high', 'Acceso de emergencia', 'security_officer', 'security_owner'),
  e('A22', 'medium', 'Llave antigua', 'security_officer'),
  e('A23', 'medium', 'Llamadas de entidad negadas por permiso', 'security_officer'),
  e('A24', 'medium', 'Revisión de accesos atrasada', 'security_officer', 'compliance'),
  e('A25', 'medium', 'Archivo con malware', 'security_officer'),
  e('A26', 'medium', 'Plazo legal en riesgo', 'compliance', 'security_officer'),
  e('A27', 'high', 'Baja de usuario atrasada', 'security_officer', 'platform_admin'),
  e('A28', 'medium', 'Cobertura de reportes de pago baja', 'lender_banner', 'compliance'),
  e('A29', 'high', 'Permiso desde un equipo del personal (CS2)', 'security_officer'),
  e('A30', 'medium', 'Intentos de permiso desde un teléfono nuevo (CS6)', 'security_officer'),
];

export const ALERT_CODES: readonly AlertCode[] = ALERT_CATALOG.map((a) => a.code);

export function catalogEntry(code: AlertCode): AlertCatalogEntry {
  const c = ALERT_CATALOG.find((a) => a.code === code);
  if (!c) throw new Error(`unknown alert code ${code}`);
  return c;
}

/** Codes shown on the lender portal banner (same list as the control RLS predicate, §16.7). */
export const PORTAL_BANNER_CODES: readonly AlertCode[] = ['A01', 'A02', 'A14', 'A18', 'A20', 'A28'];

export const SEVERITY_RANK: Readonly<Record<AlertSeverity, number>> = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };

/** high and critical page the on-call security officers by e-mail (§16.7). */
export const pagesOnCall = (s: AlertSeverity): boolean => SEVERITY_RANK[s] >= SEVERITY_RANK.high;
