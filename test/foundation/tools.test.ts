// The foundation tools end to end in a temp VAR_DIR (§22.3, §24.1 items 16 and acceptance): setup (vault, backup KEK,
// README, dev PDF signer, dev PKI, migrations, reference content, seed + invite links; idempotent), gates (NO-GO with
// every gate), backup snapshot + restore test (G07 evidence), alerts drill (G09 evidence), release manifest (signed,
// verified), KEK rotation (rewrap), audit:verify (passes; fails after --demo-tamper) and the one-process lock.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../src/contracts/personas.ts';
import { verifyReleaseManifest } from '../../src/platform/assembly/refusals.ts';
import { LocalKms } from '../../src/platform/kms/index.ts';
import { boot } from '../../src/main.ts';
import { BootRefusalError } from '../../src/platform/config/index.ts';
import { nullLogger } from '../../src/platform/logging/index.ts';
import { runBackup } from '../../tools/backup.ts';
import { runDrill } from '../../tools/alerts-drill.ts';
import { gatesJson, runGates } from '../../tools/gates.ts';
import { rotateKey } from '../../tools/keys-rotate.ts';
import { buildReleaseManifest } from '../../tools/release-manifest.ts';
import { runSetup } from '../../tools/setup.ts';
import { REPO_ROOT } from '../harness/index.ts';

let varDir: string;
let env: Record<string, string>;
const printed: string[] = [];
const TSX = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');
const mode = (f: string): number => fs.statSync(f).mode & 0o777;

