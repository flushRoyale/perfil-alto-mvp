// Display language (DESIGN §27.7): cookie > Accept-Language > es; localized() copy resolves per request (also through
// module-level references to nested objects); English formats; every Spanish key has an English twin.
import { describe, expect, it } from 'vitest';
import { ERR_EN } from '../../src/platform/i18n/en.ts';
import { ERR_ES } from '../../src/platform/i18n/es.ts';
import {
  BUTTONS, formatDate, formatDateTime, formatMoney, formatMonth, formatMonthList, joinList, localized, message, scopeLabel, storedText,
  registerStoredText, withLang,
} from '../../src/platform/i18n/index.ts';
import { currentLang, resolveLang } from '../../src/platform/i18n/lang.ts';
import { COPY_EN as CONSENT_EN } from '../../src/modules/consent/copy.en.ts';
import { COPY_ES as CONSENT_ES } from '../../src/modules/consent/copy.es.ts';
import { COPY_EN as LENDER_EN } from '../../src/modules/lender/copy.en.ts';
import { COPY_ES as LENDER_ES } from '../../src/modules/lender/copy.es.ts';
import { COPY_EN as ONBOARDING_EN } from '../../src/modules/onboarding/copy.en.ts';
import { COPY_ES as ONBOARDING_ES } from '../../src/modules/onboarding/copy.es.ts';
import { COPY_EN as PROFILE_EN } from '../../src/modules/profile/copy.en.ts';
import { COPY_ES as PROFILE_ES } from '../../src/modules/profile/copy.es.ts';
import { COPY_EN as SELFSERVICE_EN } from '../../src/modules/selfservice/copy.en.ts';
import { COPY_ES as SELFSERVICE_ES } from '../../src/modules/selfservice/copy.es.ts';

/** Every leaf path of a copy object, with the type of its value. */
function shape(o: unknown, at = ''): string[] {
  if (Array.isArray(o)) return [`${at}[${o.length}]`];
  if (typeof o === 'object' && o !== null) return Object.keys(o).sort().flatMap((k) => shape((o as Record<string, unknown>)[k], `${at}.${k}`));
  return [`${at}:${typeof o}`];
}

describe('resolveLang', () => {
  it('cookie wins, then the first supported Accept-Language tag by q, else Spanish', () => {
    expect(resolveLang('en', 'es-BO,es;q=0.9')).toBe('en');
    expect(resolveLang('es', 'en-US,en;q=0.9')).toBe('es');
    expect(resolveLang(undefined, 'en-US,en;q=0.9')).toBe('en');
    expect(resolveLang(undefined, 'es-BO,en;q=0.5')).toBe('es');
    expect(resolveLang(undefined, 'fr-FR,en;q=0.8,es;q=0.7')).toBe('en');
    expect(resolveLang(undefined, 'es;q=0.2,en;q=0.9')).toBe('en');
    expect(resolveLang(undefined, 'en;q=0,fr')).toBe('es');
    expect(resolveLang('xx', 'de-DE')).toBe('es');
    expect(resolveLang(undefined, undefined)).toBe('es');
  });
});

describe('localized copy', () => {
  const COPY = localized({ a: { b: 'hola', list: ['uno', 'dos'], f: (n: number) => `${n} días` } }, { a: { b: 'hello', list: ['one', 'two'], f: (n: number) => `${n} days` } });
  const A = COPY.a;                                                   // captured at "module level"

  it('resolves per request, also through a captured nested object', () => {
    expect(currentLang()).toBe('es');
    expect(A.b).toBe('hola');
    expect(withLang('en', () => A.b)).toBe('hello');
    expect(withLang('en', () => A.list.map((x) => x.toUpperCase()).join(' '))).toBe('ONE TWO');
    expect(withLang('en', () => A.f(3))).toBe('3 days');
    expect(withLang('en', () => Object.keys(A))).toEqual(['b', 'list', 'f']);
    expect(withLang('es', () => BUTTONS.logout)).toBe('Salir');
    expect(withLang('en', () => BUTTONS.logout)).toBe('Sign out');
  });

  it('keeps the language across awaits', async () => {
    const r = await withLang('en', async () => { await new Promise((ok) => setTimeout(ok, 1)); return A.b; });
    expect(r).toBe('hello');
  });

  it('every module copy has the same keys in English as in Spanish', () => {
    for (const [es, en] of [[CONSENT_ES, CONSENT_EN], [LENDER_ES, LENDER_EN], [ONBOARDING_ES, ONBOARDING_EN], [PROFILE_ES, PROFILE_EN], [SELFSERVICE_ES, SELFSERVICE_EN]] as const) {
      expect(shape(en)).toEqual(shape(es));
    }
  });

  it('every error message key has an English text', () => {
    expect(Object.keys(ERR_EN).sort()).toEqual(Object.keys(ERR_ES).sort());
    expect(withLang('en', () => message('err.auth.pin_invalid'))).toBe('The PIN is not correct. Try again.');
    expect(withLang('en', () => message('err.nope'))).toBe(ERR_EN['err.internal']);
    expect(message('err.auth.pin_invalid')).toBe('El PIN no es correcto. Intenta otra vez.');
  });

  it('stored Spanish text is shown in English only when registered', () => {
    registerStoredText('Texto guardado', 'Stored text');
    expect(withLang('en', () => storedText('Texto guardado'))).toBe('Stored text');
    expect(withLang('en', () => storedText('Otro texto'))).toBe('Otro texto');
    expect(storedText('Texto guardado')).toBe('Texto guardado');
  });
});

describe('formats', () => {
  const at = new Date('2026-10-12T14:32:00Z');                       // 10:32 in La Paz (UTC-4)
  it('Spanish by default, English inside an English request', () => {
    expect(formatMoney(125050)).toBe('Bs 1.250,50');
    expect(withLang('en', () => formatMoney(125050))).toBe('Bs 1,250.50');
    expect(withLang('en', () => formatMoney(-1250000))).toBe('-Bs 12,500');
    expect(formatDate(at)).toBe('12/10/2026');
    expect(withLang('en', () => formatDate(at))).toBe('12 Oct 2026');
    expect(withLang('en', () => formatDate('2026-03-05' as never))).toBe('5 Mar 2026');
    expect(withLang('en', () => formatDateTime(at))).toBe('12 Oct 2026 10:32');
    expect(formatMonth('2026-05')).toBe('mayo de 2026');
    expect(withLang('en', () => formatMonth('2026-05'))).toBe('May 2026');
    expect(withLang('en', () => formatMonthList(['2026-06', '2026-05']))).toBe('May and June 2026');
    expect(withLang('en', () => joinList(['a', 'b', 'c']))).toBe('a, b and c');
    expect(joinList(['a', 'b'])).toBe('a y b');
    expect(withLang('en', () => scopeLabel('essentials:self_reported'))).toBe('Your household expenses');
  });
});
