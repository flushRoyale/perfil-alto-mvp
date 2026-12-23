import { describe, expect, it } from 'vitest';
import { REDACTED, createLogger, memorySink, redact } from '../../src/platform/logging/index.ts';
import { FakeClock } from '../../src/platform/clock/index.ts';
import { AppError } from '../../src/contracts/errors.ts';

describe('redacting logger (§2.4)', () => {
  it('redacts every key matching phone|ci|name|pin|otp|code|token|secret|amount|income|text', () => {
    const out = redact({
      phone: '+59170000001', fullName: 'Juana', pin: '274915', otp_code: '123456', token: 'cat_x', secret: 's',
      amountCentavos: 125000, income: 1, text: 'hola', ci: '9990012', borrower_id: '0192f0aa-0000-7000-8000-000000000001',
      count: 3, ok: true,
    }) as Record<string, unknown>;
    for (const k of ['phone', 'fullName', 'pin', 'otp_code', 'token', 'secret', 'amountCentavos', 'income', 'text', 'ci']) expect(out[k]).toBe(REDACTED);
    expect(out.borrower_id).toBe('0192f0aa-0000-7000-8000-000000000001');
    expect(out.count).toBe(3);
    expect(out.ok).toBe(true);
  });

  it('masks long digit runs in free strings, never in uuids; bytes and depth are summarized', () => {
    expect(redact({ note: 'CI 9990012 LP' })).toEqual({ note: 'CI ####### LP' });
    expect(redact({ ref: '0192f0aa-0000-7000-8000-000000000001' })).toEqual({ ref: '0192f0aa-0000-7000-8000-000000000001' });
    expect(redact({ b: Buffer.alloc(32) })).toEqual({ b: '[bytes:32]' });
    expect(redact({ a: { b: { c: { d: { e: 1 } } } } })).toEqual({ a: { b: { c: { d: '[depth]' } } } });
  });

  it('writes JSON records with level filtering, child bases and error summaries without stacks by default', () => {
    const sink = memorySink();
    const log = createLogger({ sink, level: 'info', clock: new FakeClock() }).child({ module: 'consent' });
    log.debug('dropped');
    log.info('consent.granted', { consent_id: '0192f0aa-0000-7000-8000-000000000009', phone: '+59170000001' });
    log.error('boom', {}, new AppError('internal', 500, 'err.internal'));
    expect(sink.records).toHaveLength(2);
    expect(sink.records[0]).toEqual({
      at: '2026-10-12T14:00:00.000Z', level: 'info', event: 'consent.granted',
      ids: { module: 'consent', consent_id: '0192f0aa-0000-7000-8000-000000000009', phone: REDACTED },
    });
    expect(sink.records[1]?.err).toEqual({ name: 'AppError', code: 'internal', message: 'internal' });
    expect(JSON.stringify(sink.records)).not.toContain('70000001');
  });
});
