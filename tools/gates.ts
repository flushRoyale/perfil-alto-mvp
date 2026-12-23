// `npm run gates [--json]` (§21.5): the launch-gate report. Boots the platform without listeners (stop the dev server
// first: PGlite opens a data directory from one process only), runs gates.evaluate() (every auto-check, stored as
// last_auto_result) and prints the table (or JSON). Exit codes: 0 = GO, 1 = NO-GO, 2 = error.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BootRefusalError } from '../src/platform/config/index.ts';
import { formatGatesTable, type GatesReport } from '../src/platform/gates/service.ts';

export async function runGates(o: { env?: Record<string, string | undefined> } = {}): Promise<{ report: GatesReport; table: string; launchMode: string }> {
  const { boot } = await import('../src/main.ts');
  const { createLogger } = await import('../src/platform/logging/index.ts');
  const b = await boot({ argv: [], ...(o.env ? { env: o.env } : {}), log: createLogger({ level: 'error' }) });
  try {
    const report = await b.platform.gates.evaluate();
    return { report, table: formatGatesTable(report, { launchMode: b.config.launchMode }), launchMode: b.config.launchMode };
  } finally {
    await b.close();
  }
}

export function gatesJson(r: GatesReport, launchMode: string): Record<string, unknown> {
  return {
    at: r.at.toISOString(), launch_mode: launchMode, result: r.go ? 'GO' : 'NO-GO', blocking_not_approved: r.blockingNotApproved,
    gates: r.rows.map((g) => ({ id: g.id, title_es: g.titleEs, title_en: g.titleEn, kind: g.kind, blocking: g.blocking, status: g.status,
      auto_check: g.autoCheck, evidence: g.evidenceCount })),
  };
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry === fileURLToPath(import.meta.url)) {
  runGates().then(({ report, table, launchMode }) => {
    process.stdout.write(process.argv.includes('--json') ? `${JSON.stringify(gatesJson(report, launchMode), null, 2)}\n` : `${table}\n`);
    process.exit(report.go ? 0 : 1);
  }, (e: unknown) => {
    process.stderr.write(e instanceof BootRefusalError ? `${e.message}\n` : `gates: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}\n`);
    process.exit(2);
  });
}
