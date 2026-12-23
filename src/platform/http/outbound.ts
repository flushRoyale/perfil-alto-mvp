// Outbound calls (§3.7): every adapter call goes through a timeout and a per-adapter circuit breaker. A breaker
// opens after 5 consecutive failures, stays open 60 s, then lets ONE half-open probe through. While open, calls fail
// fast with BreakerOpenError (the caller queues the step; the borrower sees "El servicio está lento…"). State
// changes are reported (audit category `system` + A15 when a breaker stays open > 5 min).
import { AppError } from '../../contracts/errors.ts';
import type { Logger } from '../../contracts/platform.ts';
import type { PlatformClock } from '../clock/index.ts';

/** §3.7 timeouts (ms). */
export const ADAPTER_TIMEOUTS = { kyc: 20_000, bancoa: 10_000, messaging: 5_000, signer: 10_000, webhook: 10_000 } as const;
export type AdapterKind = keyof typeof ADAPTER_TIMEOUTS;

export const BREAKER_FAILURES = 5;
export const BREAKER_OPEN_MS = 60_000;
export const BREAKER_ALERT_MS = 5 * 60_000;

export class BreakerOpenError extends AppError {
  constructor(readonly adapter: string) { super('internal', 503, 'err.service_slow', { adapter }); this.name = 'BreakerOpenError'; }
}
export class AdapterTimeoutError extends AppError {
  constructor(readonly adapter: string, readonly timeoutMs: number) { super('internal', 503, 'err.service_slow', { adapter }); this.name = 'AdapterTimeoutError'; }
}

export type BreakerState = 'closed' | 'open' | 'half_open';
export interface BreakerSnapshot { adapter: string; state: BreakerState; failures: number; openedAt: Date | null; openSince: Date | null }

export interface OutboundOptions {
  clock: PlatformClock;
  log?: Logger;
  /** Called on every state change (audit system.breaker.opened / closed). Errors are logged, never thrown. */
  onStateChange?: (adapter: string, state: 'open' | 'closed') => Promise<void>;
  /** Called when a breaker has been open for more than 5 minutes (A15). */
  onProlongedOpen?: (adapter: string, openSince: Date) => Promise<void>;
  failureThreshold?: number;
  openMs?: number;
}

interface Breaker { state: BreakerState; failures: number; openedAt: number | null; openSince: number | null; probing: boolean; alerted: boolean }

export interface Outbound {
  /**
   * Runs `fn` with a timeout (default from ADAPTER_TIMEOUTS by the adapter's kind prefix, e.g. 'webhook:<lender>').
   * `isFailure` decides which errors count toward the breaker (default: all).
   */
  call<T>(adapter: string, fn: (signal: AbortSignal) => Promise<T>, o?: { timeoutMs?: number; isFailure?: (e: unknown) => boolean }): Promise<T>;
  state(adapter: string): BreakerState;
  snapshot(): readonly BreakerSnapshot[];
}

export function timeoutFor(adapter: string): number {
  const kind = adapter.split(':')[0] as AdapterKind;
  return ADAPTER_TIMEOUTS[kind] ?? 10_000;
}

export function createOutbound(o: OutboundOptions): Outbound {
  const threshold = o.failureThreshold ?? BREAKER_FAILURES;
  const openMs = o.openMs ?? BREAKER_OPEN_MS;
  const breakers = new Map<string, Breaker>();
  const get = (a: string): Breaker => {
    let b = breakers.get(a);
    if (!b) { b = { state: 'closed', failures: 0, openedAt: null, openSince: null, probing: false, alerted: false }; breakers.set(a, b); }
    return b;
  };
  const now = (): number => o.clock.now().getTime();
  const report = (adapter: string, state: 'open' | 'closed'): void => {
    o.log?.warn(state === 'open' ? 'outbound.breaker_opened' : 'outbound.breaker_closed', { adapter });
    void o.onStateChange?.(adapter, state).catch((e: unknown) => o.log?.error('outbound.breaker_report_failed', { adapter }, e));
  };
  const current = (b: Breaker): BreakerState => {
    if (b.state === 'open' && b.openedAt !== null && now() - b.openedAt >= openMs) b.state = 'half_open';
    return b.state;
  };

  function onSuccess(adapter: string, b: Breaker): void {
    const was = b.state;
    b.failures = 0;
    b.probing = false;
    if (was !== 'closed') {
      b.state = 'closed'; b.openedAt = null; b.openSince = null; b.alerted = false;
      report(adapter, 'closed');
    }
  }

  function onFailure(adapter: string, b: Breaker): void {
    b.failures++;
    const wasProbe = b.probing;
    b.probing = false;
    if (wasProbe || (b.state === 'closed' && b.failures >= threshold)) {
      const first = b.state === 'closed';
      b.state = 'open';
      b.openedAt = now();
      if (b.openSince === null) b.openSince = b.openedAt;
      if (first) report(adapter, 'open');
      if (!b.alerted && now() - b.openSince >= BREAKER_ALERT_MS) {
        b.alerted = true;
        void o.onProlongedOpen?.(adapter, new Date(b.openSince)).catch((e: unknown) => o.log?.error('outbound.breaker_alert_failed', { adapter }, e));
      }
    }
  }

  return {
    async call(adapter, fn, opts = {}) {
      const b = get(adapter);
      const st = current(b);
      if (st === 'open' || (st === 'half_open' && b.probing)) throw new BreakerOpenError(adapter);
      if (st === 'half_open') b.probing = true;
      const ms = opts.timeoutMs ?? timeoutFor(adapter);
      const ac = new AbortController();
      let timer: { cancel(): void } | null = null;
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = o.clock.setTimer(() => { ac.abort(); reject(new AdapterTimeoutError(adapter, ms)); }, ms);
      });
      try {
        const v = await Promise.race([fn(ac.signal), timeout]);
        onSuccess(adapter, b);
        return v;
      } catch (e) {
        if (opts.isFailure === undefined || opts.isFailure(e) || e instanceof AdapterTimeoutError) onFailure(adapter, b);
        else b.probing = false;
        throw e;
      } finally {
        (timer as { cancel(): void } | null)?.cancel();
      }
    },
    state: (adapter) => current(get(adapter)),
    snapshot: () => [...breakers].map(([adapter, b]) => ({
      adapter, state: current(b), failures: b.failures,
      openedAt: b.openedAt === null ? null : new Date(b.openedAt), openSince: b.openSince === null ? null : new Date(b.openSince),
    })),
  };
}
