import { describe, expect, it } from 'vitest';
import {
  ERR_ES, MESSAGE_FOOTER_ES, SCAM_FOOTER_ES, formatDateEs, formatDateTimeEs, formatMoneyEs, formatMonthEs, formatMonthListEs,
  formatTimeEs, messageEs, tierLabelEs,
} from '../../src/platform/i18n/es.ts';
import type { ErrorCode } from '../../src/contracts/errors.ts';
import type { IsoDate } from '../../src/contracts/primitives.ts';

describe('shared Spanish vocabulary (§10.11)', () => {
  it('formats money, dates and times like the copy guidelines', () => {
    expect(formatMoneyEs({ centavos: 125000 })).toBe('Bs 1.250');
    expect(formatMoneyEs(125050)).toBe('Bs 1.250,50');
    expect(formatMoneyEs(94000)).toBe('Bs 940');
    expect(formatMoneyEs(1_000_000_000)).toBe('Bs 10.000.000');
    expect(() => formatMoneyEs(12.5)).toThrow();
    const d = new Date('2026-10-12T14:32:05.123Z');
    expect(formatDateEs(d)).toBe('12/10/2026');
    expect(formatDateEs('2026-10-19' as IsoDate)).toBe('19/10/2026');
    expect(formatTimeEs(d)).toBe('10:32');
    expect(formatDateTimeEs(d)).toBe('12/10/2026 10:32');
    expect(formatMonthEs('2026-05')).toBe('mayo de 2026');
    expect(formatMonthListEs(['2026-06', '2026-05'])).toBe('mayo y junio de 2026');
    expect(formatMonthListEs(['2025-12', '2026-01'])).toBe('diciembre de 2025 y enero de 2026');
  });

  it('has tier labels, the scam footers and a message for every error code', () => {
    expect(tierLabelEs('verified')).toBe('Verificado');
    expect(tierLabelEs('self_reported')).toBe('Declarado por ti');
    expect(tierLabelEs('self_reported', 'document_attached')).toBe('Declarado, con documento');
    expect(SCAM_FOOTER_ES).toBe('Nunca te pediremos tu PIN ni dinero para «desbloquear» un crédito.');
    expect(MESSAGE_FOOTER_ES.whatsapp).toBe('\n\nPerfil Alto nunca te pedirá tu PIN ni dinero.');
    expect(MESSAGE_FOOTER_ES.sms).toBe(' Nunca te pediremos PIN ni dinero.');
    const codes: ErrorCode[] = ['validation.failed', 'auth.pin_weak', 'not_found', 'internal', 'conflict'];
    for (const c of codes) expect(ERR_ES[`err.${c}`]).toBeTruthy();
    expect(messageEs('err.auth.pin_weak')).toBe('Ese PIN es muy fácil de adivinar. Elige otro.');
    expect(messageEs('err.not_found')).toBe('No encontramos esta página.');
    expect(messageEs('err.unknown_key')).toBe('Algo salió mal. Intenta otra vez en unos minutos.');
  });
});
