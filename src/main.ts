// Boot (§3.6): 1. config → 2. vault + KMS per plane → 3. PGlite per plane + migrations (checksum-verified) →
// 4. reference + legal content → 5. services (registry manifests; fakes only in tests) → 6. manifest validation →
// 7. pilot gate check + DB-backed refusals → 8. listeners → scheduler (its first pass is the boot catch-up).
// `boot()` does 1-7 and returns the assembled platform (tests and tools use it); `main()` adds step 8.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModuleManifest } from './contracts/module.ts';
import type { PlaneId } from './contracts/primitives.ts';
import { createPlatform, type Platform, type PlatformPlane } from './platform/assembly/createPlatform.tsx';
import { manifestProblems } from './platform/assembly/manifests.ts';
import { PilotRefusalError, pilotRefusals, verifyReleaseManifest } from './platform/assembly/refusals.ts';
import { OffsetClock, systemClock, type PlatformClock } from './platform/clock/index.ts';
import { BOOT_REFUSAL_EXIT_CODE, BootRefusalError, loadConfig, sharedKeyProblems, type AppConfig, type LoadConfigInput } from './platform/config/index.ts';
import { createFieldCrypto, type PlatformFieldCrypto } from './platform/crypto/field.ts';
import { MigrationChecksumError, MigrationLintError, createDb, loadMigrations, migrationDirFor, openPglite, runMigrations, type PlaneName, type PlatformDb } from './platform/db/index.ts';
import { readClockOffset, writeClockOffset } from './platform/devtools/index.tsx';
import { SYNTHETIC_BANNER_ES } from './platform/i18n/es.ts';
import { LocalKms, VaultPermissionError } from './platform/kms/index.ts';
import { createLogger, type PlatformLogger } from './platform/logging/index.ts';
import type { OutboxSink } from './platform/notify/index.ts';
import { LocalObjectStore } from './platform/objects/index.ts';
import { MODULE_MANIFESTS } from './modules/registry.ts';

export { manifestProblems };

export interface BootOptions extends LoadConfigInput {
  clock?: PlatformClock;
  log?: PlatformLogger;
  /** Manifests to boot (default: the registry). Tests only. */
  manifests?: readonly ModuleManifest[];
  /** Extra outbox sink (tools/seed.ts captures the invite e-mails). */
  outbox?: OutboxSink;
}

export interface BootedPlatform {
  config: AppConfig;
  log: PlatformLogger;
  clock: PlatformClock;
  kms: ReadonlyMap<PlaneName, LocalKms>;
  dbs: ReadonlyMap<PlaneName, PlatformDb>;
  objects: ReadonlyMap<PlaneName, LocalObjectStore>;
  crypto: PlatformFieldCrypto;
  manifests: readonly ModuleManifest[];
  platform: Platform;
  /** Stops listeners and the scheduler, closes the databases and wipes the keys from memory. */
  close(): Promise<void>;
}

/**
 * One process per VAR_DIR (PGlite opens a data directory from one process only, §3.1): var/data/platform.lock holds the
 * pid; a live other pid refuses the boot (stop the dev server before running a tool), a stale lock is taken over.
 */
export function acquirePlatformLock(varDir: string): () => void {
  const dir = path.join(varDir, 'data');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'platform.lock');
  const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
  if (fs.existsSync(file)) {
    const pid = Number(fs.readFileSync(file, 'utf8').trim());
    if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid && alive(pid)) {
      throw new BootRefusalError([`the platform is already running (pid ${pid}) on ${varDir}; stop it first (PGlite opens a data directory from one process only)`]);
    }
  }
  fs.writeFileSync(file, String(process.pid), { mode: 0o600 });
  return () => {
    try { if (fs.readFileSync(file, 'utf8').trim() === String(process.pid)) fs.unlinkSync(file); } catch { /* already gone */ }
  };
}

/** The app clock: system time; in dev with a forward-only offset that devtools /reloj moves (persisted in var/devtools). */
function appClock(config: AppConfig): PlatformClock {
  if (config.launchMode !== 'dev' || config.nodeEnv === 'test') return systemClock;
  return new OffsetClock({ offsetMs: readClockOffset(config.varDir), onChange: (ms) => writeClockOffset(config.varDir, ms) });
}

