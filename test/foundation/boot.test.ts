import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boot, manifestProblems } from '../../src/main.ts';
import { BootRefusalError, REPO_ROOT } from '../../src/platform/config/index.ts';
import { createDevVault } from '../../src/platform/kms/index.ts';
import { MODULE_MANIFESTS } from '../../src/modules/registry.ts';
import { MODULE_KEYS } from '../../src/contracts/vocab.ts';
import { createLogger, memorySink } from '../../src/platform/logging/index.ts';
import { FakeClock, adminSql } from '../harness/index.ts';

const tmp: string[] = [];
afterEach(() => { for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
function varDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-boot-'));
  fs.chmodSync(d, 0o700);
  tmp.push(d);
  return d;
}
const refused = async (p: Promise<unknown>): Promise<BootRefusalError> => {
  const e = await p.then(() => null, (x: unknown) => x);
  if (!(e instanceof BootRefusalError)) throw new Error(`expected BootRefusalError, got ${String(e)}`);
  return e;
};

describe('boot skeleton (§3.6)', () => {
  it('refuses to boot without a vault and tells the operator to run setup', async () => {
    const v = varDir();
    const e = await refused(boot({ env: { VAR_DIR: v }, argv: [], rootDir: REPO_ROOT, log: createLogger({ sink: memorySink() }) }));
    expect(e.exitCode).toBe(78);
    expect(e.reasons).toEqual([`vault for BO-B not found at ${path.join(v, 'vault/bo-b')} (run npm run setup)`]);
  });

  it('boots with a dev vault: KMS per plane, on-disk PGlite per plane, migrations, registry', async () => {
    const v = varDir();
    for (const plane of ['BO-B', 'control'] as const) createDevVault({ root: path.join(v, 'vault'), plane });
    const sink = memorySink();
    const p = await boot({ env: { VAR_DIR: v }, argv: [], rootDir: REPO_ROOT, clock: new FakeClock(), log: createLogger({ sink, level: 'debug' }) });
    try {
      expect([...p.kms.keys()]).toEqual(['BO-B', 'control']);
      expect([...p.dbs.keys()]).toEqual(['BO-B', 'control']);
      expect(p.manifests.map((m) => m.key)).toEqual(MODULE_KEYS);
      expect(fs.existsSync(path.join(v, 'data/bo-b/pg'))).toBe(true);
      expect(fs.existsSync(path.join(v, 'data/control/pg'))).toBe(true);
      expect(sink.records.map((r) => r.event)).toContain('boot.synthetic_data_only');
      expect(sink.records.map((r) => r.event)).toContain('boot.ready');
      const rows = await adminSql(p.dbs.get('BO-B') as NonNullable<ReturnType<typeof p.dbs.get>>, 'SELECT count(*)::int AS n FROM schema_migrations');
      expect(rows[0]).toMatchObject({ n: expect.any(Number) });
    } finally {
      await p.close();
    }
  });

  it('refuses a vault with wide permissions and planes that share key material', async () => {
    const v = varDir();
    const root = path.join(v, 'vault');
    for (const plane of ['BO-B', 'control'] as const) createDevVault({ root, plane });
    fs.chmodSync(path.join(root, 'bo-b', 'kek.v1.key'), 0o644);
    const wide = await refused(boot({ env: { VAR_DIR: v }, argv: [], rootDir: REPO_ROOT, log: createLogger({ sink: memorySink() }) }));
    expect(wide.reasons[0]).toMatch(/^vault: .*kek\.v1\.key: mode 644/);
    fs.chmodSync(path.join(root, 'bo-b', 'kek.v1.key'), 0o600);
    fs.copyFileSync(path.join(root, 'bo-b', 'kek.v1.key'), path.join(root, 'control', 'kek.v1.key'));
    const shared = await refused(boot({ env: { VAR_DIR: v }, argv: [], rootDir: REPO_ROOT, log: createLogger({ sink: memorySink() }) }));
    expect(shared.reasons).toEqual(['control:kek.v1 has the same key material as BO-B:kek.v1']);
  });

  it('refuses a manifest contribution the platform cannot accept (full validation at boot, exit 78) and frees the lock', async () => {
    const v = varDir();
    for (const plane of ['BO-B', 'control'] as const) createDevVault({ root: path.join(v, 'vault'), plane });
    const bad = MODULE_MANIFESTS.map((m) => (m.key === 'consent'
      ? { ...m, jobs: [{ name: 'outputs.sneaky', schedule: { every: '1h' as const }, plane: 'data' as const, runKey: () => 'k', run: async () => ({}) }] } : m));
    const e = await refused(boot({ env: { VAR_DIR: v }, argv: [], rootDir: REPO_ROOT, clock: new FakeClock(), log: createLogger({ sink: memorySink() }), manifests: bad }));
    expect(e.exitCode).toBe(78);
    expect(e.reasons.join('\n')).toMatch(/job outputs\.sneaky: the name must be 'consent\.<name>'/);
    expect(fs.existsSync(path.join(v, 'data', 'platform.lock'))).toBe(false);
  });

  it('the registry lists the 8 stub manifests in MODULE_KEYS order', () => {
    expect(manifestProblems(MODULE_MANIFESTS)).toEqual([]);
    expect(MODULE_MANIFESTS.every((m) => Object.keys(m.routes).length === 0)).toBe(true);
    expect(manifestProblems([...MODULE_MANIFESTS].reverse())[0]).toMatch(/MODULE_KEYS order/);
  });
});
