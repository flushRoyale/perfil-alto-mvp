// Policy matrix (§4.6 "one source for the matrix, plus a matrix test"): the migrated databases hold exactly the
// privileges of policyMatrix.ts, in both directions (table, column, view, sequence and function grants); RLS is
// enabled and forced on every table; append-only tables are never writable by an app role; every granted command
// has its policy; module escape-hatch migrations pass the lint. Behavioral probes: rls-probes.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MODULE_KEYS } from '../../src/contracts/vocab.ts';
import { lintModuleMigrations, loadMigrations, type PlatformDb } from '../../src/platform/db/index.ts';
import { PRIV_SQL, expandMatrix, matrixFor, type ExpandedTable } from '../../src/platform/db/policyMatrix.ts';
import { REPO_ROOT, adminExec, adminSql, openMigratedDb } from '../harness/index.ts';

/** §4.5 append-only tables (forbid_mutation triggers). */
const APPEND_ONLY = {
  'BO-B': ['audit_events', 'consent_ledger', 'ledger_checkpoints', 'consent_receipts', 'document_forensics', 'lender_decisions',
    'repayment_submissions', 'repayment_reports', 'review_actions', 'complaint_events', 'certificate_verifications',
    'legal_text_versions', 'ceiling_param_sets', 'shock_periods', 'benchmarks'],
  control: ['audit_events', 'ledger_checkpoints', 'launch_gate_evidence', 'incident_events'],
} as const;

const planes = [
  { plane: 'control' as const, dir: 'control' as const, moduleTable: 'console_notes', moduleRole: 'ctl_system' },
  { plane: 'BO-B' as const, dir: 'bo-b' as const, moduleTable: 'consent_audio_plays', moduleRole: 'app_system' },
];