export async function boot(o: BootOptions = {}): Promise<BootedPlatform> {
  // 1. config (throws BootRefusalError: key material, vault/data dirs inside the source tree, planes, pilot + mocks …)
  const config = loadConfig(o);
  const clock = o.clock ?? appClock(config);
  const log = o.log ?? createLogger({ level: config.logLevel, clock, includeStacks: config.launchMode === 'dev' });
  if (config.launchMode !== 'pilot') log.warn('boot.synthetic_data_only', { banner: SYNTHETIC_BANNER_ES, launch_mode: config.launchMode });
  const manifests = o.manifests ?? MODULE_MANIFESTS;
  const releaseLock = acquirePlatformLock(config.varDir);

  // 2. vault → one KMS per enabled plane + control
  const planes: { name: PlaneName; vaultDir: string; dbDir: string; objectsDir: string }[] = [
    ...config.planes.filter((p) => p.enabled).map((p) => ({ name: p.id, vaultDir: p.vaultDir as string, dbDir: p.dbDir as string, objectsDir: p.objectsDir as string })),
    { name: 'control' as const, vaultDir: config.control.vaultDir, dbDir: config.control.dbDir, objectsDir: config.control.objectsDir },
  ];
  const kms = new Map<PlaneName, LocalKms>();
  const dbs = new Map<PlaneName, PlatformDb>();
  const objects = new Map<PlaneName, LocalObjectStore>();
  let platform: Platform | null = null;
  const close = async (): Promise<void> => {
    if (platform) await platform.stop().catch((e: unknown) => log.error('boot.stop_failed', {}, e));
    for (const d of dbs.values()) await d.close().catch(() => {});
    for (const k of kms.values()) k.destroy();
    releaseLock();
  };
  try {
    if (config.kms.provider !== 'local') throw new BootRefusalError([`KMS provider ${config.kms.provider} has no implementation in the MVP`]);
    for (const p of planes) {
      try {
        kms.set(p.name, LocalKms.open({ dir: p.vaultDir, plane: p.name, launchMode: config.launchMode }));
      } catch (e) {
        if (e instanceof VaultPermissionError) {
          const missing = e.problems.some((x) => x.endsWith(': missing'));
          throw new BootRefusalError(missing ? [`vault for ${p.name} not found at ${p.vaultDir} (run npm run setup)`] : e.problems.map((x) => `vault: ${x}`));
        }
        throw e;
      }
    }
    const shared = sharedKeyProblems(Object.fromEntries([...kms].map(([n, k]) => [n, k.fingerprints()])));
    if (shared.length) throw new BootRefusalError(shared);

    // 3. databases + migrations (checksum-verified), object stores (WORM emulation)
    for (const p of planes) {
      fs.mkdirSync(path.dirname(p.dbDir), { recursive: true, mode: 0o700 });
      const db = createDb(await openPglite({ dataDir: p.dbDir }), {
        plane: p.name, launchMode: config.launchMode, clock, log,
        watchdog: { mode: config.launchMode === 'dev' ? 'abort' : 'log' },
      });
      dbs.set(p.name, db);
      try {
        const report = await runMigrations(db, loadMigrations({ rootDir: config.rootDir, planeDir: migrationDirFor(p.name) }), { log });
        log.info('boot.migrations', { plane: p.name, applied: report.applied.length, already: report.alreadyApplied.length });
      } catch (e) {
        if (e instanceof MigrationChecksumError || e instanceof MigrationLintError) throw new BootRefusalError([e.message]);
        throw e;
      }
      fs.mkdirSync(p.objectsDir, { recursive: true, mode: 0o700 });
      objects.set(p.name, new LocalObjectStore({ root: p.objectsDir, clock }));
    }

    // FieldCrypto (each plane's own KMS) + the system DEKs of every plane
    const crypto = createFieldCrypto({ kms: (n) => kms.get(n) as LocalKms, defaultPlane: config.webPlane, clock });
    for (const [name, db] of dbs) {
      const created = await db.withRole(name === 'control' ? 'ctl_system' : 'app_system', { request_id: 'req_boot_system_keys', job: 'boot.system_keys' }, (tx) => crypto.ensureSystemKeys(tx));
      if (created.length) log.info('boot.system_keys_created', { plane: name, purposes: created.length });
    }

    // 4-6. content, services, mounting and full manifest validation (createPlatform collects every problem)
    const dataPlanes: PlatformPlane[] = planes.filter((p) => p.name !== 'control').map((p) => ({
      id: p.name as PlaneId, db: dbs.get(p.name) as PlatformDb, kms: kms.get(p.name) as LocalKms, objects: objects.get(p.name) as LocalObjectStore,
    }));
    const backupKek = path.join(config.vaultDir, 'backup');
    if (!fs.existsSync(backupKek)) log.warn('boot.backup_kek_missing', { note: 'backup jobs disabled until npm run setup creates the backup KEK' });
    platform = await createPlatform({
      config, clock, log, dataPlanes, crypto, manifests, ...(o.outbox ? { outbox: o.outbox } : {}),
      control: { db: dbs.get('control') as PlatformDb, kms: kms.get('control') as LocalKms, objects: objects.get('control') as LocalObjectStore },
      ...(fs.existsSync(backupKek) ? { backup: { backupsDir: path.join(config.varDir, 'backups'), vaultRoot: config.vaultDir, dbFor: (n: PlaneName) => dbs.get(n) as PlatformDb } } : {}),
    });
    if (platform.problems.length) throw new BootRefusalError(platform.problems);

    // 7. pilot: launch gates (NO-GO ⇒ exit 78 with the table), legal texts, ceiling parameters, synthetic rows, release manifest
    if (config.launchMode === 'pilot') {
      const controlKms = kms.get('control') as LocalKms;
      const r = await pilotRefusals({ gates: platform.gates, legal: platform.legal, webDb: platform.planes.webPlane().db, controlDb: platform.control.db,
        varDir: config.varDir, launchMode: config.launchMode, verifyRelease: () => verifyReleaseManifest({ rootDir: config.rootDir, varDir: config.varDir, kms: controlKms }) });
      if (r.reasons.length) throw new PilotRefusalError(r.reasons, r.gatesTable);
    }
    log.info('boot.ready', { launch_mode: config.launchMode, planes: [...dbs.keys()].join(','), web_plane: config.webPlane });
    return { config, log, clock, kms, dbs, objects, crypto, manifests, platform, close };
  } catch (e) {
    await close();
    throw e;
  }
}

