// tools/audit-verify.ts end to end (§18.4, §24.1 acceptance "audit:verify passes on a fresh setup and fails after
// --demo-tamper"): on-disk planes in a temp VAR_DIR with a real dev vault, then the CLI as a child process.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createActionRegistry, createAuditService } from '../../src/platform/audit/index.ts';
import { FakeClock } from '../../src/platform/clock/index.ts';
import { createFieldCrypto } from '../../src/platform/crypto/field.ts';
import { createDb, loadMigrations, migrationDirFor, openPglite, runMigrations, type PlaneName } from '../../src/platform/db/index.ts';
import { createIdService } from '../../src/platform/ids/index.ts';
import { LocalKms } from '../../src/platform/kms/index.ts';
import { archiveSegments, createCheckpoints } from '../../src/platform/ledger/index.ts';
import { LocalObjectStore } from '../../src/platform/objects/index.ts';
import { REPO_ROOT, claims, makeTempVault } from '../harness/index.ts';

let varDir: string;
let vault: { root: string; cleanup(): void };
const TSX = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');

function run(args: string[]): { code: number | null; out: string; err: string } {
  const r = spawnSync(TSX, ['tools/audit-verify.ts', ...args], {
    cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000,
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', VAR_DIR: varDir, VAULT_DIR: vault.root, LAUNCH_MODE: 'dev', NODE_ENV: 'test' },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

beforeAll(async () => {
  varDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-var-'));
  vault = makeTempVault(['BO-B', 'control']);
  const clock = new FakeClock('2026-10-10T14:00:00.000Z');
  for (const [plane, slug] of [['BO-B', 'bo-b'], ['control', 'control']] as const) {
    const dataDir = path.join(varDir, 'data', slug, 'pg');
    fs.mkdirSync(path.dirname(dataDir), { recursive: true });
    const db = createDb(await openPglite({ dataDir }), { plane: plane as PlaneName, launchMode: 'dev', clock });
    const kms = LocalKms.open({ vaultRoot: vault.root, plane });
    try {
      await runMigrations(db, loadMigrations({ rootDir: REPO_ROOT, planeDir: migrationDirFor(plane) }));
      const crypto = createFieldCrypto({ kms: () => kms, defaultPlane: plane, clock });
      const role = plane === 'control' ? 'ctl_system' : 'app_system';
      await db.withRole(role, claims.system(), (tx) => crypto.ensureSystemKeys(tx));
      const audit = createAuditService({ registry: createActionRegistry(), crypto, clock, ids: createIdService({ clock, kms }), dbFor: () => db });
      for (let i = 0; i < 3; i++) {
        await audit.appendDetached(plane, { action: 'job.failed', outcome: 'failure', actor: { type: 'system' }, details: { job: 'demo.job', attempt: i + 1 } });
        clock.advance('1d');
      }
      await createCheckpoints({ db, plane, kms, now: clock.now() });
      await archiveSegments({ db, plane, kms, crypto, objects: new LocalObjectStore({ root: path.join(varDir, 'data', slug, 'objects'), clock }) });
    } finally {
      await db.close();
      kms.destroy();
    }
  }
}, 120_000);
afterAll(() => { fs.rmSync(varDir, { recursive: true, force: true }); vault.cleanup(); });

describe('npm run audit:verify', () => {
  it('passes on a fresh, checkpointed and archived setup (exit 0 with a summary)', () => {
    const r = run([]);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^BO-B: OK · audit 3 records, \d+ checkpoints, last seq 3 · consent 0 records/m);
    expect(r.out).toMatch(/^control: OK · audit 3 records/m);
  }, 60_000);

  it('fails after --demo-tamper, naming the tampered seq and check (exit 1); --json and usage errors', () => {
    const r = run(['--demo-tamper']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/demo tamper rewrote audit seq 3/);
    expect(r.out).toMatch(/BO-B: FAILED · ledger audit · check 2 \(hash chain\) · seq 3/);
    const j = run(['--plane', 'BO-B', '--json']);
    expect(j.code).toBe(1);
    expect((JSON.parse(j.out) as { ok: boolean }).ok).toBe(false);
    expect(run(['--ledger', 'nope']).code).toBe(2);
  }, 60_000);
});
