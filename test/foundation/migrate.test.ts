import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MigrationChecksumError, MigrationError, MigrationLintError, lintModuleMigrations, loadMigrations, migrationDirFor, parseInventoryTags,
  runMigrations, splitSqlStatements,
} from '../../src/platform/db/index.ts';
import { openTestDb, adminSql } from '../harness/index.ts';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }); });

function tree(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-mig-'));
  roots.push(root);
  for (const [rel, body] of Object.entries(files)) {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
  }
  return root;
}

const TAG = "purpose=test;retention=life of account;class=ops;enc=none;lender_scope=none";
const goodModule = `
-- a module escape-hatch table (§2.3 item 4)
CREATE TABLE consent_audio_plays (
  id uuid PRIMARY KEY,
  text_version text NOT NULL,
  played boolean NOT NULL DEFAULT false,
  CHECK (text_version <> '')
);
CREATE INDEX ON consent_audio_plays (text_version);
ALTER TABLE consent_audio_plays ENABLE ROW LEVEL SECURITY;
ALTER TABLE consent_audio_plays FORCE ROW LEVEL SECURITY;
CREATE POLICY sys ON consent_audio_plays TO app_system USING (true);
GRANT SELECT, INSERT ON consent_audio_plays TO app_system;
COMMENT ON TABLE consent_audio_plays IS 'anonymous counts';
COMMENT ON COLUMN consent_audio_plays.id IS '${TAG}';
COMMENT ON COLUMN consent_audio_plays.text_version IS '${TAG}';
COMMENT ON COLUMN consent_audio_plays.played IS 'purpose=it''s a flag;retention=life of account;class=ops;enc=none;lender_scope=none';
`;

describe('migration runner (§2.3 item 4, §3.6)', () => {
  it('orders foundation migrations, then module migrations by key then number, with <key>:NNNN versions', () => {
    const root = tree({
      'db/migrations/bo-b/0002_helpers.sql': 'SELECT 2;',
      'db/migrations/bo-b/0001_roles.sql': 'SELECT 1;',
      'db/migrations/control/0001_roles.sql': 'SELECT 1;',
      'src/modules/profile/migrations/bo-b/0001_x.sql': goodModule.replaceAll('consent_', 'profile_'),
      'src/modules/consent/migrations/bo-b/0002_b.sql': 'SELECT 1;',
      'src/modules/consent/migrations/bo-b/0001_a.sql': goodModule,
    });
    const ms = loadMigrations({ rootDir: root, planeDir: 'bo-b' });
    expect(ms.map((m) => m.version)).toEqual(['0001', '0002', 'consent:0001', 'consent:0002', 'profile:0001']);
    expect(ms[0]?.name).toBe('0001_roles');
    expect(ms[0]?.sha256.toString('hex')).toMatch(/^[0-9a-f]{64}$/);
    expect(loadMigrations({ rootDir: root, planeDir: 'control' }).map((m) => m.version)).toEqual(['0001']);
    expect(migrationDirFor('BO-B')).toBe('bo-b');
    expect(migrationDirFor('BO-A')).toBe('bo-b');
    expect(migrationDirFor('control')).toBe('control');
    const bad = tree({ 'db/migrations/bo-b/1_roles.sql': 'SELECT 1;' });
    expect(() => loadMigrations({ rootDir: bad, planeDir: 'bo-b' })).toThrow(MigrationError);
  });

  it('applies pending migrations once, records SHA-256 checksums, and is a no-op on re-run', async () => {
    const root = tree({
      'db/migrations/bo-b/0001_t.sql': 'CREATE TABLE t (id int PRIMARY KEY);',
      'db/migrations/bo-b/0002_u.sql': 'INSERT INTO t VALUES (1); INSERT INTO t VALUES (2);',
      'src/modules/consent/migrations/bo-b/0001_audio.sql': goodModule,
    });
    const db = await openTestDb();
    const first = await runMigrations(db, loadMigrations({ rootDir: root, planeDir: 'bo-b' }));
    expect(first.applied).toEqual(['0001', '0002', 'consent:0001']);
    const rows = await adminSql<{ version: string; name: string; sha256: Buffer }>(db, 'SELECT version, name, sha256 FROM schema_migrations ORDER BY version');
    expect(rows.map((r) => r.version)).toEqual(['0001', '0002', 'consent:0001']);
    expect(rows[0]?.sha256.toString('hex')).toBe(loadMigrations({ rootDir: root, planeDir: 'bo-b' })[0]?.sha256.toString('hex'));
    const second = await runMigrations(db, loadMigrations({ rootDir: root, planeDir: 'bo-b' }));
    expect(second.applied).toEqual([]);
    expect(await adminSql(db, 'SELECT * FROM t')).toHaveLength(2);

    fs.writeFileSync(path.join(root, 'db/migrations/bo-b/0003_v.sql'), 'INSERT INTO t VALUES (3);');
    expect((await runMigrations(db, loadMigrations({ rootDir: root, planeDir: 'bo-b' }))).applied).toEqual(['0003']);
    await db.close();
  });

  it('aborts when an applied migration was modified or removed', async () => {
    const root = tree({ 'db/migrations/bo-b/0001_t.sql': 'CREATE TABLE t (id int);', 'db/migrations/bo-b/0002_u.sql': 'SELECT 1;' });
    const db = await openTestDb();
    await runMigrations(db, loadMigrations({ rootDir: root, planeDir: 'bo-b' }));
    fs.writeFileSync(path.join(root, 'db/migrations/bo-b/0001_t.sql'), 'CREATE TABLE t (id int, extra int);');
    await expect(runMigrations(db, loadMigrations({ rootDir: root, planeDir: 'bo-b' }))).rejects.toThrow(MigrationChecksumError);
    await expect(runMigrations(db, loadMigrations({ rootDir: root, planeDir: 'bo-b' }))).rejects.toThrow(/0001 was modified/);
    fs.writeFileSync(path.join(root, 'db/migrations/bo-b/0001_t.sql'), 'CREATE TABLE t (id int);');
    fs.rmSync(path.join(root, 'db/migrations/bo-b/0002_u.sql'));
    await expect(runMigrations(db, loadMigrations({ rootDir: root, planeDir: 'bo-b' }))).rejects.toThrow(/0002 was missing/);
    await db.close();
  });

  it('a failing migration is rolled back and not recorded', async () => {
    const root = tree({ 'db/migrations/bo-b/0001_t.sql': 'CREATE TABLE t (id int); INSERT INTO nope VALUES (1);' });
    const db = await openTestDb();
    await expect(runMigrations(db, loadMigrations({ rootDir: root, planeDir: 'bo-b' }))).rejects.toMatchObject({ code: '42P01' });
    expect(await adminSql(db, 'SELECT * FROM schema_migrations')).toHaveLength(0);
    expect(await adminSql(db, `SELECT to_regclass('t') AS t`)).toEqual([{ t: null }]);
    await db.close();
  });

  it('refuses to run anything when a module migration fails the lint', async () => {
    const root = tree({
      'db/migrations/bo-b/0001_t.sql': 'CREATE TABLE t (id int);',
      'src/modules/consent/migrations/bo-b/0001_bad.sql': 'DROP TABLE t;',
    });
    const db = await openTestDb();
    await expect(runMigrations(db, loadMigrations({ rootDir: root, planeDir: 'bo-b' }))).rejects.toThrow(MigrationLintError);
    expect(await adminSql(db, `SELECT to_regclass('t') AS t`)).toEqual([{ t: null }]);
    await db.close();
  });
});

