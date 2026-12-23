// Configuration schema (§3.3, §3.6, §5.11, §26.1). Built by load.ts from defaults + optional JSON file + env.
// No secret ever lives here: keys are in the vault (§5.11).
import type { PlaneId } from '../../contracts/primitives.ts';
import type { ModuleKey } from '../../contracts/vocab.ts';
import type { LogLevel } from '../logging/index.ts';
import type { RETENTION } from './retention.ts';

export type LaunchMode = 'dev' | 'staging' | 'pilot';
export const LAUNCH_MODES: readonly LaunchMode[] = ['dev', 'staging', 'pilot'];

/** A data plane: one country × profile, its own DB, object root and vault (§3.3). */
export interface DataPlaneConfig {
  id: PlaneId;
  country: 'BO' | 'PY';
  profile: 'A' | 'B';
  enabled: boolean;
  region?: string;
  /** Absolute paths after load ($VAR expanded). A disabled plane has none. */
  dbDir?: string;
  objectsDir?: string;
  vaultDir?: string;
}

export interface ControlPlaneConfig { dbDir: string; objectsDir: string; vaultDir: string }

/** `httpRedirect` (staging/pilot only): the plain-HTTP listener that only redirects to the HTTPS web origin (§5.10 "HTTP :80 only redirects"). */
export interface PortsConfig { web: number; partner: number; console: number; api: number; devtools: number; mockBancoA: number; httpRedirect: number }

export interface ProvidersConfig {
  /** KYC_PROVIDER: the mock honors scenarios only outside pilot (§1.2). */
  kyc: 'mock' | 'vendor';
  messaging: 'mock' | 'provider';
  /** SIGNER (§26.1): dev_p12 is visibly "NO CERTIFICADA" and refused in pilot. */
  signer: 'dev_p12' | 'agetic' | 'private_certifier';
  malwareScanner: 'heuristic' | 'engine';
  bancoaCore: 'mock' | 'bancoa';
}

/** "Other configurable defaults" (§26.1), all "confirm with counsel or Banco A". */
export interface BusinessDefaults {
  consentDefaultDays: number;                 // 30; CHECK ≤ 90
  certificateValidityDays: number;            // 30
  newDeviceCoolingOffHours: number;           // 24 (DB CHECK floor)
  lockout: { firstAfter: number; thenEvery: number; lockMinutes: readonly number[]; recoveryAfterLevel: number };
  otp: { validityMinutes: number; resendSeconds: number; contingencyValidityMinutes: number; contingencyResendSeconds: number; attemptsPerChallenge: number };
  kycAcceptExpiredDays: number;               // 0
  officerScope: 'branch' | 'lender';
  exportsEnabled: boolean;                    // off
  complaints: { ackBusinessDays: number; responseBusinessDays: number; maxExtensionBusinessDays: number };   // AS9
}

export interface AppConfig {
  launchMode: LaunchMode;
  nodeEnv: string;
  /** Repository root (absolute). */
  rootDir: string;
  /** VAR_DIR (default <root>/var): vault, data, backups, certs, logs, test-cache. */
  varDir: string;
  /** VAULT_DIR (default <var>/vault). Must lie outside src/, content/, db/, static/, docs/, test/ (§5.11). */
  vaultDir: string;
  /** HTTPS + HSTS on the web listeners (dev --https, staging, pilot). The api listener is always HTTPS + mTLS. */
  https: boolean;
  portOffset: number;
  ports: PortsConfig;
  bind: { web: string; partner: string; console: '127.0.0.1'; api: string; devtools: '127.0.0.1' };
  /** Public origins; `api` is the base for RFC 9421 @target-uri (§8.5). */
  origins: { web: string; partner: string; console: string; api: string };
  planes: readonly DataPlaneConfig[];
  control: ControlPlaneConfig;
  /** WEB_PLANE: the plane the borrower web listener serves (§3.3). */
  webPlane: PlaneId;
  kms: { provider: 'local' | 'cloud' };
  providers: ProvidersConfig;
  /** Devtools listener (127.0.0.1:3900): dev only (§3.1). */
  devtools: { enabled: boolean };
  /** PIN_ARGON2_PROFILE: 'test' (m=8192, t=1) only when LAUNCH_MODE ≠ pilot (§5.5). */
  pinArgon2Profile: 'default' | 'test';
  /** TRUST_PROXY_CIDRS: X-Forwarded-For is ignored unless set (§8.6). */
  trustProxyCidrs: readonly string[];
  /** PARTNER_REQUIRE_DEVICE_CERT (§9.11). */
  partnerRequireDeviceCert: boolean;
  logLevel: LogLevel;
  defaults: BusinessDefaults;
  retention: typeof RETENTION;
  /** `modules.<key>.*` subtree handed to each module as ModuleContext.config. */
  modules: { readonly [K in ModuleKey]: Readonly<Record<string, unknown>> };
}

/** Deep partial used for JSON config files and programmatic overrides (tests, tools). */
export type ConfigOverrides = {
  [K in keyof AppConfig]?: AppConfig[K] extends readonly unknown[] ? AppConfig[K]
    : AppConfig[K] extends object ? { [P in keyof AppConfig[K]]?: AppConfig[K][P] } : AppConfig[K];
};
