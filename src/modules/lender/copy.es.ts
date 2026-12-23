// Spanish copy of the lender portal (§9). The credit memo itself is in English (DESIGN §27.6): see memo/text.en.ts.
export const COPY_ES = {
  home: {
    title: 'Solicitudes',
    intro: 'Solicitudes de clientes que compartieron sus datos con Banco A.',
    none: 'Todavía no hay solicitudes.',
    ref: 'Solicitud',
    opened: 'Recibida',
    permission: 'Permiso',
    status: 'Estado',
    open: 'Ver',
    active: 'activo hasta el',
    ended: 'terminado',
    statuses: { open: 'Abierta', approved: 'Aprobada', rejected: 'Rechazada', needs_info: 'Falta información', withdrawn: 'Retirada' },
    privacy: 'Los datos del cliente se ven solo al abrir la solicitud. Cada vista queda registrada y el cliente la ve.',
  },
  applicant: {
    title: 'Solicitud',
    branch: 'Agencia',
    until: 'permiso activo hasta el',
    origin: 'origen',
    origins: { borrower_initiated: 'el cliente compartió', assisted: 'asistido', remote: 'remoto' },
    logged: 'Esta vista quedó registrada. El cliente la ve en «Quién vio mis datos».',
    missing: 'Todavía no tiene este dato.',
    back: 'Volver a solicitudes',
  },
  dev: {
    title: 'Entrar al portal (atajo de desarrollo)',
    note: 'Solo en desarrollo. Abre una sesión sin llave de acceso para la demostración. En el piloto no existe.',
    as: 'Entrar como',
  },
} as const;
