// Migration runner (§2.3 item 4, §3.6 step 3): foundation migrations db/migrations/<plane dir>/NNNN_*.sql, then the
// module escape hatch src/modules/<key>/migrations/<plane dir>/NNNN_*.sql ordered by <key> then NNNN (version
// '<key>:NNNN'). Checksums (SHA-256) are recorded in schema_migrations; a modified or missing applied migration
// aborts. Module migrations are linted first: only CREATE TABLE <key>_*, CREATE INDEX … ON <key>_*, CREATE POLICY
// … ON <key>_*, GRANT … ON <key>_*, COMMENT ON, plus ALTER TABLE <key>_* ENABLE|FORCE ROW LEVEL SECURITY (required);
// every column needs inventory tags.
import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from '../../contracts/platform.ts';
import { MODULE_KEYS, type ModuleKey } from '../../contracts/vocab.ts';
import { sha256 } from '../crypto/hash.ts';
import { forbiddenAttributeWords } from '../validation/words.ts';
import type { PlaneName, PlatformDb } from './db.ts';
import { decodeSqlString, matchParen, parseInventoryTags, splitSqlStatements, splitTopLevel } from './sqlText.ts';

export type MigrationPlaneDir = 'control' | 'bo-b';

/** Control uses db/migrations/control; every data plane uses the data-plane schema db/migrations/bo-b (MVP). */
export function migrationDirFor(plane: PlaneName): MigrationPlaneDir {
  return plane === 'control' ? 'control' : 'bo-b';
}

export interface Migration {
  version: string;            // '0001' (foundation) or '<key>:0001' (module)
  name: string;               // file name without extension
  file: string;               // absolute path
  sql: string;
  sha256: Buffer;
  module: ModuleKey | null;
}

const FILE_RE = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export class MigrationError extends Error {
  constructor(message: string) { super(message); this.name = 'MigrationError'; }
}
/** An applied migration whose file changed or disappeared: boot aborts (§3.6). */
export class MigrationChecksumError extends MigrationError {
  constructor(readonly version: string, reason: 'modified' | 'missing') {
    super(`migration ${version} was ${reason} after being applied`);
    this.name = 'MigrationChecksumError';
  }
}
export interface LintIssue { module: ModuleKey; file: string; line: number; message: string }
export class MigrationLintError extends MigrationError {
  constructor(readonly issues: readonly LintIssue[]) {
    super(`module migrations rejected:\n${issues.map((i) => `  ${i.file}:${i.line} ${i.message}`).join('\n')}`);
    this.name = 'MigrationLintError';
  }
}

function readDir(dir: string, module: ModuleKey | null): Migration[] {
  if (!fs.existsSync(dir)) return [];
  const seen = new Set<string>();
  return fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => {
    const m = FILE_RE.exec(f);
    if (!m) throw new MigrationError(`bad migration file name ${path.join(dir, f)} (want NNNN_name.sql)`);
    const num = m[1] as string;
    if (seen.has(num)) throw new MigrationError(`duplicate migration number ${num} in ${dir}`);
    seen.add(num);
    const file = path.join(dir, f);
    const bytes = fs.readFileSync(file);
    return { version: module ? `${module}:${num}` : num, name: f.slice(0, -4), file, sql: bytes.toString('utf8'), sha256: sha256(bytes), module };
  });
}

/** Loads the plane's migrations in run order (foundation, then modules by key, then number). */
export function loadMigrations(o: { rootDir: string; planeDir: MigrationPlaneDir; modules?: readonly ModuleKey[] }): Migration[] {
  const foundation = readDir(path.join(o.rootDir, 'db', 'migrations', o.planeDir), null);
  const keys = [...(o.modules ?? MODULE_KEYS)].sort();
  const modules = keys.flatMap((k) => readDir(path.join(o.rootDir, 'src', 'modules', k, 'migrations', o.planeDir), k));
  return [...foundation, ...modules];
}

