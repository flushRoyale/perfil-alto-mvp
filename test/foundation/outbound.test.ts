// §3.7 adapter timeouts and circuit breakers: 5 consecutive failures open a breaker for 60 s, then one half-open
// probe; state changes are reported, and a breaker open > 5 min raises A15 once.
import { describe, expect, it } from 'vitest';
import { AdapterTimeoutError, BreakerOpenError, createOutbound, timeoutFor } from '../../src/platform/http/outbound.ts';
import { FakeClock } from '../harness/index.ts';

const fail = async (): Promise<never> => { throw new Error('down'); };

describe('outbound breaker', () => {
  it('opens after 5 failures, fails fast, half-opens after 60 s with a single probe and closes on success', async () => {
    const clock = new FakeClock();
    const changes: string[] = [];
    const out = createOutbound({ clock, onStateChange: async (a, s) => { changes.push(`${a}:${s}`); } });
    for (let i = 0; i < 5; i++) await expect(out.call('kyc', fail)).rejects.toThrow('down');
    expect(out.state('kyc')).toBe('open');
    await expect(out.call('kyc', async () => 'x')).rejects.toBeInstanceOf(BreakerOpenError);
    expect(out.state('bancoa')).toBe('closed');                   // one breaker per adapter
    clock.advance('60s');
    expect(out.state('kyc')).toBe('half_open');
    let release: (v: string) => void = () => {};
    const probe = out.call('kyc', () => new Promise<string>((r) => { release = r; }));
    await expect(out.call('kyc', async () => 'y')).rejects.toBeInstanceOf(BreakerOpenError);   // only one probe
    release('ok');
    expect(await probe).toBe('ok');
    expect(out.state('kyc')).toBe('closed');
    expect(changes).toEqual(['kyc:open', 'kyc:closed']);
  });

  it('a failed probe re-opens; open for more than 5 minutes raises the prolonged-open hook once', async () => {
    const clock = new FakeClock();
    const alerts: string[] = [];
    const out = createOutbound({ clock, onProlongedOpen: async (a) => { alerts.push(a); } });
    for (let i = 0; i < 5; i++) await expect(out.call('messaging', fail)).rejects.toThrow();
    for (let i = 0; i < 6; i++) {
      clock.advance('61s');
      await expect(out.call('messaging', fail)).rejects.toThrow('down');
      expect(out.state('messaging')).toBe('open');
    }
    expect(alerts).toEqual(['messaging']);
  });

  it('times out with the adapter timeout (fake clock) and counts it as a failure', async () => {
    const clock = new FakeClock();
    const out = createOutbound({ clock });
    expect(timeoutFor('webhook:0192e001')).toBe(10_000);
    expect(timeoutFor('messaging')).toBe(5_000);
    let aborted = false;
    const p = out.call('messaging', (signal) => new Promise<string>(() => { signal.addEventListener('abort', () => { aborted = true; }); }));
    clock.advance('5s');
    await expect(p).rejects.toBeInstanceOf(AdapterTimeoutError);
    expect(aborted).toBe(true);
    expect(out.snapshot().find((s) => s.adapter === 'messaging')?.failures).toBe(1);
  });

  it('errors the caller marks as non-failures (e.g. a 4xx) do not trip the breaker', async () => {
    const out = createOutbound({ clock: new FakeClock() });
    for (let i = 0; i < 10; i++) await expect(out.call('signer', fail, { isFailure: () => false })).rejects.toThrow();
    expect(out.state('signer')).toBe('closed');
  });
});
