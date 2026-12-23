// Shared Spanish vocabulary (§2.3 item 5, §10.11): tier labels, buttons, errors, scam warning, formats.
// Module copy lives in each module's copy.es.ts. Plain words, "tú", short sentences.
import type { ErrorCode, UserMessageKey } from '../../contracts/errors.ts';
import type { IsoDate, Money, YearMonth } from '../../contracts/primitives.ts';
import { TIER_LABELS_ES, type Evidence, type ScopeTier } from '../../contracts/vocab.ts';
import { laPazParts } from '../clock/index.ts';

export { TIER_LABELS_ES };

/** Label for a value's tier; self-reported with a document reads "Declarado, con documento". */
export function tierLabelEs(tier: ScopeTier, evidence?: Evidence | null): string {
  if (tier === 'self_reported' && evidence === 'document_attached') return TIER_LABELS_ES.self_reported_doc;
  return TIER_LABELS_ES[tier];
}

/** Page footer on every page (§10.11). */
export const SCAM_FOOTER_ES = 'Nunca te pediremos tu PIN ni dinero para «desbloquear» un crédito.';
/** Appended by the notification renderer to every message (§17.4). */
export const MESSAGE_FOOTER_ES = {
  whatsapp: '\n\nPerfil Alto nunca te pedirá tu PIN ni dinero.',
  sms: ' Nunca te pediremos PIN ni dinero.',
} as const;
/** "How to undo it" line on every consent screen (§0 item 8). */
export const UNDO_HINT_ES = 'Puedes cancelar cuando quieras en Mis datos.';
/** Banner on every page outside `pilot` (§5.11). */
export const SYNTHETIC_BANNER_ES = 'Datos sintéticos · solo pruebas';
export const SUPPORT_GUARDRAIL_ES = 'Soporte nunca te pedirá tu PIN. Para hablar de tus datos, primero entra a tu cuenta.';

export const BUTTONS_ES = {
  continue: 'Continuar',
  back: 'Volver',
  cancel: 'Cancelar',
  confirmWithPin: 'Confirmar con mi PIN',
  save: 'Guardar',
  send: 'Enviar',
  next: 'Siguiente',
  accept: 'Aceptar',
  close: 'Cerrar',
  retry: 'Intentar otra vez',
  login: 'Entrar',
  logout: 'Salir',
  forgetPhone: 'Olvidar este teléfono',
  listen: '🔊 Escuchar',
  listenAymara: '🔊 Escuchar en aymara',
  revokePermission: 'Cancelar permiso',
  uploadStatement: 'Subir extracto',
  download: 'Descargar',
  seeMore: 'Ver más',
  home: 'Ir al inicio',
} as const;

/** Status-page copy (§19.7). 403 and 404 share the same text (no existence leak). */
export const STATUS_PAGE_ES = {
  400: 'Revisa los datos e intenta otra vez.',
  403: 'No encontramos esta página.',
  404: 'No encontramos esta página.',
  409: 'Esto ya cambió. Vuelve a cargar la página.',
  413: 'El archivo es muy grande. El máximo es 5 MB.',
  429: 'Muchos intentos. Espera un momento.',
  500: 'Algo salió mal. Intenta otra vez en unos minutos.',
} as const;
export const ERROR_CODE_LABEL_ES = 'Código:';

