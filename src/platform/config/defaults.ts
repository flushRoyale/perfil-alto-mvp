// Default configuration (§3.1 ports, §3.3 planes, §26.1 defaults). Values marked "confirm" are open decisions.
import type { PlaneId } from '../../contracts/primitives.ts';
import type { BusinessDefaults, DataPlaneConfig, PortsConfig } from './schema.ts';

export const DEFAULT_PORTS: PortsConfig = { web: 3000, partner: 3100, console: 3200, api: 8443, devtools: 3900, mockBancoA: 3300, httpRedirect: 80 };

/** Plane table of §3.3; `$VAR` is replaced by VAR_DIR at load time. Disabled planes are never instantiated. */
export const DEFAULT_PLANES: readonly DataPlaneConfig[] = [
  { id: 'BO-B', country: 'BO', profile: 'B', enabled: true, region: 'dev-local',
    dbDir: '$VAR/data/bo-b/pg', objectsDir: '$VAR/data/bo-b/objects', vaultDir: '$VAULT/bo-b' },
  { id: 'BO-A', country: 'BO', profile: 'A', enabled: false },   // later (property titles)
  { id: 'PY-B', country: 'PY', profile: 'B', enabled: false },   // later
];

export const DEFAULT_CONTROL = { dbDir: '$VAR/data/control/pg', objectsDir: '$VAR/data/control/objects', vaultDir: '$VAULT/control' };

export const DEFAULT_WEB_PLANE: PlaneId = 'BO-B';

/** Business defaults (§26.1). Confirm with counsel or Banco A before pilot. */
export const DEFAULT_BUSINESS: BusinessDefaults = {
  consentDefaultDays: 30,
  certificateValidityDays: 30,
  newDeviceCoolingOffHours: 24,
  lockout: { firstAfter: 5, thenEvery: 3, lockMinutes: [15, 60, 1440], recoveryAfterLevel: 3 },   // §6.1 ladder 5 / +3 / +3 / +3
  otp: { validityMinutes: 5, resendSeconds: 60, contingencyValidityMinutes: 10, contingencyResendSeconds: 120, attemptsPerChallenge: 5 },
  kycAcceptExpiredDays: 0,
  officerScope: 'branch',
  exportsEnabled: false,
  complaints: { ackBusinessDays: 1, responseBusinessDays: 5, maxExtensionBusinessDays: 5 },   // AS9
};

/** Environment variables the platform reads. Only these (and PERFILALTO_*) are scanned for key material (§5.11). */
export const PLATFORM_ENV_VARS = [
  'LAUNCH_MODE', 'NODE_ENV', 'VAR_DIR', 'VAULT_DIR', 'PORT_OFFSET', 'WEB_PLANE', 'HTTPS', 'KYC_PROVIDER', 'MESSAGING_PROVIDER',
  'SIGNER', 'MALWARE_SCANNER', 'BANCOA_CORE', 'KMS_PROVIDER', 'PIN_ARGON2_PROFILE', 'TRUST_PROXY_CIDRS', 'PARTNER_REQUIRE_DEVICE_CERT',
  'DEVTOOLS', 'LOG_LEVEL', 'PERFILALTO_CONFIG',
] as const;