// ── escape-hatch lint ────────────────────────────────────────────────────────────────────────────
const IDENT = '[a-z_][a-z0-9_]*';
const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * Lints one module's escape-hatch migrations (all files of that module, in order). Statements may only touch
 * tables named `<key>_*` that these files create; created tables must ENABLE and FORCE row level security; every
 * column needs a COMMENT with inventory tags (§4.1); no forbidden-attribute words (NN-7).
 */
export function lintModuleMigrations(module: ModuleKey, files: readonly { file: string; sql: string }[]): LintIssue[] {
  const issues: LintIssue[] = [];
  const prefix = `${module}_`;
  const tables = new Map<string, { file: string; line: number; columns: string[] }>();
  const rls = new Map<string, { enable: boolean; force: boolean }>();
  const comments = new Map<string, string>();                     // 'table.column' → comment text
  const own = (t: string): boolean => tables.has(t);
  for (const { file, sql } of files) {
    const add = (line: number, message: string): void => { issues.push({ module, file, line, message }); };
    for (const st of splitSqlStatements(sql)) {
      const s = norm(st.text);
      let m: RegExpExecArray | null;
      if ((m = new RegExp(`^CREATE TABLE (${IDENT}) ?\\(`, 'i').exec(s))) {
        const t = (m[1] as string).toLowerCase();
        if (!t.startsWith(prefix)) { add(st.line, `CREATE TABLE ${t}: table names must start with ${prefix}`); continue; }
        if (tables.has(t)) { add(st.line, `table ${t} created twice`); continue; }
        const open = s.indexOf('(');
        const close = matchParen(s, open);
        if (close < 0) { add(st.line, `CREATE TABLE ${t}: unbalanced parentheses`); continue; }
        const columns: string[] = [];
        for (const el of splitTopLevel(s.slice(open + 1, close))) {
          if (/^(CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN|EXCLUDE|LIKE)\b/i.test(el)) continue;
          const cm = new RegExp(`^(${IDENT})\\s`, 'i').exec(`${el} `);
          if (!cm) { add(st.line, `CREATE TABLE ${t}: unsupported column definition "${el.slice(0, 40)}"`); continue; }
          columns.push((cm[1] as string).toLowerCase());
        }
        tables.set(t, { file, line: st.line, columns });
        for (const w of [t, ...columns].flatMap(forbiddenAttributeWords)) add(st.line, `forbidden attribute word "${w}" in ${t}`);
      } else if ((m = new RegExp(`^CREATE (?:UNIQUE )?INDEX (?:IF NOT EXISTS )?(?:${IDENT} )?ON (?:ONLY )?(${IDENT})\\b`, 'i').exec(s))) {
        const t = (m[1] as string).toLowerCase();
        if (!own(t)) add(st.line, `CREATE INDEX on ${t}: only tables created by ${module}'s migrations`);
      } else if ((m = new RegExp(`^CREATE POLICY ${IDENT} ON (${IDENT})\\b`, 'i').exec(s))) {
        const t = (m[1] as string).toLowerCase();
        if (!own(t)) add(st.line, `CREATE POLICY on ${t}: only tables created by ${module}'s migrations`);
      } else if ((m = /^GRANT (.+?) ON (?:TABLE )?(.+?) TO (.+)$/i.exec(s))) {
        const targets = (m[2] as string).split(',').map((x) => x.trim().toLowerCase());
        for (const t of targets) if (!own(t)) add(st.line, `GRANT on ${t}: only tables created by ${module}'s migrations`);
        if (/\bWITH GRANT OPTION\b/i.test(m[3] as string)) add(st.line, 'GRANT … WITH GRANT OPTION is not allowed');
        for (const r of (m[3] as string).replace(/\bWITH GRANT OPTION\b/i, '').split(',').map((x) => x.trim().toLowerCase())) {
          if (!/^(app|ctl)_[a-z]+$/.test(r)) add(st.line, `GRANT to ${r}: only app_* / ctl_* roles`);
        }
      } else if ((m = new RegExp(`^ALTER TABLE (?:ONLY )?(${IDENT}) (ENABLE|FORCE) ROW LEVEL SECURITY$`, 'i').exec(s))) {
        const t = (m[1] as string).toLowerCase();
        if (!own(t)) { add(st.line, `ALTER TABLE ${t}: only tables created by ${module}'s migrations`); continue; }
        const r = rls.get(t) ?? { enable: false, force: false };
        if ((m[2] as string).toUpperCase() === 'ENABLE') r.enable = true; else r.force = true;
        rls.set(t, r);
      } else if ((m = new RegExp(`^COMMENT ON (TABLE|COLUMN) (${IDENT})(?:\\.(${IDENT}))? IS (.+)$`, 'i').exec(s))) {
        const kind = (m[1] as string).toUpperCase();
        const t = (m[2] as string).toLowerCase();
        const col = m[3]?.toLowerCase();
        const text = decodeSqlString(m[4] as string);
        if (!own(t)) { add(st.line, `COMMENT ON ${t}: only tables created by ${module}'s migrations`); continue; }
        if (text === null) { add(st.line, 'COMMENT text must be a plain string literal'); continue; }
        for (const w of forbiddenAttributeWords(text)) add(st.line, `forbidden attribute word "${w}" in a comment on ${t}`);
        if (kind === 'COLUMN') {
          if (!col) { add(st.line, 'COMMENT ON COLUMN needs table.column'); continue; }
          comments.set(`${t}.${col}`, text);
        }
      } else {
        add(st.line, `statement not allowed in a module migration: "${s.slice(0, 60)}"`);
      }
    }
  }
  for (const [t, info] of tables) {
    const add = (message: string): void => { issues.push({ module, file: info.file, line: info.line, message }); };
    const r = rls.get(t);
    if (!r?.enable) add(`${t}: missing ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
    if (!r?.force) add(`${t}: missing ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
    for (const c of info.columns) {
      const text = comments.get(`${t}.${c}`);
      if (text === undefined) { add(`${t}.${c}: missing COMMENT ON COLUMN with inventory tags`); continue; }
      for (const p of parseInventoryTags(text).problems) add(`${t}.${c}: inventory tags: ${p}`);
    }
  }
  return issues;
}

// ── runner ───────────────────────────────────────────────────────────────────────────────────────
const BOOTSTRAP = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY, name text NOT NULL, sha256 bytea NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`;

export interface MigrationReport { applied: string[]; alreadyApplied: string[] }

/** Lints, verifies checksums and applies pending migrations (each in its own superuser transaction). Idempotent. */
export async function runMigrations(db: PlatformDb, migrations: readonly Migration[], o: { log?: Logger } = {}): Promise<MigrationReport> {
  const byModule = new Map<ModuleKey, Migration[]>();
  for (const m of migrations) if (m.module) byModule.set(m.module, [...(byModule.get(m.module) ?? []), m]);
  const issues = [...byModule].flatMap(([k, ms]) => lintModuleMigrations(k, ms));
  if (issues.length) throw new MigrationLintError(issues);
  const versions = new Set<string>();
  for (const m of migrations) {
    if (versions.has(m.version)) throw new MigrationError(`duplicate migration version ${m.version}`);
    versions.add(m.version);
  }

  const admin = db.unsafeAdmin();
  await admin.exec(BOOTSTRAP);
  const applied = await admin.query<{ version: string; sha256: Uint8Array }>('SELECT version, sha256 FROM schema_migrations ORDER BY version');
  const files = new Map(migrations.map((m) => [m.version, m]));
  for (const row of applied) {
    const m = files.get(row.version);
    if (!m) throw new MigrationChecksumError(row.version, 'missing');
    if (!Buffer.from(row.sha256).equals(m.sha256)) throw new MigrationChecksumError(row.version, 'modified');
  }
  const done = new Set(applied.map((r) => r.version));
  const report: MigrationReport = { applied: [], alreadyApplied: [...done] };
  for (const m of migrations) {
    if (done.has(m.version)) continue;
    await admin.transaction(async (s) => {
      await s.exec(m.sql);
      await s.query('INSERT INTO schema_migrations (version, name, sha256) VALUES ($1, $2, $3)', [m.version, m.name, m.sha256]);
    });
    report.applied.push(m.version);
    o.log?.info('db.migration_applied', { plane: db.plane, version: m.version });
  }
  return report;
}
