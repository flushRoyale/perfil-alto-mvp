// Foundation notification templates (§17.4) and the org e-mail templates. Module templates live in each module's
// templates.ts and reach the registry through the manifest. The scam footer is appended by the renderer.
import type { NotificationTemplate } from '../../contracts/module.ts';
import type { OrgNotificationTemplateId } from '../../contracts/vocab.ts';
import type { OrgParamKind } from './guard.ts';

export const FOUNDATION_TEMPLATES: readonly NotificationTemplate[] = [
  {
    id: 'OTP_CODE', version: 1, channels: ['whatsapp', 'sms'], params: { otp: 'otp' },
    text: {
      whatsapp: 'Tu código de Perfil Alto es {otp}. Vence en 5 minutos. No lo compartas con nadie, tampoco con personal de Perfil Alto ni del banco.',
      sms: 'Tu código de Perfil Alto es {otp}. Vence en 5 minutos. No lo compartas con nadie, tampoco con personal de Perfil Alto ni del banco.',
      smsShort: 'Tu código de Perfil Alto es {otp}. Vence en 5 minutos. No lo compartas con nadie.',
    },
  },
  {
    id: 'NEW_DEVICE_ALERT', version: 1, channels: ['whatsapp', 'sms'], params: { date: 'date', time: 'time', short_link: 'short_link' },
    text: {
      whatsapp: 'Se abrió tu cuenta de Perfil Alto en un teléfono nuevo el {date} a las {time}. Si no fuiste tú, entra aquí: {short_link}',
      sms: 'Se abrió tu cuenta de Perfil Alto en un teléfono nuevo el {date} a las {time}. Si no fuiste tú, entra aquí: {short_link}',
      smsShort: 'Tu cuenta de Perfil Alto se abrió en un teléfono nuevo el {date}. ¿No fuiste tú? {short_link}',
    },
  },
  {
    id: 'ACCOUNT_LOCKED', version: 1, channels: ['whatsapp', 'sms'], params: { short_link: 'short_link' },
    text: {
      whatsapp: 'Tu cuenta se bloqueó por varios intentos con un PIN equivocado. Si no fuiste tú, entra aquí: {short_link}',
      sms: 'Tu cuenta se bloqueó por varios intentos con un PIN equivocado. Si no fuiste tú, entra aquí: {short_link}',
      smsShort: 'Tu cuenta de Perfil Alto se bloqueó por intentos con un PIN equivocado. ¿No fuiste tú? {short_link}',
    },
  },
];

export interface OrgTemplate {
  id: OrgNotificationTemplateId;
  version: number;
  params: Readonly<Record<string, OrgParamKind>>;
  /** E-mail subject and body (plain text; same guard). */
  subject: string;
  text: string;
}

export const ORG_TEMPLATES: readonly OrgTemplate[] = [
  { id: 'ORG_INVITE', version: 1, params: { link: 'org_link' }, subject: 'Tu invitación a Perfil Alto',
    text: 'Te invitaron a Perfil Alto. Activa tu cuenta con tu llave de acceso: {link} (vence en 72 h)' },
  { id: 'APPROVAL_REQUESTED', version: 1, params: { link: 'org_link' }, subject: 'Un cambio espera tu aprobación',
    text: 'Hay un cambio esperando tu aprobación: {link}' },
  { id: 'ALERT_EMAIL', version: 1, params: { code: 'alert_code', severity: 'severity', link: 'org_link' }, subject: 'Alerta de seguridad',
    text: 'Alerta {code} ({severity}). Revisa la consola: {link}' },
];

/** Org e-mail footer (same promise as the borrower messages). */
export const ORG_FOOTER_ES = '\n\nPerfil Alto nunca te pedirá tu llave de acceso ni contraseñas por correo.';