/** The boot warning (§2.3 item 3): route constants nobody serves yet. Phase C turns it into a failure. */
export function unservedRoutesWarning(routes: readonly string[]): string {
  if (routes.length === 0) return '';
  return [`AVISO: ${routes.length} rutas declaradas en src/contracts/routes.ts todavía no tienen página (Fase B las implementa):`,
    ...routes.map((r) => `  ${r}`)].join('\n');
}

async function main(): Promise<void> {
  let p: BootedPlatform;
  try {
    p = await boot();
  } catch (e) {
    if (e instanceof BootRefusalError) {
      if (e instanceof PilotRefusalError && e.gatesTable) process.stderr.write(`${e.gatesTable}\n`);
      process.stderr.write(`${e.message}\n`);
      process.exit(BOOT_REFUSAL_EXIT_CODE);
    }
    process.stderr.write(`boot failed: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}\n`);
    process.exit(1);
  }
  // 8. listeners → scheduler (first pass = catch-up)
  const listeners = await p.platform.start();
  const unserved = p.platform.unservedRoutes();
  p.log.warn('boot.unserved_routes', { count: unserved.length, first: unserved.slice(0, 50) });
  process.stderr.write(`${unservedRoutesWarning(unserved)}\n`);
  const label = (l: { kind: string; role?: string }): string => (l.role === 'redirect' ? 'http→https' : l.kind);
  for (const l of listeners) p.log.info('boot.listening', { listener: label(l), origin: l.origin });
  process.stdout.write(`Perfil Alto (${p.config.launchMode}) escuchando:\n${listeners.map((l) => `  ${label(l).padEnd(10)} ${l.origin}`).join('\n')}\n`);

  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    p.log.info('boot.stopping', { signal });
    void p.close().then(() => process.exit(0), () => process.exit(1));
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry === fileURLToPath(import.meta.url)) void main();
