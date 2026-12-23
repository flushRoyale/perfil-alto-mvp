// `npm run keys:rotate -- --plane <BO-B|control|backup> --key <kek|pepper|ledger|webhook|backup-kek>` (§5.9). Writes the
// next version of the key into the dev vault (0600, creation time in meta.json for keys.rotation_check / A22), then:
//   kek     → boots and rewraps every borrower/system DEK of that plane under the new KEK (no data re-encryption);
//             the old KEK stays (read-only) for the 35-day backup window, then is destroyed by hand (runbook);
//   pepper  → new PIN hashes use it; old hashes are re-hashed at the next login; the old pepper stays;
//   ledger / webhook → a new Ed25519 key with a new kid; old public keys stay published (JWKS, ledger keys);
//   backup-kek → new backups use it; old backups stay readable with their version.
// HMAC / blind-index keys rotate only after an incident with the dual-column re-index of §5.4 (not automated in the
// MVP). Stop the dev server first. Exit 0 = done, 2 = usage or refusal.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BootRefusalError, loadConfig } from '../src/platform/config/index.ts';
import { VAULT_FILE, planeSlug, vaultPermissionProblems, type VaultMeta } from '../src/platform/kms/vault.ts';
import type { PlaneName } from '../src/platform/db/db.ts';

export type RotatableKey = 'kek' | 'pepper' | 'ledger' | 'webhook' | 'backup-kek';
const KEYS: readonly RotatableKey[] = ['kek', 'pepper', 'ledger', 'webhook', 'backup-kek'];

export interface RotationResult { plane: string; key: RotatableKey; version: number; files: string[]; rewrapped?: { borrowerKeys: number; systemKeys: number } }

function nextVersion(dir: string, re: RegExp): number {
  const vs = fs.readdirSync(dir).map((f) => re.exec(f)).filter((m): m is RegExpExecArray => m !== null).map((m) => Number(m[1]));
  return Math.max(0, ...vs) + 1;
}

function write(dir: string, file: string, data: string | Uint8Array): string {
  fs.writeFileSync(path.join(dir, file), data, { mode: 0o600, flag: 'wx' });
  return file;
}

function stamp(dir: string, files: readonly string[], now: Date): void {
  const f = path.join(dir, VAULT_FILE.meta);
  const meta: VaultMeta = fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as VaultMeta) : { plane: path.basename(dir), created: {} };
  for (const x of files) meta.created[x] = now.toISOString();
  fs.writeFileSync(f, `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(f, 0o600);
}

export async function rotateKey(o: { plane: string; key: RotatableKey; env?: Record<string, string | undefined>; now?: Date }): Promise<RotationResult> {
  const cfg = loadConfig({ argv: [], ...(o.env ? { env: o.env } : {}) });
  if (cfg.launchMode !== 'dev') throw new BootRefusalError(['keys:rotate writes the dev vault: LAUNCH_MODE=dev only (production rotates in the cloud KMS)']);
  const now = o.now ?? new Date();
  if (o.key === 'backup-kek' || o.plane === 'backup') {
    if (o.key !== 'backup-kek' || o.plane !== 'backup') throw new BootRefusalError(['the backup KEK rotates with --plane backup --key backup-kek']);
    const dir = path.join(cfg.vaultDir, 'backup');
    const v = nextVersion(dir, /^backup-kek\.v(\d+)\.key$/);
    const files = [write(dir, VAULT_FILE.backupKek(v), randomBytes(32))];
    return { plane: 'backup', key: o.key, version: v, files };
  }
  const plane = o.plane as PlaneName;
  if (plane !== 'control' && !cfg.planes.some((p) => p.enabled && p.id === plane)) throw new BootRefusalError([`unknown or disabled plane ${o.plane}`]);
  const dir = path.join(cfg.vaultDir, planeSlug(plane));
  const problems = vaultPermissionProblems(dir);
  if (problems.length) throw new BootRefusalError(problems.map((p) => `vault: ${p}`));
  let files: string[] = [];
  let version = 0;
  if (o.key === 'kek') {
    version = nextVersion(dir, /^kek\.v(\d+)\.key$/);
    files = [write(dir, VAULT_FILE.kek(version), randomBytes(32))];
  } else if (o.key === 'pepper') {
    if (plane === 'control') throw new BootRefusalError(['the control plane has no PIN pepper']);
    version = nextVersion(dir, /^pepper\.pin\.v(\d+)\.key$/);
    files = [write(dir, VAULT_FILE.pepper(version), randomBytes(32))];
  } else {
    if (o.key === 'webhook' && plane === 'control') throw new BootRefusalError(['the control plane has no webhook key']);
    version = nextVersion(dir, new RegExp(`^ed25519\\.${o.key}\\.v(\\d+)\\.pem$`));
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    files = [write(dir, VAULT_FILE.signingPrivate(o.key, version), privateKey.export({ format: 'pem', type: 'pkcs8' }) as string),
      write(dir, VAULT_FILE.signingPublic(o.key, version), publicKey.export({ format: 'pem', type: 'spki' }) as string)];
  }
  stamp(dir, files, now);
  const result: RotationResult = { plane, key: o.key, version, files };
  if (o.key === 'kek') {
    const { boot } = await import('../src/main.ts');
    const { createLogger } = await import('../src/platform/logging/index.ts');
    const b = await boot({ argv: [], ...(o.env ? { env: o.env } : {}), log: createLogger({ level: 'error' }) });
    try {
      const db = b.dbs.get(plane);
      if (!db) throw new BootRefusalError([`plane ${plane} is not open`]);
      result.rewrapped = await db.withRole(plane === 'control' ? 'ctl_system' : 'app_system', { request_id: 'req_keys_rotate', job: 'keys.rotate' },
        (tx) => b.crypto.rewrapAll(tx));
    } finally {
      await b.close();
    }
  }
  return result;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry === fileURLToPath(import.meta.url)) {
  const arg = (k: string): string | undefined => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  const plane = arg('--plane');
  const key = arg('--key') as RotatableKey | undefined;
  if (!plane || !key || !KEYS.includes(key)) {
    process.stderr.write(`uso: npm run keys:rotate -- --plane <BO-B|control|backup> --key <${KEYS.join('|')}>\n` +
      '  (las llaves HMAC / índices ciegos rotan solo tras un incidente, con el reindexado de dos columnas de §5.4)\n');
    process.exit(2);
  }
  rotateKey({ plane, key }).then((r) => {
    process.stdout.write(`${r.plane} ${r.key} → v${r.version} (${r.files.join(', ')})${r.rewrapped ? ` · rewrapped ${r.rewrapped.borrowerKeys} borrower + ${r.rewrapped.systemKeys} system keys` : ''}\n`);
    process.exit(0);
  }, (e: unknown) => {
    process.stderr.write(e instanceof BootRefusalError ? `${e.message}\n` : `keys:rotate: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}\n`);
    process.exit(2);
  });
}
