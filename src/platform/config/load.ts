// Config loading and boot refusals (§3.6 step 1, §5.11). Boot exits 78 (EX_CONFIG) on any refusal.
// Only LAUNCH_MODE and VAULT_DIR may carry deployment choices that matter for security; no secret is ever
// read from env or config (keys live in the vault).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PlatformServices } from '../../contracts/platform.ts';
import type { PlaneId } from '../../contracts/primitives.ts';
import { MODULE_KEYS, type ModuleKey } from '../../contracts/vocab.ts';
import type { LogLevel } from '../logging/index.ts';
import { DEFAULT_BUSINESS, DEFAULT_CONTROL, DEFAULT_PLANES, DEFAULT_PORTS, DEFAULT_WEB_PLANE, PLATFORM_ENV_VARS } from './defaults.ts';
import { KNOWN_PLANES, planeConfigProblems } from './planes.ts';
import { RETENTION } from './retention.ts';
import { LAUNCH_MODES, type AppConfig, type ConfigOverrides, type DataPlaneConfig, type LaunchMode, type ProvidersConfig } from './schema.ts';

export const BOOT_REFUSAL_EXIT_CODE = 78;

/** Boot refused (exit 78). `reasons` are operator-facing English lines (never secrets). */
export class BootRefusalError extends Error {
  readonly exitCode = BOOT_REFUSAL_EXIT_CODE;
  constructor(readonly reasons: readonly string[]) {
    super(`boot refused:\n${reasons.map((r) => `  - ${r}`).join('\n')}`);
    this.name = 'BootRefusalError';
  }
}

/** Repository root, derived from this file (src/platform/config/load.ts). */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Directories that may never hold the vault or plane data (§5.11, NN-3). */
export const FORBIDDEN_DATA_PARENTS = ['src', 'content', 'db', 'static', 'docs', 'test'] as const;

// ── key-material detection (§5.11) ───────────────────────────────────────────────────────────────
const PEM = /-----BEGIN/;
const KEYISH_NAME = /key|secret|pass|token/i;
const B64_OR_HEX = /^(?:[A-Za-z0-9+/_-]{32,}={0,2}|[0-9a-fA-F]{32,})$/;

/** True for a PEM block anywhere, or a ≥ 32-char base64/hex value under a key/secret/pass/token name. */
export function looksLikeKeyMaterial(name: string, value: string): boolean {
  return PEM.test(value) || (KEYISH_NAME.test(name) && B64_OR_HEX.test(value.trim()));
}