describe.each(planes)('policy matrix of $plane', ({ plane, dir, moduleTable, moduleRole }) => {
  const matrix = matrixFor(dir);
  const expanded: ExpandedTable[] = expandMatrix(matrix);
  const roles = new Set<string>(matrix.roles);
  const inMatrix = new Set(expanded.map((t) => t.table));
  /** Module escape-hatch tables (<key>_*, §2.3 item 4) are outside the matrix; RLS and the lint still apply to them. */
  const isModuleTable = (name: string): boolean => !inMatrix.has(name) && MODULE_KEYS.some((k) => name.startsWith(`${k}_`));
  let db: PlatformDb;
  beforeAll(async () => {
    db = await openMigratedDb({ plane });
    // what a module migration may add: the comparisons below must ignore it, the RLS check must not
    await adminExec(db, `CREATE TABLE ${moduleTable} (id uuid PRIMARY KEY); ALTER TABLE ${moduleTable} ENABLE ROW LEVEL SECURITY;
      ALTER TABLE ${moduleTable} FORCE ROW LEVEL SECURITY; CREATE POLICY sys ON ${moduleTable} TO ${moduleRole} USING (true);
      GRANT SELECT ON ${moduleTable} TO ${moduleRole};`);
  });
  afterAll(() => db.close());

  it('every foundation table and view of the schema is in the matrix and vice versa', async () => {
    const rows = await adminSql<{ t: string; k: string }>(db, `SELECT c.relname AS t, c.relkind::text AS k FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v')`);
    expect(rows.some((r) => r.t === moduleTable)).toBe(true);
    const actual = rows.filter((r) => !isModuleTable(r.t)).map((r) => `${r.t}:${r.k === 'v' ? 'view' : 'table'}`).sort();
    expect(actual).toEqual(expanded.map((t) => `${t.table}:${t.kind}`).sort());
  });

  it('table and column privileges equal the matrix in both directions (incl. TRUNCATE/REFERENCES/TRIGGER never)', async () => {
    const tableAcl = await adminSql<{ t: string; role: string; priv: string }>(db, `
      SELECT c.relname AS t, r.rolname AS role, x.privilege_type AS priv
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL aclexplode(c.relacl) x JOIN pg_roles r ON r.oid = x.grantee
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v')`);
    const colAcl = await adminSql<{ t: string; col: string; role: string; priv: string }>(db, `
      SELECT c.relname AS t, a.attname AS col, r.rolname AS role, x.privilege_type AS priv
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      CROSS JOIN LATERAL aclexplode(a.attacl) x JOIN pg_roles r ON r.oid = x.grantee
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v')`);
    const actual = new Set<string>();
    for (const a of tableAcl) if (roles.has(a.role)) actual.add(`${a.t}|${a.role}|${a.priv}|*`);
    for (const a of colAcl) if (roles.has(a.role)) actual.add(`${a.t}|${a.role}|${a.priv}|${a.col}`);
    expect([...actual].filter((x) => /\|(TRUNCATE|REFERENCES|TRIGGER)\|/.test(x))).toEqual([]);     // nowhere, module tables included
    for (const x of [...actual]) if (isModuleTable(x.split('|')[0] as string)) actual.delete(x);
    const expected = new Set<string>();
    for (const t of expanded) {
      for (const c of t.cells) {
        if (c.columns) for (const col of c.columns) expected.add(`${t.table}|${c.role}|${PRIV_SQL[c.priv]}|${col}`);
        else expected.add(`${t.table}|${c.role}|${PRIV_SQL[c.priv]}|*`);
      }
    }
    expect([...actual].filter((x) => !expected.has(x)).sort()).toEqual([]);   // nothing extra
    expect([...expected].filter((x) => !actual.has(x)).sort()).toEqual([]);   // nothing missing
  });

  it('sequence USAGE is granted exactly to the inserting roles', async () => {
    const rows = await adminSql<{ s: string; role: string }>(db, `
      SELECT c.relname AS s, r.rolname AS role FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL aclexplode(c.relacl) x JOIN pg_roles r ON r.oid = x.grantee
      WHERE n.nspname = 'public' AND c.relkind = 'S'`);
    const actual = rows.filter((r) => roles.has(r.role) && !MODULE_KEYS.some((k) => r.s.startsWith(`${k}_`) && !expanded.some((t) => t.sequences.includes(r.s))))
      .map((r) => `${r.s}|${r.role}`).sort();
    const expected = expanded.flatMap((t) => t.sequences.flatMap((s) => [...new Set(t.cells.filter((c) => c.priv === 'I').map((c) => c.role))]
      .map((r) => `${s}|${r}`))).sort();
    expect(actual).toEqual(expected);
  });

  it('RLS is enabled AND forced on every table', async () => {
    const rows = await adminSql<{ t: string }>(db, `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT (c.relrowsecurity AND c.relforcerowsecurity)`);
    expect(rows).toEqual([]);
  });

  it('no app role holds UPDATE, DELETE or TRUNCATE on an append-only table, and forbid_mutation guards each of them', async () => {
    const list = APPEND_ONLY[plane];
    expect(expanded.filter((t) => t.appendOnly).map((t) => t.table).sort()).toEqual([...list].sort());
    for (const t of list) {
      for (const r of roles) {
        const [p] = await adminSql<{ u: boolean; d: boolean; tr: boolean }>(db,
          `SELECT has_table_privilege($1, $2, 'UPDATE') AS u, has_table_privilege($1, $2, 'DELETE') AS d,
                  has_table_privilege($1, $2, 'TRUNCATE') AS tr`, [r, t]);
        expect({ t, r, ...p }).toEqual({ t, r, u: false, d: false, tr: false });
      }
    }
    const trig = await adminSql<{ t: string }>(db, `SELECT DISTINCT c.relname AS t FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
      JOIN pg_proc p ON p.oid = g.tgfoid WHERE p.proname = 'forbid_mutation' AND NOT g.tgisinternal`);
    expect(trig.map((x) => x.t).sort()).toEqual([...list].sort());
  });

  it('every granted command has exactly one policy for that role, and no policy exists without a grant', async () => {
    const rows = await adminSql<{ t: string; roles: string[]; cmd: string }>(db,
      `SELECT tablename AS t, roles::text[] AS roles, cmd FROM pg_policies WHERE schemaname = 'public'`);
    const actual = rows.filter((r) => !isModuleTable(r.t)).flatMap((r) => r.roles.map((role) => `${r.t}|${role}|${r.cmd}`)).sort();
    const expected = expanded.filter((t) => t.kind === 'table').flatMap((t) => t.cells.map((c) => `${t.table}|${c.role}|${PRIV_SQL[c.priv]}`)).sort();
    expect(actual).toEqual(expected);
  });

  it('function EXECUTE privileges equal the matrix in both directions, and PUBLIC executes nothing', async () => {
    const rows = await adminSql<{ sig: string; role: string | null; grantee: number }>(db, `
      SELECT p.oid::regprocedure::text AS sig, r.rolname AS role, x.grantee::int AS grantee
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x LEFT JOIN pg_roles r ON r.oid = x.grantee
      WHERE n.nspname = 'public'`);
    expect(rows.filter((r) => r.grantee === 0).map((r) => r.sig)).toEqual([]);
    const norm = (s: string): string => s.replace(/,\s+/g, ',');
    const actual = rows.filter((r) => r.role && roles.has(r.role)).map((r) => `${norm(r.sig)}|${r.role}`).sort();
    const expected = matrix.functions.flatMap((f) => f.roles.map((r) => `${norm(f.signature)}|${r}`)).sort();
    expect(actual).toEqual(expected);
    const allSigs = [...new Set(rows.map((r) => norm(r.sig)))].sort();
    expect(allSigs).toEqual(matrix.functions.map((f) => norm(f.signature)).sort());     // every function is classified
  });

  it('module escape-hatch migrations pass the lint (§2.3 item 4)', () => {
    const ms = loadMigrations({ rootDir: REPO_ROOT, planeDir: dir });
    for (const k of MODULE_KEYS) expect(lintModuleMigrations(k, ms.filter((m) => m.module === k))).toEqual([]);
  });
});

describe('NN-8 at the database: only the borrower role may execute consent_append_grant', () => {
  it('has_function_privilege is true for app_borrower only', async () => {
    const db = await openMigratedDb({ plane: 'BO-B' });
    try {
      const rows = await adminSql<{ r: string; ok: boolean }>(db, `SELECT r AS r, has_function_privilege(r, 'consent_append_grant(jsonb, bytea)', 'EXECUTE') AS ok
        FROM unnest(ARRAY['app_auth','app_borrower','app_lender','app_staff','app_public','app_system']) r`);
      expect(rows.filter((x) => x.ok).map((x) => x.r)).toEqual(['app_borrower']);
    } finally {
      await db.close();
    }
  });
});
