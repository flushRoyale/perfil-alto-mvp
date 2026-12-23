import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PlaneDisabledError } from '../../src/contracts/errors.ts';
import type { PlaneHandle } from '../../src/contracts/platform.ts';
import {
  BOOT_REFUSAL_EXIT_CODE, BootRefusalError, REPO_ROOT, RETENTION, addYearsUtc, createPlaneRegistry, deleteAfterFor, keyMaterialPaths, loadConfig, platformConfigView,
  looksLikeKeyMaterial, retainUntilFor, sharedKeyProblems, type LoadConfigInput,
} from '../../src/platform/config/index.ts';
import { LocalKms } from '../../src/platform/kms/index.ts';

const tmp: string[] = [];
afterEach(() => { for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
function varDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-var-'));
  tmp.push(d);
  return d;
}
const load = (env: Record<string, string> = {}, extra: Partial<LoadConfigInput> = {}) =>
  loadConfig({ env: { VAR_DIR: varDir(), ...env }, argv: [], rootDir: REPO_ROOT, ...extra });
const refusal = (fn: () => unknown): BootRefusalError => {
  try { fn(); } catch (e) { if (e instanceof BootRefusalError) return e; throw e; }
  throw new Error('expected a boot refusal');
};

describe('config (§3.3, §3.6)', () => {
  it('dev defaults: ports, origins, planes under VAR_DIR, web plane, devtools, retention', () => {
    const v = varDir();
    const c = loadConfig({ env: { VAR_DIR: v }, argv: [], rootDir: REPO_ROOT });
    expect(c.launchMode).toBe('dev');
    expect(c.ports).toEqual({ web: 3000, partner: 3100, console: 3200, api: 8443, devtools: 3900, mockBancoA: 3300, httpRedirect: 80 });
    expect(c.origins).toEqual({ web: 'http://localhost:3000', partner: 'http://localhost:3100', console: 'http://localhost:3200', api: 'https://localhost:8443' });
    expect(c.bind.console).toBe('127.0.0.1');
    expect(c.vaultDir).toBe(path.join(v, 'vault'));
    expect(c.planes.find((p) => p.id === 'BO-B')).toMatchObject({ enabled: true, dbDir: path.join(v, 'data/bo-b/pg'), objectsDir: path.join(v, 'data/bo-b/objects'), vaultDir: path.join(v, 'vault/bo-b') });
    expect(c.planes.find((p) => p.id === 'BO-A')).toEqual({ id: 'BO-A', country: 'BO', profile: 'A', enabled: false });
    expect(c.control.vaultDir).toBe(path.join(v, 'vault/control'));
    expect(c.webPlane).toBe('BO-B');
    expect(c.devtools.enabled).toBe(true);
    expect(c.kms.provider).toBe('local');
    expect(c.providers).toEqual({ kyc: 'mock', messaging: 'mock', signer: 'dev_p12', malwareScanner: 'heuristic', bancoaCore: 'mock' });
    expect(c.retention.kycRawImagesDays).toBe(90);
    expect(c.defaults.consentDefaultDays).toBe(30);
    expect(Object.keys(c.modules)).toHaveLength(8);
    expect(platformConfigView(c)).toEqual({ launchMode: 'dev', webOrigin: 'http://localhost:3000', partnerOrigin: 'http://localhost:3100', consoleOrigin: 'http://localhost:3200', apiBaseUrl: 'https://localhost:8443' });
  });

  it('PORT_OFFSET shifts every port; --https switches the web origins', () => {
    const c = load({ PORT_OFFSET: '20' }, { argv: ['--https'] });
    expect(c.ports.web).toBe(3020);
    expect(c.ports.api).toBe(8463);
    expect(c.ports.mockBancoA).toBe(3320);
    expect(c.https).toBe(true);
    expect(c.origins.web).toBe('https://localhost:3020');
  });

  it('refuses key material in platform env vars or config values, naming only the path (exit 78)', () => {
    // secrets-scan: allow a bare PEM header (no key) to prove the boot refusal
    const pem = refusal(() => load({ PERFILALTO_NOTE: '-----BEGIN PRIVATE KEY-----' }));
    expect(pem.exitCode).toBe(BOOT_REFUSAL_EXIT_CODE);
    expect(pem.reasons).toEqual(['env PERFILALTO_NOTE looks like key material (keys live only in the vault)']);
    const hex = 'ab'.repeat(32);
    const r = refusal(() => load({ PERFILALTO_SIGNING_KEY: hex }));
    expect(r.message).not.toContain(hex);
    const cfg = refusal(() => load({}, { overrides: { modules: { consent: { apiSecret: 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo3ODkw' } } } as never }));
    expect(cfg.reasons).toEqual(['config override modules.consent.apiSecret looks like key material']);
    expect(() => load({ PERFILALTO_TOKEN_HINT: 'short' })).not.toThrow();
    expect(looksLikeKeyMaterial('dbDir', 'x'.repeat(40))).toBe(false);
    expect(looksLikeKeyMaterial('password', 'abc+/def'.repeat(5))).toBe(true);
    expect(keyMaterialPaths({ a: { tokens: ['0'.repeat(64)] } })).toEqual(['a.tokens[0]']);
  });

  it('refuses a vault or plane data directory inside src/, content/, db/, static/, docs/ or test/', () => {
    for (const d of ['src', 'content', 'db', 'static', 'docs', 'test']) {
      const r = refusal(() => load({ VAULT_DIR: path.join(REPO_ROOT, d, 'vault') }));
      expect(r.reasons[0]).toBe(`VAULT_DIR ${path.join(REPO_ROOT, d, 'vault')} lies inside ${d}/ (§5.11)`);
    }
    const r = refusal(() => load({ VAR_DIR: path.join(REPO_ROOT, 'src', 'var') }));
    expect(r.reasons).toContain('BO-B.dbDir lies inside src/');
    expect(() => load({ VAULT_DIR: path.join(varDir(), 'elsewhere') })).not.toThrow();
  });

  it('refuses a vault root with permissions wider than 0700', () => {
    const v = varDir();
    fs.mkdirSync(path.join(v, 'vault'), { mode: 0o755 });
    fs.chmodSync(path.join(v, 'vault'), 0o755);
    expect(refusal(() => loadConfig({ env: { VAR_DIR: v }, argv: [], rootDir: REPO_ROOT })).reasons[0]).toMatch(/vault permissions too wide: .* mode 755/);
    fs.chmodSync(path.join(v, 'vault'), 0o700);
    expect(() => loadConfig({ env: { VAR_DIR: v }, argv: [], rootDir: REPO_ROOT })).not.toThrow();
  });

  it('pilot refuses LocalKms, every mock provider, the dev signer, devtools and the test Argon2 profile', () => {
    const r = refusal(() => load({ LAUNCH_MODE: 'pilot', PIN_ARGON2_PROFILE: 'test' }));
    expect(r.reasons).toEqual([
      'LAUNCH_MODE=pilot with LocalKms: pilot needs the cloud KMS implementation (§5.11)',
      'LAUNCH_MODE=pilot with the mock KYC vendor',
      'LAUNCH_MODE=pilot with the mock messaging provider',
      'LAUNCH_MODE=pilot with the mock Banco A core',
      'LAUNCH_MODE=pilot with the heuristic (mock) malware scanner',
      'LAUNCH_MODE=pilot with the dev P12 signer ("firma NO certificada")',
      'PIN_ARGON2_PROFILE=test is not allowed in pilot (§5.5)',
    ]);
    const prod = load({ LAUNCH_MODE: 'pilot', KMS_PROVIDER: 'cloud', KYC_PROVIDER: 'vendor', MESSAGING_PROVIDER: 'provider', BANCOA_CORE: 'bancoa', MALWARE_SCANNER: 'engine', SIGNER: 'agetic' });
    expect(prod.devtools.enabled).toBe(false);
    expect(prod.https).toBe(true);
    expect(prod.origins.web).toBe('https://localhost:3000');
    expect(refusal(() => load({ LAUNCH_MODE: 'prod' })).reasons).toEqual(['LAUNCH_MODE=prod is not one of dev, staging, pilot']);
  });

  it('validates the plane table (§3.3): shared directories, disabled planes with dirs, the web plane', () => {
    const v = varDir();
    const shared = refusal(() => load({}, { overrides: { planes: [
      { id: 'BO-B', country: 'BO', profile: 'B', enabled: true, dbDir: `${v}/x/pg`, objectsDir: `${v}/x/obj`, vaultDir: `${v}/vault/shared` },
      { id: 'BO-A', country: 'BO', profile: 'A', enabled: true, dbDir: `${v}/y/pg`, objectsDir: `${v}/y/obj`, vaultDir: `${v}/vault/shared` },
    ] } }));
    expect(shared.reasons).toEqual([`BO-A.vaultDir shares directory ${v}/vault/shared with BO-B.vaultDir`]);
    const disabled = refusal(() => load({}, { overrides: { planes: [
      { id: 'BO-B', country: 'BO', profile: 'B', enabled: true, dbDir: `${v}/b/pg`, objectsDir: `${v}/b/obj`, vaultDir: `${v}/vault/bo-b` },
      { id: 'PY-B', country: 'PY', profile: 'B', enabled: false, dbDir: `${v}/py/pg` },
    ] } }));
    expect(disabled.reasons).toEqual(['disabled plane PY-B must not have dbDir (no directories, no keys)']);
    expect(refusal(() => load({ WEB_PLANE: 'BO-A' })).reasons).toEqual(['WEB_PLANE BO-A is not an enabled plane']);
    expect(refusal(() => load({}, { overrides: { defaults: { consentDefaultDays: 120 } } })).reasons).toEqual(['defaults.consentDefaultDays must be 1–90 (CHECK ≤ 90)']);
  });

  it('PlaneRegistry: only enabled planes; a disabled plane throws PlaneDisabledError', () => {
    const boB = { id: 'BO-B' } as unknown as PlaneHandle;
    const reg = createPlaneRegistry([boB], 'BO-B');
    expect(reg.get('BO-B')).toBe(boB);
    expect(reg.webPlane()).toBe(boB);
    expect(reg.enabled()).toEqual(['BO-B']);
    expect(() => reg.get('BO-A')).toThrow(PlaneDisabledError);
    expect(() => createPlaneRegistry([], 'BO-B')).toThrow(PlaneDisabledError);
  });

  it('two planes may never share key material (KEK fingerprint boot check)', () => {
    const a = LocalKms.fromSeed({ plane: 'BO-B', seed: 's' });
    const b = LocalKms.fromSeed({ plane: 'control', seed: 's' });
    expect(sharedKeyProblems({ 'BO-B': a.fingerprints(), control: b.fingerprints() })).toEqual([]);
    expect(sharedKeyProblems({ 'BO-B': a.fingerprints(), 'BO-A': a.fingerprints() })).toContain('BO-A:kek.v1 has the same key material as BO-B:kek.v1');
    a.destroy();
    b.destroy();
  });
});

describe('retention (§4.8)', () => {
  it('is the single source for WORM and lifecycle dates', () => {
    expect(RETENTION).toMatchObject({ kycRawImagesDays: 90, ledgerAndAuditYears: 10, complaintsAfterClosureYears: 5, backupsDays: 35, incomeTransactionsMonths: 24 });
    const at = new Date('2026-10-12T14:00:00.000Z');
    expect(retainUntilFor('documents', at)?.toISOString()).toBe('2036-10-12T14:00:00.000Z');
    expect(retainUntilFor('display', at)).toBeNull();
    expect(deleteAfterFor('kyc-raw', at)?.toISOString()).toBe('2027-01-10T14:00:00.000Z');
    expect(deleteAfterFor('uploads-staging', at)?.toISOString()).toBe('2026-10-13T14:00:00.000Z');
    expect(addYearsUtc(new Date('2028-02-29T00:00:00.000Z'), 1).toISOString()).toBe('2029-02-28T00:00:00.000Z');
  });
});
