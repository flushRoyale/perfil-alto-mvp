// Spanish copy of the onboarding pages (§10.3, §10.11). Linted by tools/static-checks.ts (copy rules).
export const COPY_ES = {
  login: {
    title: 'Entrar',
    known: 'Entra con tu PIN',
    knownAs: 'Entrar como',
    other: 'Entrar con otro número',
    phoneLabel: 'Tu número de celular',
    phoneHint: 'Te mandamos un código por WhatsApp.',
    phoneInvalid: 'Escribe un celular de Bolivia, por ejemplo 70000001.',
    send: 'Enviar código',
    codeTitle: 'Escribe el código',
    codeSent: 'Escribe el código de 6 números que mandamos a tu celular.',
    codeLabel: 'Código de 6 números',
    codeResend: 'Pedir otro código',
    codeRefused: 'Pediste muchos códigos. Espera un momento.',
    pinTitle: 'Escribe tu PIN',
    pinLabel: 'Tu PIN de 6 números',
    flowExpired: 'Tu entrada venció. Empieza otra vez.',
    newDevice: 'Entraste desde un teléfono nuevo. Por tu seguridad, podrás compartir datos desde mañana.',
    attemptsLeft: 'Te quedan {n} intentos.',
  },
  signup: {
    title: 'Crea tu perfil',
    soon: 'En esta demostración usamos personas de prueba. Entra con el número de una de ellas.',
  },
  pause: {
    title: 'Pausar todo',
    body: 'Si perdiste tu teléfono, pide ayuda en tu agencia. Ahí pausamos todos tus permisos.',
  },
  kyc: {
    title: 'Tu identidad',
    verified: 'Verificamos tu identidad.',
    review: 'Una persona está revisando tus datos. Te avisaremos en 2 días hábiles.',
    pending: 'Todavía falta verificar tu identidad.',
    demoNote: 'En esta demostración la verificación con fotos todavía no está construida.',
  },
  portal: {
    identityTitle: 'Identidad',
    fullName: 'Nombre',
    ci: 'Carnet',
    verifiedAt: 'Verificado el',
  },
} as const;