beforeAll(() => {
  varDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-tools-'));
  fs.chmodSync(varDir, 0o700);
  env = { VAR_DIR: varDir, LAUNCH_MODE: 'dev', NODE_ENV: 'test', PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' };
});
afterAll(() => { fs.rmSync(varDir, { recursive: true, force: true }); });

describe('npm run setup', () => {
  it('creates the dev vault, backup KEK, README, dev PDF signer and PKI, migrates, loads content and seeds', async () => {
    const r = await runSetup({ env, print: (s) => printed.push(s) });
    const v = path.join(varDir, 'vault');
    for (const f of ['bo-b/kek.v1.key', 'bo-b/pepper.pin.v1.key', 'bo-b/ed25519.webhook.v1.pem', 'control/kek.v1.key', 'backup/backup-kek.v1.key',
      'bo-b/pdf-signer.p12', 'bo-b/pdf-signer.pass']) expect(mode(path.join(v, f)), f).toBe(0o600);
    expect(mode(path.join(v, 'bo-b'))).toBe(0o700);
    expect(fs.readFileSync(path.join(v, 'README-DEV-ONLY.txt'), 'utf8')).toMatch(/SOLO DATOS SINTÉTICOS/);
    for (const c of ['dev-ca', 'server-localhost', 'client-bancoa-pilot', 'client-perfilalto-webhooks', 'server-mock-bancoa']) {
      expect(fs.existsSync(path.join(varDir, 'certs', `${c}.crt`)), c).toBe(true);
    }
    expect(r.signerCreated).toBe(true);
    expect(r.seed.created).toMatchObject({ orgs: 3, org_users: Object.keys(PERSONAS.orgUsers).length, invites: Object.keys(PERSONAS.orgUsers).length, api_clients: 1 });
    const links = JSON.parse(fs.readFileSync(path.join(varDir, 'seed', 'invite-links.json'), 'utf8')) as { persona: string; url: string }[];
    expect(links).toHaveLength(Object.keys(PERSONAS.orgUsers).length);
    expect(links.find((l) => l.persona === 'ana')?.url).toMatch(/^http:\/\/localhost:3100\/invitacion\/[A-Za-z0-9_-]{43}$/);
    expect(links.find((l) => l.persona === 'sara')?.url).toMatch(/^http:\/\/localhost:3200\/invitacion\//);
    expect(fs.existsSync(path.join(varDir, 'mock-bancoa', 'keys', 'bancoa-req-2026.pem'))).toBe(true);
    expect(printed.join('')).toContain('npm run dev');
  }, 120_000);

  it('is idempotent: a second run creates no keys, certificates, users or invites', async () => {
    const r = await runSetup({ env, print: () => {} });
    expect(r.vaultFiles).toEqual([]);
    expect(r.certsCreated).toBe(false);
    expect(r.signerCreated).toBe(false);
    expect(r.seed.created).toMatchObject({ orgs: 0, org_users: 0, invites: 0, api_clients: 0 });
    expect(r.seed.inviteLinks).toHaveLength(Object.keys(PERSONAS.orgUsers).length);   // the live links are kept
  }, 120_000);
});

describe('tools after setup', () => {
  it('npm run gates prints NO-GO with every gate', async () => {
    const g = await runGates({ env });
    expect(g.report.go).toBe(false);
    expect(g.report.rows).toHaveLength(23);
    expect(g.table).toMatch(/RESULT: NO-GO \(23 blocking gates not approved\)/);
    for (const id of ['G01', 'G11', 'NN01', 'NN12']) expect(g.table).toContain(id);
    expect(gatesJson(g.report, g.launchMode)).toMatchObject({ result: 'NO-GO', launch_mode: 'dev' });
  }, 60_000);

  it('backup snapshot + restore test, and the alerts drill, record G07 / G09 evidence', async () => {
    expect((await runBackup('snapshot', { env })).every((x) => x.status === 'succeeded')).toBe(true);
    expect((await runBackup('restore-test', { env })).every((x) => x.status === 'succeeded')).toBe(true);
    expect(fs.readdirSync(path.join(varDir, 'backups', 'bo-b')).some((f) => f.endsWith('.pgdump.enc'))).toBe(true);
    const d = await runDrill({ env });
    expect(d.report.ok).toBe(true);
    const g = await runGates({ env });
    expect(g.report.rows.find((r) => r.id === 'G07')?.autoCheck?.pass).toBe(true);
    expect(g.report.rows.find((r) => r.id === 'G09')?.autoCheck?.pass).toBe(true);
    expect(g.report.go).toBe(false);                                   // still NO-GO: nothing is approved
  }, 120_000);

  it('npm run release writes a signed manifest the pilot boot can verify', async () => {
    const { manifest } = await buildReleaseManifest({ env, sbom: false });
    expect(manifest.built_by).toBe(PERSONAS.orgUsers.ivan.email);
    expect(manifest.signature.kid).toBe('control-ledger-1');
    expect(Object.keys(manifest.files)).toContain('src/main.ts');
    const kms = LocalKms.open({ vaultRoot: path.join(varDir, 'vault'), plane: 'control' });
    try {
      expect(verifyReleaseManifest({ rootDir: REPO_ROOT, varDir, kms })).toEqual([]);
      const f = path.join(varDir, 'release', 'manifest.json');
      const forged = { ...JSON.parse(fs.readFileSync(f, 'utf8')), built_by: 'otro@perfilalto.example' };
      fs.writeFileSync(f, JSON.stringify(forged));
      expect(verifyReleaseManifest({ rootDir: REPO_ROOT, varDir, kms })).toContain('release manifest signature is not valid');
    } finally { kms.destroy(); }
  }, 120_000);

  it('keys:rotate --key kek writes kek.v2 and rewraps every system DEK; the platform boots on the new KEK', async () => {
    const r = await rotateKey({ plane: 'BO-B', key: 'kek', env });
    expect(r.version).toBe(2);
    expect(r.rewrapped?.systemKeys).toBeGreaterThan(0);
    expect(mode(path.join(varDir, 'vault', 'bo-b', 'kek.v2.key'))).toBe(0o600);
    expect((await runGates({ env })).report.rows).toHaveLength(23);
  }, 120_000);

  it('the boot refuses a second process on the same VAR_DIR (PGlite opens a data directory from one process only)', async () => {
    const lock = path.join(varDir, 'data', 'platform.lock');
    fs.writeFileSync(lock, String(process.ppid));
    try {
      const e = await boot({ argv: [], env, log: nullLogger }).then(() => null, (x: unknown) => x);
      expect(e).toBeInstanceOf(BootRefusalError);
      expect((e as BootRefusalError).reasons[0]).toMatch(/already running/);
    } finally { fs.rmSync(lock, { force: true }); }
  }, 60_000);

  it('npm run audit:verify passes on the fresh setup and fails at the tampered seq after --demo-tamper', () => {
    const run = (args: string[]) => spawnSync(TSX, ['tools/audit-verify.ts', ...args], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 90_000, env });
    const ok = run([]);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toMatch(/control: OK/);
    const bad = run(['--demo-tamper']);
    expect(bad.status).toBe(1);
    expect(bad.stdout).toMatch(/demo tamper rewrote audit seq (\d+)/);
    const seq = /rewrote audit seq (\d+)/.exec(bad.stdout)?.[1];
    expect(bad.stdout).toMatch(new RegExp(`FAILED · ledger audit · check 2 \\(hash chain\\) · seq ${seq}`));
  }, 180_000);
});