/** Paths (never values) of key-material-looking entries in a config tree. */
export function keyMaterialPaths(tree: unknown, prefix = ''): string[] {
  const out: string[] = [];
  const walk = (v: unknown, p: string, name: string): void => {
    if (typeof v === 'string') { if (looksLikeKeyMaterial(name, v)) out.push(p); return; }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${p}[${i}]`, name)); return; }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, p ? `${p}.${k}` : k, k);
  };
  walk(tree, prefix, prefix);
  return out;
}

/** Env vars the platform reads (plus any PERFILALTO_*): the only ones that could carry config. */
export function platformEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if ((PLATFORM_ENV_VARS as readonly string[]).includes(k) || k.startsWith('PERFILALTO_')) out[k] = v;
  }
  return out;
}

function insideForbidden(rootDir: string, dir: string): string | null {
  const rel = path.relative(rootDir, path.resolve(dir));
  if (rel === '') return '.';
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const first = rel.split(path.sep)[0] as string;
  return (FORBIDDEN_DATA_PARENTS as readonly string[]).includes(first) ? `${first}/` : null;
}

function oneOf<T extends string>(name: string, value: string | undefined, allowed: readonly T[], fallback: T, problems: string[]): T {
  if (value === undefined || value === '') return fallback;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  problems.push(`${name}=${value} is not one of ${allowed.join(', ')}`);
  return fallback;
}

function expand(dir: string | undefined, varDir: string, vaultDir: string, rootDir: string): string | undefined {
  if (dir === undefined) return undefined;
  return path.resolve(rootDir, dir.replace(/^\$VAR(?=\/|$)/, varDir).replace(/^\$VAULT(?=\/|$)/, vaultDir));
}

const CIDR = /^(?:\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}|[0-9a-fA-F:]+\/\d{1,3})$/;

export interface LoadConfigInput {
  env?: Readonly<Record<string, string | undefined>>;
  rootDir?: string;
  argv?: readonly string[];
  /** Programmatic overrides (tests, tools); applied after the optional PERFILALTO_CONFIG JSON file. */
  overrides?: ConfigOverrides;
}

/**
 * Builds and validates the configuration. Throws BootRefusalError listing every refusal reason:
 * key material in env/config, vault or plane data inside the source tree, a too-open vault root, pilot with
 * LocalKms / mocks / devtools / the dev signer / the test Argon2 profile, invalid planes or defaults.
 * (Vault file permissions are checked again in detail by LocalKms.open; DB-backed refusals run later in boot.)
 */
export function loadConfig(input: LoadConfigInput = {}): AppConfig {
  const problems: string[] = [];
  const env = platformEnv(input.env ?? process.env);
  const rootDir = path.resolve(input.rootDir ?? REPO_ROOT);
  const argv = input.argv ?? process.argv.slice(2);

  for (const [k, v] of Object.entries(env)) if (looksLikeKeyMaterial(k, v)) problems.push(`env ${k} looks like key material (keys live only in the vault)`);

  let file: ConfigOverrides = {};
  if (env.PERFILALTO_CONFIG) {
    try {
      file = JSON.parse(fs.readFileSync(path.resolve(rootDir, env.PERFILALTO_CONFIG), 'utf8')) as ConfigOverrides;
    } catch {
      problems.push(`PERFILALTO_CONFIG ${env.PERFILALTO_CONFIG} is not a readable JSON file`);
    }
    for (const p of keyMaterialPaths(file)) problems.push(`config file value ${p} looks like key material`);
  }
  for (const p of keyMaterialPaths(input.overrides ?? {})) problems.push(`config override ${p} looks like key material`);
  const o: ConfigOverrides = { ...file, ...(input.overrides ?? {}) };

  const launchMode = o.launchMode ?? oneOf<LaunchMode>('LAUNCH_MODE', env.LAUNCH_MODE, LAUNCH_MODES, 'dev', problems);
  const nodeEnv = o.nodeEnv ?? env.NODE_ENV ?? 'development';
  const varDir = path.resolve(rootDir, o.varDir ?? env.VAR_DIR ?? 'var');
  const vaultDir = path.resolve(rootDir, o.vaultDir ?? env.VAULT_DIR ?? path.join(varDir, 'vault'));

  const offsetRaw = env.PORT_OFFSET ?? '0';
  const portOffset = o.portOffset ?? (/^\d{1,5}$/.test(offsetRaw) ? Number(offsetRaw) : (problems.push(`PORT_OFFSET=${offsetRaw} is not a number`), 0));
  const ports = o.ports
    ? { ...DEFAULT_PORTS, ...o.ports }
    : (Object.fromEntries(Object.entries(DEFAULT_PORTS).map(([k, v]) => [k, v + portOffset])) as unknown as AppConfig['ports']);
  for (const [k, v] of Object.entries(ports)) if (!Number.isInteger(v) || v < 0 || v > 65535) problems.push(`port ${k}=${String(v)} out of range`);

  const https = launchMode !== 'dev' || argv.includes('--https') || env.HTTPS === 'true';
  const scheme = https ? 'https' : 'http';
  const origins = {
    web: `${scheme}://localhost:${ports.web}`, partner: `${scheme}://localhost:${ports.partner}`,
    console: `${scheme}://localhost:${ports.console}`, api: `https://localhost:${ports.api}`, ...(o.origins ?? {}),
  };

  const planes: DataPlaneConfig[] = (o.planes ?? DEFAULT_PLANES).map((p) => {
    const out: DataPlaneConfig = { id: p.id, country: p.country, profile: p.profile, enabled: p.enabled };
    if (p.region !== undefined) out.region = p.region;
    const db = expand(p.dbDir, varDir, vaultDir, rootDir);
    const ob = expand(p.objectsDir, varDir, vaultDir, rootDir);
    const va = expand(p.vaultDir, varDir, vaultDir, rootDir);
    if (db) out.dbDir = db;
    if (ob) out.objectsDir = ob;
    if (va) out.vaultDir = va;
    return out;
  });
  const controlIn = { ...DEFAULT_CONTROL, ...(o.control ?? {}) };
  const control = {
    dbDir: expand(controlIn.dbDir, varDir, vaultDir, rootDir) as string,
    objectsDir: expand(controlIn.objectsDir, varDir, vaultDir, rootDir) as string,
    vaultDir: expand(controlIn.vaultDir, varDir, vaultDir, rootDir) as string,
  };
  const webPlane = o.webPlane ?? oneOf<PlaneId>('WEB_PLANE', env.WEB_PLANE, KNOWN_PLANES, DEFAULT_WEB_PLANE, problems);

  const providers: ProvidersConfig = {
    kyc: oneOf('KYC_PROVIDER', env.KYC_PROVIDER, ['mock', 'vendor'] as const, 'mock', problems),
    messaging: oneOf('MESSAGING_PROVIDER', env.MESSAGING_PROVIDER, ['mock', 'provider'] as const, 'mock', problems),
    signer: oneOf('SIGNER', env.SIGNER, ['dev_p12', 'agetic', 'private_certifier'] as const, 'dev_p12', problems),
    malwareScanner: oneOf('MALWARE_SCANNER', env.MALWARE_SCANNER, ['heuristic', 'engine'] as const, 'heuristic', problems),
    bancoaCore: oneOf('BANCOA_CORE', env.BANCOA_CORE, ['mock', 'bancoa'] as const, 'mock', problems),
    ...(o.providers ?? {}),
  };
  const kms = { provider: oneOf('KMS_PROVIDER', env.KMS_PROVIDER, ['local', 'cloud'] as const, 'local', problems), ...(o.kms ?? {}) };
  const devtools = { enabled: launchMode === 'dev' && env.DEVTOOLS !== 'false', ...(o.devtools ?? {}) };
  const pinArgon2Profile = o.pinArgon2Profile ?? oneOf('PIN_ARGON2_PROFILE', env.PIN_ARGON2_PROFILE, ['default', 'test'] as const, 'default', problems);
  const trustProxyCidrs = o.trustProxyCidrs ?? (env.TRUST_PROXY_CIDRS ? env.TRUST_PROXY_CIDRS.split(',').map((s) => s.trim()).filter(Boolean) : []);
  for (const c of trustProxyCidrs) if (!CIDR.test(c)) problems.push(`TRUST_PROXY_CIDRS entry ${c} is not a CIDR`);
  const logLevel = o.logLevel ?? oneOf<LogLevel>('LOG_LEVEL', env.LOG_LEVEL, ['debug', 'info', 'warn', 'error'], nodeEnv === 'test' ? 'warn' : 'info', problems);
  const defaults = { ...DEFAULT_BUSINESS, ...(o.defaults ?? {}) };
  const modules = Object.fromEntries(MODULE_KEYS.map((k) => [k, { ...((o.modules as Record<ModuleKey, Record<string, unknown>> | undefined)?.[k] ?? {}) }])) as AppConfig['modules'];

  const cfg: AppConfig = {
    launchMode, nodeEnv, rootDir, varDir, vaultDir, https, portOffset, ports,
    bind: { web: '0.0.0.0', partner: '0.0.0.0', console: '127.0.0.1', api: '0.0.0.0', devtools: '127.0.0.1', ...(o.bind ?? {}) } as AppConfig['bind'],
    origins, planes, control, webPlane, kms, providers, devtools, pinArgon2Profile, trustProxyCidrs,
    partnerRequireDeviceCert: o.partnerRequireDeviceCert ?? env.PARTNER_REQUIRE_DEVICE_CERT === 'true',
    logLevel, defaults, retention: RETENTION, modules,
  };

  problems.push(...bootRefusals(cfg));
  if (problems.length) throw new BootRefusalError(problems);
  return cfg;
}

