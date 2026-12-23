// Shared dependencies and small helpers of the borrower authentication primitives (§6.1). Pages that use them
// belong to `onboarding` / `selfservice`; the foundation owns /s/confirmar/:id, /salir, /_marcar-equipo and /r/:code.
import type { Context } from 'hono';
import type { Kms } from '../../../contracts/adapters.ts';
import type { AppEnv } from '../../../contracts/http.ts';
import type { AlertService, Claims, EventBus, FraudFlagService, Logger, PlaneHandle } from '../../../contracts/platform.ts';
import type { PlatformAuditService } from '../../audit/service.ts';
import type { PlatformClock } from '../../clock/index.ts';
import type { BusinessDefaults } from '../../config/schema.ts';
import type { PlatformFieldCrypto } from '../../crypto/field.ts';
import type { PlatformIdService } from '../../ids/index.ts';
import type { PlatformNotifyService } from '../../notify/service.ts';
import type { PlatformBotGuard } from '../../security/botGuard.ts';

export interface BorrowerAuthDeps {
  /** The web plane (borrowers live on the plane the web listener serves, §3.3). */
  plane: () => PlaneHandle;
  /** KMS of the web plane (PIN pepper, session/marker HMACs). */
  kms: () => Kms;
  crypto: PlatformFieldCrypto;
  clock: PlatformClock;
  ids: PlatformIdService;
  audit: PlatformAuditService;
  notify: PlatformNotifyService;
  /** Bus bound to producer 'foundation'. */
  events: EventBus;
  botGuard: PlatformBotGuard;
  origins: { web: string; partner: string; console: string };
  launchMode: 'dev' | 'staging' | 'pilot';
  defaults: BusinessDefaults;
  pinProfile: 'default' | 'test';
  clientIp: (c: Context<AppEnv>) => string;
  alerts?: Pick<AlertService, 'raise'>;
  fraud?: Pick<FraudFlagService, 'raise'>;
  /** ops.mode = contingency (§3.7): OTP validity 10 min, resend 120 s. */
  contingency?: () => boolean;
  log?: Logger;
}

/** Coarse UA family (browser/OS); a change mid-session kills the session (A05-b). Never stored in full. */
export function uaFamily(ua: string | undefined): string {
  const s = ua ?? '';
  const os = /Android/i.test(s) ? 'android' : /iPhone|iPad|iPod/i.test(s) ? 'ios' : /Windows/i.test(s) ? 'windows'
    : /Mac OS X|Macintosh/i.test(s) ? 'mac' : /Linux/i.test(s) ? 'linux' : 'other';
  const br = /SamsungBrowser/i.test(s) ? 'samsung' : /Edg\//.test(s) ? 'edge' : /Firefox\//.test(s) ? 'firefox'
    : /Chrome\/|CriOS\//.test(s) ? 'chrome' : /Safari\//.test(s) ? 'safari' : 'other';
  return `${br}/${os}`;
}

export const phoneHint = (e164: string): string => `***${e164.slice(-2)}`;

/** app_auth claims for a request (pre-auth flows; `flow_id` when known). */
export function authClaims(c: Context<AppEnv>, flowId?: string): Claims {
  return { request_id: c.var.requestId, ...(flowId ? { flow_id: flowId } : {}) };
}

export function systemClaims(c: Context<AppEnv> | null, job: string): Claims {
  return { request_id: c?.var.requestId ?? `req_${job}`, job };
}

/** HMAC of the client IP prefix with today's key (velocity keys and *_ip_hmac columns, §5.4). */
export function ipHmacOf(d: BorrowerAuthDeps, c: Context<AppEnv>): Buffer | null {
  try { return d.crypto.bidxFor(d.plane().id, 'ip', d.clientIp(c)); } catch { return null; }
}

export const keyHex = (b: Buffer | null): string => (b ? b.toString('hex').slice(0, 32) : 'none');