describe('escape-hatch lint (§2.3 item 4)', () => {
  const lint = (sql: string) => lintModuleMigrations('consent', [{ file: 'm.sql', sql }]).map((i) => i.message);

  it('accepts a compliant migration', () => {
    expect(lint(goodModule)).toEqual([]);
  });

  it('rejects other statements, foreign tables, missing RLS, missing or bad inventory tags and forbidden words', () => {
    expect(lint('DROP TABLE consent_ledger;')[0]).toMatch(/statement not allowed/);
    expect(lint('CREATE TABLE documents_x (id int);')[0]).toMatch(/must start with consent_/);
    expect(lint('UPDATE consent_state SET status = 1;')[0]).toMatch(/not allowed/);
    expect(lint('GRANT SELECT ON consent_ledger TO app_lender;')[0]).toMatch(/only tables created by consent/);
    expect(lint('CREATE POLICY p ON consent_state TO app_lender USING (true);')[0]).toMatch(/only tables created by consent/);
    expect(lint(goodModule.replace('GRANT SELECT, INSERT ON consent_audio_plays TO app_system', 'GRANT SELECT ON consent_audio_plays TO PUBLIC'))).toEqual(['GRANT to public: only app_* / ctl_* roles']);
    expect(lint(goodModule.replace('ALTER TABLE consent_audio_plays FORCE ROW LEVEL SECURITY;', ''))).toEqual(['consent_audio_plays: missing ALTER TABLE consent_audio_plays FORCE ROW LEVEL SECURITY']);
    expect(lint(goodModule.replace(`COMMENT ON COLUMN consent_audio_plays.text_version IS '${TAG}';`, ''))).toEqual(['consent_audio_plays.text_version: missing COMMENT ON COLUMN with inventory tags']);
    expect(lint(goodModule.replace(`COMMENT ON COLUMN consent_audio_plays.id IS '${TAG}'`, "COMMENT ON COLUMN consent_audio_plays.id IS 'purpose=x;class=secret;enc=none;lender_scope=none'")))
      .toEqual(['consent_audio_plays.id: inventory tags: missing retention', 'consent_audio_plays.id: inventory tags: class=secret not in pii|financial|biometric|auth|ops|ref']);
    expect(lint(goodModule.replace('played boolean', 'idioma_preferido text, played boolean'))).toContain('forbidden attribute word "idioma" in consent_audio_plays');
    expect(lint('CREATE TABLE consent_z (id int); GRANT SELECT ON consent_z TO app_system WITH GRANT OPTION;')).toContain('GRANT … WITH GRANT OPTION is not allowed');
  });

  it('tracks tables across the module\'s files in order', () => {
    const issues = lintModuleMigrations('consent', [
      { file: '0001.sql', sql: goodModule },
      { file: '0002.sql', sql: 'CREATE INDEX ON consent_audio_plays (played);' },
    ]);
    expect(issues).toEqual([]);
  });

  it('splits statements around quotes, dollar quotes and comments', () => {
    const st = splitSqlStatements(`SELECT ';' AS a; -- c;omment
      /* block ; */ CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql;
      SELECT E'it\\'s;' ; SELECT "we;ird" FROM x`);
    expect(st.map((s) => s.text.replace(/\s+/g, ' ').trim())).toEqual([
      "SELECT ';' AS a", 'CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql', "SELECT E'it\\'s;'", 'SELECT "we;ird" FROM x',
    ]);
    expect(parseInventoryTags(TAG).tags).toEqual({ purpose: 'test', retention: 'life of account', class: 'ops', enc: 'none', lender_scope: 'none' });
    expect(parseInventoryTags('purpose=a;retention=b;class=pii;enc=b;lender_scope=income;extra=1').problems).toEqual(['unknown tag extra']);
  });
});
