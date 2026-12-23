// Temporary dev vaults for tests (real files with 0700/0600 permissions, outside the repo).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDevVault, type VaultPlane } from '../../src/platform/kms/vault.ts';

/** Creates a vault root in the OS temp dir with the given planes; call cleanup() when done. */
export function makeTempVault(planes: readonly VaultPlane[] = ['BO-B', 'control']): { root: string; cleanup(): void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-vault-'));
  fs.chmodSync(root, 0o700);
  for (const p of planes) createDevVault({ root, plane: p, now: new Date('2026-10-12T14:00:00.000Z') });
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}
