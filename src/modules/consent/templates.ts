// Consent notification templates (§17.4). The renderer appends the footer; params are safe kinds only.
import type { NotificationTemplate } from '../../contracts/module.ts';

export const CONSENT_TEMPLATES: readonly NotificationTemplate[] = [
  {
    id: 'CONSENT_GRANTED', version: 1, channels: ['whatsapp', 'sms'], params: { lender_name: 'lender_name', short_link: 'short_link' },
    text: {
      whatsapp: 'Compartiste tus datos con {lender_name}. Mira tu comprobante y cómo cancelar: {short_link}',
      sms: 'Compartiste tus datos con {lender_name}. Comprobante y cómo cancelar: {short_link}',
      smsShort: 'Compartiste tus datos con {lender_name}: {short_link}',
    },
  },
  {
    id: 'CONSENT_REVOKED', version: 1, channels: ['whatsapp', 'sms'], params: { lender_name: 'lender_name', short_link: 'short_link' },
    text: {
      whatsapp: 'Cancelaste el permiso de {lender_name}. Ya no puede ver tus datos. Comprobante: {short_link}',
      sms: 'Cancelaste el permiso de {lender_name}. Ya no puede ver tus datos. Comprobante: {short_link}',
      smsShort: 'Cancelaste el permiso de {lender_name}: {short_link}',
    },
  },
];