/** Message for every domain ErrorCode (`err.<code>`). */
const ERRORS: { readonly [C in ErrorCode]: string } = {
  'validation.failed': 'Revisa los datos e intenta otra vez.',
  'csrf.invalid': 'La página caducó. Vuelve a cargarla e intenta otra vez.',
  'auth.required': 'Entra a tu cuenta para continuar.',
  'auth.pin_invalid': 'El PIN no es correcto. Intenta otra vez.',
  'auth.pin_weak': 'Ese PIN es muy fácil de adivinar. Elige otro.',
  'auth.locked': 'Bloqueamos la entrada por muchos intentos. Intenta más tarde.',
  'auth.requires_recovery': 'Por tu seguridad, necesitas recuperar tu cuenta.',
  'auth.otp_invalid': 'El código no es correcto. Revisa el mensaje e intenta otra vez.',
  'auth.otp_expired': 'El código ya venció. Pide uno nuevo.',
  'auth.otp_rate_limited': 'Pediste muchos códigos. Espera un momento.',
  'auth.passkey_invalid': 'No pudimos confirmar tu huella. Entra con tu PIN.',
  'auth.fresh_assertion_required': 'Confirma otra vez con tu llave de acceso para seguir.',
  'stepup.required': 'Confirma con tu PIN y el código para seguir.',
  'stepup.invalid': 'No pudimos confirmar. Empieza otra vez.',
  'consent.device_not_allowed': 'Desde este teléfono no puedes dar permisos.',
  'consent.device_cooling_off': 'Por tu seguridad, desde este teléfono nuevo podrás compartir a partir de mañana.',
  'consent.staff_device': 'Este equipo es de la entidad. Confirma desde tu propio teléfono.',
  'consent.device_velocity': 'Vimos algo raro con este teléfono. Te ayudaremos a revisarlo.',
  'consent.account_on_hold': 'Tu cuenta está en pausa por seguridad. Intenta más tarde.',
  'consent.step_up_invalid': 'La confirmación no es válida. Empieza otra vez.',
  'consent.draft_changed': 'El permiso cambió. Revísalo otra vez antes de confirmar.',
  'consent.request_expired': 'La solicitud ya venció. Pide una nueva a la entidad.',
  'consent.request_code_invalid': 'El código de la solicitud no es correcto.',
  'upload.too_large': 'El archivo es muy grande. El máximo es 5 MB.',
  'upload.bad_type': 'Solo aceptamos archivos PDF, JPG o PNG.',
  'upload.offset_mismatch': 'La subida se cortó. Toca «Intentar otra vez».',
  'upload.expired': 'La subida venció. Empieza otra vez.',
  'upload.limit_reached': 'Llegaste al máximo de archivos por hoy. Intenta mañana.',
  'document.duplicate_own': 'Ya subiste este archivo antes.',
  'certificate.not_eligible': 'Todavía no podemos darte tu constancia. Primero completa tus ingresos.',
  'certificate.rate_limited': 'Ya pediste constancias hoy. Intenta mañana.',
  'permission.denied': 'No encontramos esta página.',
  'not_found': 'No encontramos esta página.',
  'conflict': 'Esto ya cambió. Vuelve a cargar la página.',
  'rate_limited': 'Muchos intentos. Espera un momento.',
  'payload_too_large': 'El archivo es muy grande. El máximo es 5 MB.',
  'internal': 'Algo salió mal. Intenta otra vez en unos minutos.',
};

export const ERR_ES: Readonly<Record<string, string>> = {
  ...Object.fromEntries(Object.entries(ERRORS).map(([k, msg]) => [`err.${k}`, msg])),
  'err.api': 'La solicitud no es válida.',
  /** An adapter breaker is open or timed out (§3.7): the step is queued. */
  'err.service_slow': 'El servicio está lento. Guardamos tu avance y te avisaremos.',
};

/** Spanish message for an AppError's userMessageKey; unknown keys fall back to the generic 500 copy. */
export function messageEs(key: UserMessageKey | string): string {
  return ERR_ES[key] ?? ERRORS.internal;
}

// ── formats (§10.11): Bs 1.250 · Bs 1.250,50 · 12/10/2026 · 10:32 ──────────────────────────────────
export const MONTHS_ES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'] as const;
export const WEEKDAYS_ES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'] as const;

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 125050 → 'Bs 1.250,50'; 125000 → 'Bs 1.250'. Integer centavos only. */
export function formatMoneyEs(m: Money | number): string {
  const c = typeof m === 'number' ? m : m.centavos;
  if (!Number.isSafeInteger(c)) throw new RangeError('money must be integer centavos');
  const sign = c < 0 ? '-' : '';
  const abs = Math.abs(c);
  const bs = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const cents = abs % 100;
  return `${sign}Bs ${bs}${cents ? `,${pad2(cents)}` : ''}`;
}

/** '12/10/2026' (La Paz calendar). Accepts an instant or an ISO date. */
export function formatDateEs(d: Date | IsoDate): string {
  if (typeof d === 'string') {
    const [y, m, day] = d.split('-');
    return `${day}/${m}/${y}`;
  }
  const p = laPazParts(d);
  return `${pad2(p.day)}/${pad2(p.month)}/${p.year}`;
}

/** '10:32' (La Paz, 24 h). */
export function formatTimeEs(d: Date): string {
  const p = laPazParts(d);
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** '12/10/2026 10:32'. */
export function formatDateTimeEs(d: Date): string {
  return `${formatDateEs(d)} ${formatTimeEs(d)}`;
}

/** '2026-05' → 'mayo de 2026'. */
export function formatMonthEs(ym: YearMonth | string): string {
  const [y, m] = ym.split('-');
  return `${MONTHS_ES[Number(m) - 1] ?? '?'} de ${y}`;
}

/** ['2026-05', '2026-06'] → 'mayo y junio de 2026'; months across years keep each year. */
export function formatMonthListEs(months: readonly (YearMonth | string)[]): string {
  if (months.length === 0) return '';
  const sorted = [...months].sort();
  const sameYear = sorted.every((m) => m.slice(0, 4) === sorted[0]!.slice(0, 4));
  const names = sorted.map((m) => (sameYear ? (MONTHS_ES[Number(m.slice(5, 7)) - 1] ?? '?') : formatMonthEs(m)));
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
  return sameYear ? `${list} de ${sorted[0]!.slice(0, 4)}` : list;
}
