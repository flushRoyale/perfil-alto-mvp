// `npm run release [-- --built-by <email>]` (§19.10, §15.1): writes var/release/sbom.json (`npm sbom --sbom-format
// cyclonedx`) and var/release/manifest.json: the SHA-256 of every shipped file (src, db, static, content, tools and
// the root config), the SBOM hash, `built_by` (an active engineer, checked by the pilot boot) and an Ed25519
// signature over its JCS form. Dev signs with the control-plane `ledger` key; production uses the CI signing identity.
// Exit 0 = written, 2 = error.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PERSONAS } from '../src/contracts/personas.ts';
import { RELEASE_MANIFEST_FILE, releaseFiles, type ReleaseManifest } from '../src/platform/assembly/refusals.ts';
import { BootRefusalError, loadConfig } from '../src/platform/config/index.ts';
import { sha256Hex } from '../src/platform/crypto/hash.ts';
import { jcs } from '../src/platform/crypto/jcs.ts';
import { LocalKms } from '../src/platform/kms/index.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function buildReleaseManifest(o: { builtBy?: string; env?: Record<string, string | undefined>; sbom?: boolean; now?: Date } = {}): Promise<{ file: string; manifest: ReleaseManifest }> {
  const cfg = loadConfig({ argv: [], ...(o.env ? { env: o.env } : {}) });
  const dir = path.dirname(RELEASE_MANIFEST_FILE(cfg.varDir));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let sbomSha: string | null = null;
  if (o.sbom ?? true) {
    const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['sbom', '--sbom-format', 'cyclonedx'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0 || !r.stdout.trim().startsWith('{')) throw new Error(`npm sbom failed: ${(r.stderr ?? '').slice(0, 300)}`);
    fs.writeFileSync(path.join(dir, 'sbom.json'), r.stdout, { mode: 0o600 });
    sbomSha = sha256Hex(r.stdout);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string };
  const files: Record<string, string> = {};
  for (const rel of releaseFiles(cfg.rootDir)) files[rel] = sha256Hex(fs.readFileSync(path.join(cfg.rootDir, rel)));
  const body: Omit<ReleaseManifest, 'signature'> = {
    version: pkg.version, built_by: (o.builtBy ?? process.env.RELEASE_BUILT_BY ?? PERSONAS.orgUsers.ivan.email).toLowerCase(),
    built_at: (o.now ?? new Date()).toISOString(), sbom_sha256: sbomSha, files,
  };
  const kms = LocalKms.open({ dir: cfg.control.vaultDir, plane: 'control', launchMode: cfg.launchMode });
  try {
    const s = kms.sign('ledger', jcs(body));
    const manifest: ReleaseManifest = { ...body, signature: { alg: 'EdDSA', kid: s.keyId, sig: s.signature.toString('base64url') } };
    const file = RELEASE_MANIFEST_FILE(cfg.varDir);
    fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    return { file, manifest };
  } finally {
    kms.destroy();
  }
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--built-by');
  buildReleaseManifest(i > 0 && process.argv[i + 1] ? { builtBy: process.argv[i + 1] as string } : {}).then(({ file, manifest }) => {
    process.stdout.write(`release ${manifest.version}: ${Object.keys(manifest.files).length} files, built_by ${manifest.built_by}, signed ${manifest.signature.kid}\n  ${file}\n`);
    process.exit(0);
  }, (e: unknown) => {
    process.stderr.write(e instanceof BootRefusalError ? `${e.message}\n` : `release: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}\n`);
    process.exit(2);
  });
}
