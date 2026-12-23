// Schema (§4, §24.1 deliverables 5-6): both planes migrate cleanly from scratch, a re-run is a no-op, the generated
// migrations match policyMatrix.ts / inventory.ts, the checks migration catches a bad table, and every column
// carries valid inventory tags without forbidden-attribute words (NN-7).
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, loadMigrations, openPglite, parseInventoryTags, runMigrations, type PlatformDb } from '../../src/platform/db/index.ts';
import { staleGeneratedFiles } from '../../src/platform/db/genPolicies.ts';
import { forbiddenAttributeWords } from '../../src/platform/validation/words.ts';
import { REPO_ROOT, adminExec, adminSql, openMigratedDb } from '../harness/index.ts';

const planes = [
  { plane: 'control' as const, dir: 'control' as const, checks: '0010_checks.sql', count: 10 },
  { plane: 'BO-B' as const, dir: 'bo-b' as const, checks: '0030_checks.sql', count: 23 },
];

describe.each(planes)('migrations of $plane', ({ plane, dir, count }) => {
  let db: PlatformDb;
  beforeAll(async () => { db = createDb(await openPglite({ relaxedDurability: true }), { plane, launchMode: 'dev' }); });
  afterAll(() => db.close());

  it('apply cleanly to a fresh database, and a re-run is a no-op', async () => {
    const ms = loadMigrations({ rootDir: REPO_ROOT, planeDir: dir });
    const modules = ms.filter((m) => m.module).length;              // Phase B escape-hatch files ('<key>:NNNN')
    expect(ms.filter((m) => m.module).every((m) => /^[a-z]+:\d{4}$/.test(m.version))).toBe(true);
    const first = await runMigrations(db, ms);
    expect(first.applied.filter((v) => !v.includes(':'))).toHaveLength(count);
    expect(first.applied).toHaveLength(count + modules);
    const second = await runMigrations(db, ms);
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toHaveLength(count + modules);
  });
});

describe('generated migrations (§4.6 "the matrix and the SQL cannot drift")', () => {
  it('equal the generator output from policyMatrix.ts and inventory.ts', async () => {
    expect(await staleGeneratedFiles(REPO_ROOT)).toEqual([]);
  }, 60_000);
});

describe.each(planes)('schema checks of $plane', ({ plane, dir, checks }) => {
  let db: PlatformDb;
  beforeAll(async () => { db = await openMigratedDb({ plane }); });
  afterAll(() => db.close());

  const checkScript = (): string => fs.readFileSync(path.join(REPO_ROOT, 'db', 'migrations', dir, checks), 'utf8');

  it('every column has valid inventory tags without forbidden-attribute words', async () => {
    const rows = await adminSql<{ t: string; c: string; d: string | null }>(db, `
      SELECT c.relname AS t, a.attname AS c, col_description(c.oid, a.attnum) AS d
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped`);
    expect(rows.length).toBeGreaterThan(plane === 'control' ? 300 : 900);
    const problems: string[] = [];
    for (const r of rows) {
      if (!r.d) { problems.push(`${r.t}.${r.c}: no comment`); continue; }
      for (const p of parseInventoryTags(r.d).problems) problems.push(`${r.t}.${r.c}: ${p}`);
      for (const w of [...forbiddenAttributeWords(`${r.t} ${r.c}`), ...forbiddenAttributeWords(r.d)]) problems.push(`${r.t}.${r.c}: forbidden word ${w}`);
    }
    expect(problems).toEqual([]);
  });

  it('the checks migration fails for a table without forced RLS or tags, and for PUBLIC grants', async () => {
    await adminExec(db, 'CREATE TABLE zz_bad (id int)');
    await expect(adminExec(db, checkScript())).rejects.toThrow(/no forced RLS: zz_bad.*inventory tags: zz_bad\.id/);
    await adminExec(db, `ALTER TABLE zz_bad ENABLE ROW LEVEL SECURITY; ALTER TABLE zz_bad FORCE ROW LEVEL SECURITY;
      COMMENT ON COLUMN zz_bad.id IS 'purpose=test;retention=1 d;class=ops;enc=none;lender_scope=none'`);
    await expect(adminExec(db, checkScript())).resolves.toBeUndefined();
    await adminExec(db, 'GRANT SELECT ON zz_bad TO PUBLIC');
    await expect(adminExec(db, checkScript())).rejects.toThrow(/PUBLIC privilege: zz_bad/);
    await adminExec(db, 'DROP TABLE zz_bad');
  });

  it('the database session runs in UTC (SQL never depends on the host time zone)', async () => {
    const [r] = await adminSql<{ tz: string }>(db, "SELECT current_setting('TimeZone') AS tz");
    expect(r?.tz).toBe('UTC');
  });
});

describe('control plane holds no borrower personal data (§3.3)', () => {
  let db: PlatformDb;
  beforeAll(async () => { db = await openMigratedDb({ plane: 'control' }); });
  afterAll(() => db.close());

  it('has no *_enc column and borrower ids only in alerts.subject, emergency grants and legal requests', async () => {
    const cols = await adminSql<{ t: string; c: string }>(db, `
      SELECT c.relname AS t, a.attname AS c FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped`);
    expect(cols.filter((r) => r.c.endsWith('_enc'))).toEqual([]);
    expect(cols.filter((r) => /borrower_ids?$/.test(r.c)).map((r) => `${r.t}.${r.c}`).sort())
      .toEqual(['emergency_access_grants.borrower_ids', 'legal_requests.borrower_ids']);
  });

  it('BO-B has no org-credential tables', async () => {
    const bob = await openMigratedDb({ plane: 'BO-B' });
    try {
      const rows = await adminSql<{ t: string | null }>(bob, "SELECT to_regclass('webauthn_credentials')::text AS t UNION ALL SELECT to_regclass('org_sessions')::text");
      expect(rows.map((r) => r.t)).toEqual([null, null]);
    } finally {
      await bob.close();
    }
  });
});