/** The `config` view handed to modules through PlatformServices (§20.2). */
export function platformConfigView(cfg: AppConfig): PlatformServices['config'] {
  return { launchMode: cfg.launchMode, webOrigin: cfg.origins.web, partnerOrigin: cfg.origins.partner, consoleOrigin: cfg.origins.console, apiBaseUrl: cfg.origins.api };
}

/** Refusals that need only the configuration (§3.6 step 7 config part, §5.11). */
export function bootRefusals(cfg: AppConfig): string[] {
  const r: string[] = [];
  const where = insideForbidden(cfg.rootDir, cfg.vaultDir);
  if (where) r.push(`VAULT_DIR ${cfg.vaultDir} lies inside ${where} (§5.11)`);
  for (const p of cfg.planes) for (const k of ['dbDir', 'objectsDir', 'vaultDir'] as const) {
    const d = p[k];
    const w = d ? insideForbidden(cfg.rootDir, d) : null;
    if (w) r.push(`${p.id}.${k} lies inside ${w}`);
  }
  for (const k of ['dbDir', 'objectsDir', 'vaultDir'] as const) {
    const w = insideForbidden(cfg.rootDir, cfg.control[k]);
    if (w) r.push(`control.${k} lies inside ${w}`);
  }
  if (fs.existsSync(cfg.vaultDir)) {
    const st = fs.lstatSync(cfg.vaultDir);
    if (st.isSymbolicLink() || !st.isDirectory()) r.push(`VAULT_DIR ${cfg.vaultDir} is not a real directory`);
    else if ((st.mode & 0o077) !== 0) r.push(`vault permissions too wide: ${cfg.vaultDir} has mode ${(st.mode & 0o777).toString(8)} (want 0700)`);
  }
  r.push(...planeConfigProblems(cfg.planes, cfg.control, cfg.webPlane));
  if (cfg.defaults.consentDefaultDays < 1 || cfg.defaults.consentDefaultDays > 90) r.push('defaults.consentDefaultDays must be 1–90 (CHECK ≤ 90)');
  if (cfg.defaults.newDeviceCoolingOffHours < 24) r.push('defaults.newDeviceCoolingOffHours may not go below the 24 h DB floor');
  if (cfg.launchMode === 'pilot') {
    if (cfg.kms.provider === 'local') r.push('LAUNCH_MODE=pilot with LocalKms: pilot needs the cloud KMS implementation (§5.11)');
    if (cfg.providers.kyc === 'mock') r.push('LAUNCH_MODE=pilot with the mock KYC vendor');
    if (cfg.providers.messaging === 'mock') r.push('LAUNCH_MODE=pilot with the mock messaging provider');
    if (cfg.providers.bancoaCore === 'mock') r.push('LAUNCH_MODE=pilot with the mock Banco A core');
    if (cfg.providers.malwareScanner === 'heuristic') r.push('LAUNCH_MODE=pilot with the heuristic (mock) malware scanner');
    if (cfg.providers.signer === 'dev_p12') r.push('LAUNCH_MODE=pilot with the dev P12 signer ("firma NO certificada")');
    if (cfg.devtools.enabled) r.push('LAUNCH_MODE=pilot with devtools enabled');
    if (cfg.pinArgon2Profile === 'test') r.push('PIN_ARGON2_PROFILE=test is not allowed in pilot (§5.5)');
  }
  return r;
}
