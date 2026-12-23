// Superuser facts about a database that has no app roles bound yet (a backup restored into memory, §3.5 restore
// test). unsafeAdmin is allowlisted only in src/platform/db/** (§4.2), so callers elsewhere use this.
import type { PlatformDb } from './db.ts';

export async function restoredDbFacts(db: PlatformDb): Promise<{ migrations: number; tables: number }> {
  const admin = db.unsafeAdmin();
  const [m] = await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM schema_migrations');
  const [t] = await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'`);
  return { migrations: m?.n ?? 0, tables: t?.n ?? 0 };
}
