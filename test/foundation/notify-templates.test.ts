// §17.3 static rules and §17.4 rendering: closed param kinds, otp only in OTP_CODE, declared placeholders only, no
// literal digit runs > 3, worst-case rendering passes the detector, GSM-7 SMS ≤ 160 (short variant), footer always.
import { describe, expect, it } from 'vitest';
import type { NotificationTemplate } from '../../src/contracts/module.ts';
import { MESSAGE_FOOTER_ES } from '../../src/platform/i18n/es.ts';
import {
  FOUNDATION_TEMPLATES, TemplateRegistryError, createTemplateRegistry, gsm7Length, isGsm7, renderChannel, templateProblems, toGsm7, worstCaseValue,
} from '../../src/platform/notify/index.ts';

const WEB = 'http://localhost:3000';
const base: NotificationTemplate = { id: 'KYC_RESULT', version: 1, channels: ['whatsapp', 'sms'], params: { short_link: 'short_link' },
  text: { whatsapp: 'Ya tenemos tu resultado: {short_link}', sms: 'Ya tenemos tu resultado: {short_link}' } };
const withText = (whatsapp: string, params: NotificationTemplate['params'] = base.params): NotificationTemplate => ({ ...base, params, text: { whatsapp, sms: whatsapp } });

describe('template registry (static rules)', () => {
  it('registers the foundation templates', () => {
    const r = createTemplateRegistry([], { webOrigin: WEB });
    expect(r.get('OTP_CODE')?.params).toEqual({ otp: 'otp' });
    expect(r.ownerOf('ACCOUNT_LOCKED')).toBe('foundation');
    expect(r.org('ORG_INVITE')?.params).toEqual({ link: 'org_link' });
    for (const t of FOUNDATION_TEMPLATES) expect(templateProblems(t, { webOrigin: WEB })).toEqual([]);
  });

  it('refuses otp outside OTP_CODE, undeclared or unused placeholders, digit runs, unknown kinds and stray braces', () => {
    expect(templateProblems({ ...base, params: { otp: 'otp' }, text: { whatsapp: 'Código {otp}', sms: 'Código {otp}' } }, { webOrigin: WEB }).join())
      .toMatch(/otp is allowed only in OTP_CODE/);
    expect(templateProblems(withText('Hola {nombre}: {short_link}'), { webOrigin: WEB }).join()).toMatch(/\{nombre\} is not a declared param/);
    expect(templateProblems(withText('Hola', { short_link: 'short_link' }), { webOrigin: WEB }).join()).toMatch(/never used/);
    expect(templateProblems(withText('Llama al 1234 {short_link}'), { webOrigin: WEB }).join()).toMatch(/more than 3 digits/);
    expect(templateProblems(withText('Hola {short_link}', { short_link: 'amount' as never }), { webOrigin: WEB }).join()).toMatch(/outside SafeParamKind/);
    expect(templateProblems(withText('Hola { {short_link}'), { webOrigin: WEB }).join()).toMatch(/stray brace/);
  });

  it('refuses a template whose worst-case rendering trips the guard or exceeds 160 GSM-7 characters', () => {
    expect(templateProblems(withText('Tu saldo es Bs {date} {short_link}', { date: 'date', short_link: 'short_link' }), { webOrigin: WEB }).join())
      .toMatch(/trips the guard \(money\)/);
    expect(templateProblems(withText('Escribe tu PIN {time} aquí: {short_link}', { time: 'time', short_link: 'short_link' }), { webOrigin: WEB }).join()).toBe('');
    expect(templateProblems(withText('Tu PIN 999 venció. {short_link}'), { webOrigin: WEB }).join()).toMatch(/secret_word/);
    const long = `${'Mensaje largo de prueba para el plan. '.repeat(4)}{short_link}`;
    expect(templateProblems(withText(long), { webOrigin: WEB }).join()).toMatch(/SMS exceeds 160/);
  });

  it('duplicate ids across manifests are boot errors', () => {
    expect(() => createTemplateRegistry([{ key: 'onboarding', notificationTemplates: [base] }, { key: 'documents', notificationTemplates: [base] }], { webOrigin: WEB }))
      .toThrow(TemplateRegistryError);
    expect(() => createTemplateRegistry([{ key: 'onboarding', notificationTemplates: [{ ...base, id: 'OTP_CODE' }] }], { webOrigin: WEB })).toThrow(/declared by foundation and onboarding/);
  });
});

describe('rendering (§17.4)', () => {
  it('appends the scam footer to every channel and transliterates SMS to GSM-7 (short variant when > 160)', () => {
    const otp = FOUNDATION_TEMPLATES.find((t) => t.id === 'OTP_CODE') as NotificationTemplate;
    const wa = renderChannel(otp, { otp: '483920' }, 'whatsapp');
    expect(wa?.text).toBe(`Tu código de Perfil Alto es 483920. Vence en 5 minutos. No lo compartas con nadie, tampoco con personal de Perfil Alto ni del banco.${MESSAGE_FOOTER_ES.whatsapp}`);
    const sms = renderChannel(otp, { otp: '483920' }, 'sms');
    expect(sms?.short).toBe(true);
    expect(sms?.text).toBe('Tu codigo de Perfil Alto es 483920. Vence en 5 minutos. No lo compartas con nadie. Nunca te pediremos PIN ni dinero.');
    expect(isGsm7(sms?.text as string)).toBe(true);
    for (const t of FOUNDATION_TEMPLATES) {
      const worst = Object.fromEntries(Object.entries(t.params).map(([n, k]) => [n, worstCaseValue(k, { webOrigin: WEB })]));
      const s = renderChannel(t, worst, 'sms');
      expect(gsm7Length(s?.text as string)).toBeLessThanOrEqual(160);
      expect(s?.text.endsWith(' Nunca te pediremos PIN ni dinero.')).toBe(true);
      expect(renderChannel(t, worst, 'whatsapp')?.text.endsWith('\n\nPerfil Alto nunca te pedirá tu PIN ni dinero.')).toBe(true);
    }
  });

  it('GSM-7 transliteration keeps ñ é ü ¿ and drops emoji', () => {
    expect(toGsm7('á í ó ú Á «hola» ñ é ü ¿qué? 😀 — fin…')).toBe('a i o u A "hola" ñ é ü ¿qué? - fin...');
    expect(gsm7Length('[x]')).toBe(5);
  });

  it('a value containing braces is never expanded again', () => {
    const r = renderChannel(base, { short_link: '{short_link}{short_link}' }, 'whatsapp');
    expect(r?.text.startsWith('Ya tenemos tu resultado: {short_link}{short_link}')).toBe(true);
  });
});
