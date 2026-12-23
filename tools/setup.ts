// `npm run setup [--reset]` (§22.3, §24.1 item 16, §5.1, §5.11): checks Node 24; creates VAR_DIR (0700); the dev vault
// of every enabled plane + control (KEKs, HMAC keys, pepper, Ed25519 ledger/webhook keys), the separate backup KEK,
// var/vault/README-DEV-ONLY.txt and the dev PDF signer (PKCS#12 "firma NO certificada"); the dev CA and certificates
// (var/certs); then boots once (migrations + reference content) and seeds (tools/seed.ts), and prints the URLs and the
// invite links. Idempotent: existing keys and certificates are kept. `--reset` wipes the data planes first (the vault
// and the certificates stay). Dev only: synthetic data.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOOT_REFUSAL_EXIT_CODE, BootRefusalError, loadConfig, type AppConfig } from '../src/platform/config/index.ts';
import { createBackupKek, createDevVault } from '../src/platform/kms/index.ts';
import { certDaysLeft, createDevPdfSignerP12, createDevPki, readDevPki, writeDevPki } from '../src/platform/security/pki.ts';
import { runSeed, type RunSeedResult } from './seed.ts';

export const README_DEV_ONLY = `PERFIL ALTO — BÓVEDA DE DESARROLLO (SOLO DATOS SINTÉTICOS)

Estas llaves fueron generadas por \`npm run setup\` para desarrollo y pruebas.
NUNCA se usan con datos reales: el arranque en LAUNCH_MODE=pilot rechaza LocalKms (§5.11).
No copies este directorio fuera de var/, no lo subas al repositorio y no lo compartas.
Permisos: directorios 0700, archivos 0600 (el arranque se niega si son más amplios).
`;

export interface SetupResult { config: AppConfig; vaultFiles: string[]; certsCreated: boolean; signerCreated: boolean; seed: RunSeedResult }

function ensurePrivateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

export async function runSetup(o: { reset?: boolean; env?: Record<string, string | undefined>; print?: (s: string) => void } = {}): Promise<SetupResult> {
  const print = o.print ?? ((s: string) => process.stdout.write(s));
  const major = Number(process.versions.node.split('.')[0]);
  if (major !== 24) throw new BootRefusalError([`setup needs Node 24 (found ${process.versions.node}); use .tools/node/bin`]);
  const env = o.env ?? process.env;
  const config = loadConfig({ argv: [], env });
  if (config.launchMode !== 'dev') throw new BootRefusalError(['setup runs only with LAUNCH_MODE=dev (dev vault, synthetic data)']);
  ensurePrivateDir(config.varDir);

  // 1. vault: every enabled plane + control, the backup KEK, the README and the dev PDF signer
  ensurePrivateDir(config.vaultDir);
  const vaultFiles: string[] = [];
  for (const p of config.planes.filter((x) => x.enabled)) vaultFiles.push(...createDevVault({ root: config.vaultDir, plane: p.id }).map((f) => `${p.id}/${f}`));
  vaultFiles.push(...createDevVault({ root: config.vaultDir, plane: 'control' }).map((f) => `control/${f}`));
  createBackupKek({ root: config.vaultDir });
  const readme = path.join(config.vaultDir, 'README-DEV-ONLY.txt');
  if (!fs.existsSync(readme)) fs.writeFileSync(readme, README_DEV_ONLY, { mode: 0o600 });
  const webVault = config.planes.find((p) => p.id === config.webPlane)?.vaultDir as string;
  let signerCreated = false;
  if (!fs.existsSync(path.join(webVault, 'pdf-signer.p12'))) {
    const s = createDevPdfSignerP12();
    fs.writeFileSync(path.join(webVault, 'pdf-signer.p12'), s.p12, { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(path.join(webVault, 'pdf-signer.pass'), s.passphrase, { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(path.join(webVault, 'pdf-signer.crt'), s.certPem, { mode: 0o600, flag: 'wx' });
    signerCreated = true;
  }

  // 2. dev CA + certificates (regenerated when missing or within 30 days of expiry)
  const certsDir = path.join(config.varDir, 'certs');
  const pki = readDevPki(certsDir);
  let certsCreated = false;
  if (!pki || certDaysLeft(pki.server.certPem) < 30 || certDaysLeft(pki.ca.certPem) < 30) {
    ensurePrivateDir(certsDir);
    writeDevPki(certsDir, createDevPki());
    certsCreated = true;
  }

  // 3-4. migrations + reference content (boot) and the seed
  const seed = await runSeed({ ...(o.reset ? { reset: true } : {}), env, print });

  print([
    '',
    'Perfil Alto listo para desarrollo (datos sintéticos).',
    `  Bóveda:       ${config.vaultDir} (${vaultFiles.length} llaves nuevas)`,
    `  Certificados: ${certsDir}${certsCreated ? ' (nuevos)' : ''} — instala dev-ca.crt en tu teléfono para npm run dev:https`,
    '',
    'Inicia con:  npm run dev   (y en otra terminal: npm run mock:bancoa)',
    `  Público y clientes   ${config.origins.web}`,
    `  Portal de entidades  ${config.origins.partner}`,
    `  Consola (127.0.0.1)  ${config.origins.console}`,
    `  API (mTLS)           ${config.origins.api}`,
    `  Herramientas         http://localhost:${config.ports.devtools}`,
    '',
  ].join('\n'));
  return { config, vaultFiles, certsCreated, signerCreated, seed };
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry === fileURLToPath(import.meta.url)) {
  runSetup({ reset: process.argv.includes('--reset') }).then(() => process.exit(0), (e: unknown) => {
    if (e instanceof BootRefusalError) { process.stderr.write(`${e.message}\n`); process.exit(BOOT_REFUSAL_EXIT_CODE); }
    process.stderr.write(`setup failed: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}\n`);
    process.exit(1);
  });
}
