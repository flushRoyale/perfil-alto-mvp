// Dev vault layout and permission checks (§5.1, §5.11). The vault lives outside src/ (default var/vault/),
// one directory per plane, dir 0700 and files 0600. LocalKms refuses anything wider.
import fs from 'node:fs';
import path from 'node:path';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import type { HmacKeyName, SigningKeyName } from '../../contracts/adapters.ts';
import type { PlaneId } from '../../contracts/primitives.ts';

export type VaultPlane = PlaneId | 'control';

/** Directory name of a plane inside the vault root: 'BO-B' → 'bo-b', 'control' → 'control'. */
export function planeSlug(plane: VaultPlane): string {
  return plane.toLowerCase();
}

/** Which keys a plane holds (§5.1): data planes everything, control a subset. */
export interface PlaneKeySet { hmac: readonly Exclude<HmacKeyName, 'ip'>[]; ipRoot: boolean; pepper: boolean; signing: readonly SigningKeyName[] }
export function keySetFor(plane: VaultPlane): PlaneKeySet {
  return plane === 'control'
    ? { hmac: ['codes', 'session'], ipRoot: true, pepper: false, signing: ['ledger'] }
    : { hmac: ['ci', 'phone', 'device', 'counterparty', 'codes', 'session'], ipRoot: true, pepper: true, signing: ['ledger', 'webhook'] };
}

export const VAULT_FILE = {
  kek: (v: number) => `kek.v${v}.key`,
  hmac: (name: Exclude<HmacKeyName, 'ip'>, v: number) => `hmac.${name}.v${v}.key`,
  ipRoot: (v: number) => `hmac.ip.root.v${v}.key`,
  pepper: (v: number) => `pepper.pin.v${v}.key`,
  signingPrivate: (name: SigningKeyName, v: number) => `ed25519.${name}.v${v}.pem`,
  signingPublic: (name: SigningKeyName, v: number) => `ed25519.${name}.v${v}.pub`,
  backupKek: (v: number) => `backup-kek.v${v}.key`,
  meta: 'meta.json',
} as const;

/** Metadata written next to the keys: creation times for keys.rotation_check (A22). Not secret. */
export interface VaultMeta { plane: string; created: Record<string, string> }

export class VaultPermissionError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`vault permissions too wide or unsafe: ${problems.join('; ')}`);
    this.name = 'VaultPermissionError';
  }
}

/**
 * Checks a vault directory: a real directory (no symlink) with mode ≤ 0700, owned by this user; every entry a
 * regular file with mode ≤ 0600 (§5.11). Returns the problems found (empty = OK).
 */
export function vaultPermissionProblems(dir: string): string[] {
  const problems: string[] = [];
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  let st: fs.Stats;
  try { st = fs.lstatSync(dir); } catch { return [`${dir}: missing`]; }
  if (st.isSymbolicLink()) return [`${dir}: is a symlink`];
  if (!st.isDirectory()) return [`${dir}: not a directory`];
  if ((st.mode & 0o077) !== 0) problems.push(`${dir}: mode ${(st.mode & 0o777).toString(8)} (want 0700)`);
  if (uid !== undefined && st.uid !== uid) problems.push(`${dir}: not owned by the current user`);
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const s = fs.lstatSync(p);
    if (s.isSymbolicLink()) { problems.push(`${p}: is a symlink`); continue; }
    if (s.isDirectory()) { problems.push(...vaultPermissionProblems(p)); continue; }
    if (!s.isFile()) { problems.push(`${p}: not a regular file`); continue; }
    if ((s.mode & 0o177) !== 0) problems.push(`${p}: mode ${(s.mode & 0o777).toString(8)} (want 0600)`);
    if (uid !== undefined && s.uid !== uid) problems.push(`${p}: not owned by the current user`);
  }
  return problems;
}

export function assertVaultPermissions(dir: string): void {
  const problems = vaultPermissionProblems(dir);
  if (problems.length > 0) throw new VaultPermissionError(problems);
}

function writeSecret(file: string, data: Uint8Array | string): boolean {
  if (fs.existsSync(file)) return false;
  fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' });
  fs.chmodSync(file, 0o600);
  return true;
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

function readMeta(dir: string): VaultMeta | null {
  const f = path.join(dir, VAULT_FILE.meta);
  if (!fs.existsSync(f)) return null;
  return JSON.parse(fs.readFileSync(f, 'utf8')) as VaultMeta;
}

/**
 * Creates the dev vault of one plane under `root` (idempotent: existing keys are never overwritten).
 * Used by `npm run setup` and tests. Returns the files created. Never for real-data keys (§5.11).
 */
export function createDevVault(opts: { root: string; plane: VaultPlane; now?: Date }): string[] {
  const dir = path.join(opts.root, planeSlug(opts.plane));
  ensureDir(opts.root);
  ensureDir(dir);
  const created: string[] = [];
  const meta = readMeta(dir) ?? { plane: opts.plane, created: {} };
  const stamp = (opts.now ?? new Date()).toISOString();
  const add = (file: string, data: Uint8Array | string): void => {
    if (writeSecret(path.join(dir, file), data)) { created.push(file); meta.created[file] = stamp; }
  };
  const set = keySetFor(opts.plane);
  add(VAULT_FILE.kek(1), randomBytes(32));
  for (const h of set.hmac) add(VAULT_FILE.hmac(h, 1), randomBytes(32));
  if (set.ipRoot) add(VAULT_FILE.ipRoot(1), randomBytes(32));
  if (set.pepper) add(VAULT_FILE.pepper(1), randomBytes(32));
  for (const s of set.signing) {
    if (fs.existsSync(path.join(dir, VAULT_FILE.signingPrivate(s, 1)))) continue;
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    add(VAULT_FILE.signingPrivate(s, 1), privateKey.export({ format: 'pem', type: 'pkcs8' }) as string);
    add(VAULT_FILE.signingPublic(s, 1), publicKey.export({ format: 'pem', type: 'spki' }) as string);
  }
  const metaFile = path.join(dir, VAULT_FILE.meta);
  fs.writeFileSync(metaFile, `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(metaFile, 0o600);
  return created;
}

/** Creates the separate backup KEK (`<root>/backup/backup-kek.v1.key`, §5.1). Idempotent. */
export function createBackupKek(opts: { root: string }): string {
  const dir = path.join(opts.root, 'backup');
  ensureDir(opts.root);
  ensureDir(dir);
  const file = path.join(dir, VAULT_FILE.backupKek(1));
  writeSecret(file, randomBytes(32));
  return file;
}

/** Reads the backup KEK (latest version) after the same permission checks. */
export function readBackupKek(root: string): { version: number; key: Buffer } {
  const dir = path.join(root, 'backup');
  assertVaultPermissions(dir);
  const versions = fs.readdirSync(dir).map((f) => /^backup-kek\.v(\d+)\.key$/.exec(f)).filter((m) => m !== null).map((m) => Number(m[1]));
  if (versions.length === 0) throw new Error('backup KEK missing (run npm run setup)');
  const version = Math.max(...versions);
  const key = fs.readFileSync(path.join(dir, VAULT_FILE.backupKek(version)));
  if (key.length !== 32) throw new Error('backup KEK must be 32 bytes');
  return { version, key };
}

export { readMeta as readVaultMeta };
