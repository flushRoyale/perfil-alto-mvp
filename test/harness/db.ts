// Test databases (§21.1): in-memory PGlite per plane, either empty (with the plane's roles) or started from a
// migrated snapshot. The snapshot is built once per migration set and cached on disk at
// var/test-cache/<plane dir>-<sha of the migration files>.tar.gz (§21.1), so every test file starts from the same
// migrated state without re-running ~30 migrations.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createDb, loadMigrations, migrationDirFor, openPglite, runMigrations, type DbOptions, type PlaneName, type PlatformDb,
} from '../../src/platform/db/index.ts';
import { sha256Hex } from '../../src/platform/crypto/hash.ts';
import type { Clock } from '../../src/contracts/platform.ts';
import { FakeClock } from '../../src/platform/clock/index.ts';

export const DATA_PLANE_ROLES = ['app_auth', 'app_borrower', 'app_lender', 'app_staff', 'app_public', 'app_system'] as const;
export const CONTROL_PLANE_ROLES = ['ctl_public', 'ctl_org', 'ctl_gateway', 'ctl_system'] as const;

/** NOLOGIN roles of each plane (stand-in until the A2 migration 0001_roles creates them). */
const DATA_ROLES_SQL = `DO $$ BEGIN
  CREATE ROLE app_auth NOLOGIN; CREATE ROLE app_borrower NOLOGIN; CREATE ROLE app_lender NOLOGIN;
  CREATE ROLE app_staff NOLOGIN; CREATE ROLE app_public NOLOGIN; CREATE ROLE app_system NOLOGIN;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;`;
const CONTROL_ROLES_SQL = `DO $$ BEGIN
  CREATE ROLE ctl_public NOLOGIN; CREATE ROLE ctl_org NOLOGIN; CREATE ROLE ctl_gateway NOLOGIN; CREATE ROLE ctl_system NOLOGIN;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;`;

export interface TestDbOptions {
  plane?: PlaneName;
  launchMode?: DbOptions['launchMode'];
  clock?: Clock;
  watchdog?: DbOptions['watchdog'];
  /** Create the plane's NOLOGIN roles (until the A2 migrations do it). Default true. */
  roles?: boolean;
  /** Start from a snapshot (PlatformDb.dump()). */
  snapshot?: Blob;
  /** Start from the cached, fully migrated snapshot of the plane (foundation + module migrations). */
  migrated?: boolean;
}

/** A fresh in-memory database for one test file. Close it in afterAll. */
export async function openTestDb(o: TestDbOptions = {}): Promise<PlatformDb> {
  const plane = o.plane ?? 'BO-B';
  const snapshot = o.snapshot ?? (o.migrated ? await migratedSnapshot(plane) : undefined);
  const adapter = await openPglite({ relaxedDurability: true, ...(snapshot ? { loadDataDir: snapshot } : {}) });
  const db = createDb(adapter, {
    plane, launchMode: o.launchMode ?? 'dev', clock: o.clock ?? new FakeClock(),
    ...(o.watchdog ? { watchdog: o.watchdog } : {}),
  });
  if (o.roles !== false && !snapshot) await db.unsafeAdmin().exec(plane === 'control' ? CONTROL_ROLES_SQL : DATA_ROLES_SQL);
  return db;
}

/** Repository root (the harness lives in test/harness). */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CACHE_DIR = path.join(REPO_ROOT, 'var', 'test-cache');
const memo = new Map<string, Promise<Blob>>();

/** Cache key of a plane's migration set: SHA-256 over every migration version + checksum (and the PGlite version). */
export function migrationSetKey(plane: PlaneName, rootDir: string = REPO_ROOT): string {
  const ms = loadMigrations({ rootDir, planeDir: migrationDirFor(plane) });
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'node_modules', '@electric-sql', 'pglite', 'package.json'), 'utf8')) as { version: string };
  return sha256Hex(`${pkg.version}\n${ms.map((m) => `${m.version}:${m.sha256.toString('hex')}`).join('\n')}`).slice(0, 16);
}

/**
 * The fully migrated snapshot of a plane (gzip tarball of the data dir). Built in memory on a cache miss and written
 * atomically (temp file + rename), so parallel test processes never read a partial file.
 */
export function migratedSnapshot(plane: PlaneName = 'BO-B'): Promise<Blob> {
  const dir = migrationDirFor(plane);
  const key = `${dir}-${migrationSetKey(plane)}`;
  let p = memo.get(key);
  if (!p) {
    p = (async () => {
      const file = path.join(CACHE_DIR, `${key}.tar.gz`);
      if (fs.existsSync(file)) return new Blob([fs.readFileSync(file)]);
      const db = createDb(await openPglite({ relaxedDurability: true }), { plane, launchMode: 'dev' });
      try {
        await runMigrations(db, loadMigrations({ rootDir: REPO_ROOT, planeDir: dir }));
        const blob = await db.dump();
        fs.mkdirSync(CACHE_DIR, { recursive: true });
        const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmp, Buffer.from(await blob.arrayBuffer()));
        fs.renameSync(tmp, file);
        // snapshots of older migration sets are never read again
        for (const f of fs.readdirSync(CACHE_DIR)) {
          if (f.startsWith(`${dir}-`) && f.endsWith('.tar.gz') && f !== path.basename(file)) fs.rmSync(path.join(CACHE_DIR, f), { force: true });
        }
        return blob;
      } finally {
        await db.close();
      }
    })();
    memo.set(key, p);
  }
  return p;
}

/** A fresh, fully migrated in-memory database of the plane (shorthand for openTestDb({ migrated: true })). */
export function openMigratedDb(o: Omit<TestDbOptions, 'migrated' | 'snapshot' | 'roles'> = {}): Promise<PlatformDb> {
  return openTestDb({ ...o, migrated: true });
}

/** Admin script for tests (DDL fixtures). Superuser; tests and the harness only. */
export function adminExec(db: PlatformDb, script: string): Promise<void> {
  return db.unsafeAdmin().exec(script);
}

/** Admin SQL for tests (§21.1 `t.sql`): superuser, bypasses RLS. Tests and the harness only. */
export function adminSql<R = Record<string, unknown>>(db: PlatformDb, text: string, values: readonly unknown[] = []): Promise<readonly R[]> {
  return db.unsafeAdmin().query<R>(text, values);
}
