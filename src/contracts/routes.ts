// src/contracts/routes.ts
import type { AppKind } from './http.ts';
import type { ModuleKey } from './vocab.ts';

export type RouteOwner = ModuleKey | 'foundation';
export interface RouteDef<P extends string = string> { readonly app: AppKind; readonly path: P; readonly owner: RouteOwner }
const r = <P extends string>(app: AppKind, path: P, owner: RouteOwner): RouteDef<P> => ({ app, path, owner });

export const ROUTES = {
  web: {
    // public
    home: r('web', '/', 'selfservice'), howItWorks: r('web', '/como-funciona', 'selfservice'), security: r('web', '/seguridad', 'selfservice'),
    forLenders: r('web', '/entidades', 'selfservice'), help: r('web', '/ayuda', 'selfservice'),
    verify: r('web', '/verificar', 'outputs'), verifyCertificate: r('web', '/verificar/:certificateId', 'outputs'),
    complaintsPublic: r('web', '/reclamos', 'selfservice'), complaintsTrack: r('web', '/reclamos/seguimiento', 'selfservice'),
    legalIndex: r('web', '/legal', 'selfservice'), legalKind: r('web', '/legal/:kind', 'selfservice'), legalVersion: r('web', '/legal/:kind/:version', 'selfservice'),
    offline: r('web', '/offline', 'foundation'), shortLink: r('web', '/r/:code', 'foundation'),
    ledgerKeys: r('web', '/.well-known/perfilalto-ledger-keys.json', 'foundation'),
    checkpoints: r('web', '/.well-known/perfilalto-checkpoints/:plane/:ledger/:date', 'foundation'),
    manifest: r('web', '/manifest.webmanifest', 'foundation'), sw: r('web', '/sw.js', 'foundation'), static: r('web', '/static/*', 'foundation'),
    hookWhatsapp: r('web', '/hooks/whatsapp', 'selfservice'), hookReceipts: r('web', '/hooks/mensajes', 'foundation'),
    // pre-session
    signup: r('web', '/crear', 'onboarding'), signupCode: r('web', '/crear/codigo', 'onboarding'), signupPin: r('web', '/crear/pin', 'onboarding'),
    login: r('web', '/entrar', 'onboarding'), loginCode: r('web', '/entrar/codigo', 'onboarding'), loginPin: r('web', '/entrar/pin', 'onboarding'),
    loginPasskey: r('web', '/entrar/huella', 'onboarding'), loginPause: r('web', '/entrar/pausar', 'onboarding'),
    recover: r('web', '/recuperar', 'onboarding'), recoverCode: r('web', '/recuperar/codigo', 'onboarding'),
    recoverVerification: r('web', '/recuperar/verificacion', 'onboarding'), recoverPin: r('web', '/recuperar/pin', 'onboarding'),
    logout: r('web', '/salir', 'foundation'), staffMarker: r('web', '/_marcar-equipo', 'foundation'),
    // logged in (/s/…)
    sHome: r('web', '/s/inicio', 'selfservice'),
    kycCiFront: r('web', '/s/registro/ci-frente', 'onboarding'), kycCiBack: r('web', '/s/registro/ci-reverso', 'onboarding'),
    kycSelfie: r('web', '/s/registro/selfie', 'onboarding'), kycLiveness: r('web', '/s/registro/prueba-de-vida', 'onboarding'),
    kycWaiting: r('web', '/s/registro/verificando', 'onboarding'), kycStatus: r('web', '/s/registro/estado', 'onboarding'),
    kycResult: r('web', '/s/registro/resultado', 'onboarding'), basicInfo: r('web', '/s/registro/datos', 'onboarding'),
    profile: r('web', '/s/perfil', 'profile'), income: r('web', '/s/perfil/ingresos', 'profile'),
    incomeBancoA: r('web', '/s/perfil/ingresos/bancoa', 'profile'),
    incomeUpload: r('web', '/s/perfil/ingresos/subir', 'documents'), incomeDocument: r('web', '/s/perfil/ingresos/documentos/:id', 'documents'),
    incomeSummary: r('web', '/s/perfil/ingresos/resumen', 'profile'),
    debts: r('web', '/s/perfil/deudas', 'profile'), debtNew: r('web', '/s/perfil/deudas/nueva', 'profile'), debt: r('web', '/s/perfil/deudas/:id', 'profile'),
    essentials: r('web', '/s/perfil/gastos', 'profile'), business: r('web', '/s/perfil/negocio', 'profile'), savings: r('web', '/s/perfil/ahorros', 'profile'),
    correct: r('web', '/s/perfil/corregir/:target/:id', 'profile'),
    ceiling: r('web', '/s/techo', 'outputs'),
    certificates: r('web', '/s/constancia', 'outputs'), certificate: r('web', '/s/constancia/:id', 'outputs'),
    certificateShare: r('web', '/s/constancia/:id/compartir', 'outputs'), certificateDownload: r('web', '/s/constancia/:id/descargar', 'outputs'),
    certificateRevoke: r('web', '/s/constancia/:id/anular', 'outputs'),
    share: r('web', '/s/compartir', 'consent'), shareReview: r('web', '/s/compartir/revisar/:draftId', 'consent'),
    shareCode: r('web', '/s/compartir/codigo', 'consent'), pullAuthorize: r('web', '/s/compartir/bancoa', 'consent'),
    request: r('web', '/s/solicitud/:requestId', 'consent'), shareDone: r('web', '/s/compartir/listo/:receiptCode', 'consent'),
    shareAbuse: r('web', '/s/compartir/abuso', 'consent'),
    stepUp: r('web', '/s/confirmar/:challengeId', 'foundation'),
    myData: r('web', '/s/mis-datos', 'selfservice'),
    consents: r('web', '/s/mis-datos/consentimientos', 'consent'), consent: r('web', '/s/mis-datos/consentimientos/:id', 'consent'),
    consentRevoke: r('web', '/s/mis-datos/consentimientos/:id/cancelar', 'consent'), receipt: r('web', '/s/mis-datos/recibos/:code', 'consent'),
    accessLog: r('web', '/s/mis-datos/accesos', 'selfservice'), accessLogNew: r('web', '/s/mis-datos/accesos/nuevos', 'selfservice'),
    download: r('web', '/s/mis-datos/descargar', 'selfservice'), downloadFile: r('web', '/s/mis-datos/descargar/:token', 'selfservice'),
    deleteAccount: r('web', '/s/mis-datos/borrar', 'selfservice'), devices: r('web', '/s/mis-datos/telefonos', 'selfservice'),
    phone: r('web', '/s/mis-datos/numero', 'selfservice'), pin: r('web', '/s/mis-datos/pin', 'selfservice'),
    notices: r('web', '/s/avisos', 'selfservice'),
    rebuild: r('web', '/s/mejorar', 'selfservice'), rebuildJoin: r('web', '/s/mejorar/unirme', 'selfservice'),
    rebuildCheckin: r('web', '/s/mejorar/revision/:month', 'selfservice'),
    complaints: r('web', '/s/reclamos', 'selfservice'), complaintNew: r('web', '/s/reclamos/nuevo', 'selfservice'),
    complaint: r('web', '/s/reclamos/:trackingNo', 'selfservice'), complaintConfirm: r('web', '/s/reclamos/confirmar/:ticketId', 'selfservice'),
    support: r('web', '/s/ayuda/soporte', 'selfservice'),
    uploads: r('web', '/s/subidas', 'foundation'), upload: r('web', '/s/subidas/:id', 'foundation'),
    uploadComplete: r('web', '/s/subidas/:id/completar', 'foundation'), uploadDirect: r('web', '/s/subidas/directa', 'foundation'),
  },
  partner: {
    login: r('partner', '/entrar', 'foundation'), invite: r('partner', '/invitacion/:token', 'foundation'), logout: r('partner', '/salir', 'foundation'),
    home: r('partner', '/p/inicio', 'lender'), search: r('partner', '/p/buscar', 'lender'),
    requestNew: r('partner', '/p/solicitudes/nueva', 'lender'), requestWait: r('partner', '/p/solicitudes/:id/espera', 'lender'),
    requestStatus: r('partner', '/p/solicitudes/:id/estado', 'lender'), requestCancel: r('partner', '/p/solicitudes/:id/cancelar', 'lender'),
    applicant: r('partner', '/p/clientes/:applicationId', 'lender'), applicantCeiling: r('partner', '/p/clientes/:applicationId/techo', 'lender'),
    applicantCertificate: r('partner', '/p/clientes/:applicationId/constancia.pdf', 'lender'),
    applicantMemo: r('partner', '/p/clientes/:applicationId/informe.pdf', 'lender'),   // credit memo (DESIGN §27.4, Phase B addition)
    applicantDecision: r('partner', '/p/clientes/:applicationId/decision', 'lender'), applicantReferral: r('partner', '/p/clientes/:applicationId/referir', 'lender'),
    assistedSignup: r('partner', '/p/registro-asistido', 'lender'), recovery: r('partner', '/p/recuperacion', 'onboarding'),
    repayments: r('partner', '/p/reportes/pagos', 'lender'), repaymentSubmission: r('partner', '/p/reportes/pagos/:submissionId', 'lender'),
    dashboard: r('partner', '/p/panel', 'lender'), dashboardExport: r('partner', '/p/panel/exportar', 'lender'),
    adminUsers: r('partner', '/p/admin/usuarios', 'lender'), adminSettings: r('partner', '/p/admin/configuracion', 'lender'),
    adminAccessReview: r('partner', '/p/admin/revision-accesos', 'lender'),
    promoterHome: r('partner', '/g/inicio', 'onboarding'), promoterTickets: r('partner', '/g/fichas', 'onboarding'),
    promoterTicketNew: r('partner', '/g/fichas/nueva', 'onboarding'), promoterDays: r('partner', '/g/jornadas', 'onboarding'),
  },
  console: {
    login: r('console', '/entrar', 'foundation'), invite: r('console', '/invitacion/:token', 'foundation'), logout: r('console', '/salir', 'foundation'),
    home: r('console', '/c/inicio', 'console'),
    reviews: r('console', '/c/revisiones', 'console'), reviewTake: r('console', '/c/revisiones/tomar', 'console'),
    reviewItem: r('console', '/c/revisiones/:itemId', 'console'), reviewDecision: r('console', '/c/revisiones/:itemId/decision', 'console'),
    reviewRelease: r('console', '/c/revisiones/:itemId/liberar', 'console'),
    reviewDocument: r('console', '/c/revisiones/:itemId/archivo/:documentId', 'documents'),
    reviewImage: r('console', '/c/revisiones/:itemId/imagen/:imageId', 'onboarding'),
    support: r('console', '/c/soporte', 'console'), supportCase: r('console', '/c/soporte/casos/:caseId', 'console'),
    supportUnmask: r('console', '/c/soporte/casos/:caseId/mostrar', 'console'), supportClose: r('console', '/c/soporte/casos/:caseId/cerrar', 'console'),
    complaints: r('console', '/c/reclamos', 'console'), complaint: r('console', '/c/reclamos/:id', 'console'),
    recovery: r('console', '/c/recuperacion', 'onboarding'),
    emergency: r('console', '/c/emergencia', 'console'), emergencyNew: r('console', '/c/emergencia/nueva', 'console'),
    emergencyGrant: r('console', '/c/emergencia/:grantId', 'console'), emergencyAction: r('console', '/c/emergencia/:grantId/:action', 'console'),
    emergencyView: r('console', '/c/emergencia/:grantId/ver/:borrowerId', 'console'),
    alerts: r('console', '/c/seguridad/alertas', 'console'), alert: r('console', '/c/seguridad/alertas/:id', 'console'),
    audit: r('console', '/c/seguridad/auditoria', 'console'), auditVerify: r('console', '/c/seguridad/auditoria/verificar', 'console'),
    incidents: r('console', '/c/seguridad/incidentes', 'console'), incident: r('console', '/c/seguridad/incidentes/:id', 'console'),
    findings: r('console', '/c/seguridad/hallazgos', 'console'),
    accessReviews: r('console', '/c/accesos/revision', 'console'), accessReview: r('console', '/c/accesos/revision/:quarter', 'console'),
    users: r('console', '/c/usuarios', 'console'), userInvite: r('console', '/c/usuarios/invitar', 'console'), user: r('console', '/c/usuarios/:id', 'console'),
    lenders: r('console', '/c/entidades', 'console'), lender: r('console', '/c/entidades/:orgId', 'console'),
    gremios: r('console', '/c/gremios', 'console'), signupDays: r('console', '/c/gremios/:id/jornadas', 'console'),
    changes: r('console', '/c/cambios', 'console'), change: r('console', '/c/cambios/:id', 'console'),
    consentArchive: r('console', '/c/cumplimiento/archivo', 'consent'),
    legalRequests: r('console', '/c/cumplimiento/solicitudes-legales', 'console'), legalRequest: r('console', '/c/cumplimiento/solicitudes-legales/:id', 'console'),
    gates: r('console', '/c/cumplimiento/compuertas', 'console'), gate: r('console', '/c/cumplimiento/compuertas/:gateId', 'console'),
    vendors: r('console', '/c/cumplimiento/proveedores', 'console'), metrics: r('console', '/c/cumplimiento/metricas', 'console'),
    system: r('console', '/c/sistema', 'console'), opsMode: r('console', '/c/operacion/modo', 'console'),
  },
  api: {
    token: r('api', '/oauth/token', 'foundation'),
    applicant: r('api', '/v0/applicants/:ref', 'lender'), applicantCertificate: r('api', '/v0/applicants/:id/certificate', 'lender'),
    applicantCeiling: r('api', '/v0/applicants/:id/ceiling', 'lender'), applicantDecision: r('api', '/v0/applicants/:id/decision', 'lender'),
    loanRepayments: r('api', '/v0/loans/:loanId/repayments', 'lender'), referrals: r('api', '/v0/referrals', 'lender'),
    jwks: r('api', '/.well-known/jwks.json', 'foundation'), asMetadata: r('api', '/.well-known/oauth-authorization-server', 'foundation'),
  },
  devtools: {
    home: r('devtools', '/', 'foundation'), outbox: r('devtools', '/outbox', 'foundation'), clock: r('devtools', '/reloj', 'foundation'),
    personas: r('devtools', '/personas', 'foundation'), kyc: r('devtools', '/kyc', 'foundation'), webhooks: r('devtools', '/webhooks', 'foundation'),
    jobs: r('devtools', '/trabajos', 'foundation'), module: r('devtools', '/m/:key/*', 'foundation'),   // module devtools mount point
  },
} as const;

/** Builds a path from a route constant; throws on a missing parameter. Query values are URL-encoded. */
export function href(route: RouteDef, params: Readonly<Record<string, string>> = {}, query?: Readonly<Record<string, string>>): string {
  const path = route.path.replace(/:([A-Za-z]+)/g, (_m, k: string) => {
    const v = params[k]; if (v === undefined) throw new Error(`href: missing :${k} for ${route.path}`); return encodeURIComponent(v);
  });
  return query ? `${path}?${new URLSearchParams(query).toString()}` : path;
}
