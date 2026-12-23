// `npm run alerts:drill` (§16.1, gate G09): replays a synthetic trigger for every alert code against an ISOLATED,
// freshly migrated in-memory control database (never the live one), checks storage, dedupe, SIEM, on-call e-mail and
// the lender banner, evaluates every registered scheduled rule once on an isolated data plane, and records the report
// as G09 evidence on the live control plane. Stop the dev server first. Exit 0 = drill passed, 1 = failed, 2 = error.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ObjectStore } from '../src/contracts/adapters.ts';
import { recordDrillEvidence, runAlertsDrill, type DrillReport } from '../src/platform/alerts/drill.ts';
import { BootRefusalError } from '../src/platform/config/index.ts';
import { createFieldCrypto } from '../src/platform/crypto/field.ts';
import { createDb, loadMigrations, migrationDirFor, openPglite, runMigrations, type PlaneName } from '../src/platform/db/index.ts';
import { LocalKms } from '../src/platform/kms/index.ts';
import { nullLogger } from '../src/platform/logging/index.ts';

async function isolatedPlane(name: PlaneName, rootDir: string, clock: import('../src/platform/clock/index.ts').PlatformClock) {
  const db = createDb(await openPglite({}), { plane: name, launchMode: 'dev', clock, log: nullLogger });
  await runMigrations(db, loadMigrations({ rootDir, planeDir: migrationDirFor(name) }), { log: nullLogger });
  const kms = LocalKms.fromSeed({ plane: name, seed: `alerts-drill-${name}` });
  const crypto = createFieldCrypto({ kms: () => kms, defaultPlane: name, clock });
  await db.withRole(name === 'control' ? 'ctl_system' : 'app_system', { request_id: 'req_alerts_drill', job: 'alerts.drill' }, (tx) => crypto.ensureSystemKeys(tx));
  return { db, kms, close: async () => { await db.close(); kms.destroy(); } };
}

export async function runDrill(o: { env?: Record<string, string | undefined> } = {}): Promise<{ report: DrillReport; evidence: { evidenceId: string; objectKey: string } }> {
  const { boot } = await import('../src/main.ts');
  const { createLogger } = await import('../src/platform/logging/index.ts');
  const b = await boot({ argv: [], ...(o.env ? { env: o.env } : {}), log: createLogger({ level: 'error' }) });
  const ctl = await isolatedPlane('control', b.config.rootDir, b.clock);
  const data = await isolatedPlane(b.config.webPlane, b.config.rootDir, b.clock);
  try {
    const rules = b.manifests.flatMap((m) => (m.alertRules ?? []).map((rule) => ({ owner: m.key, rule })));
    const report = await runAlertsDrill({
      control: { id: 'control', db: ctl.db, kms: ctl.kms, objects: {} as ObjectStore }, clock: b.clock, ids: b.platform.ids, rules,
      planes: [{ id: b.config.webPlane, db: data.db, kms: data.kms, objects: {} as ObjectStore }], platform: () => b.platform.platform,
    });
    const evidence = await recordDrillEvidence({ controlDb: b.platform.control.db, controlObjects: b.platform.control.objects, crypto: b.crypto,
      report, ids: b.platform.ids, now: b.clock.now() });
    return { report, evidence };
  } finally {
    await ctl.close();
    await data.close();
    await b.close();
  }
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry === fileURLToPath(import.meta.url)) {
  runDrill().then(({ report, evidence }) => {
    for (const c of report.codes) process.stdout.write(`${c.ok ? 'ok  ' : 'FAIL'} ${c.code.padEnd(5)} ${c.severity.padEnd(8)} stored=${c.stored} dedupe=${c.deduped} siem=${c.siem} email=${c.emailed ?? '-'} banner=${c.banner ?? '-'}\n`);
    for (const r of report.rules) process.stdout.write(`${r.ok ? 'ok  ' : 'FAIL'} rule ${r.code} (${r.owner}) errors=${r.errors} hits=${r.hits}\n`);
    process.stdout.write(`alerts:drill ${report.ok ? 'PASSED' : 'FAILED'} · evidence G09 ${evidence.objectKey}\n`);
    process.exit(report.ok ? 0 : 1);
  }, (e: unknown) => {
    process.stderr.write(e instanceof BootRefusalError ? `${e.message}\n` : `alerts:drill: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}\n`);
    process.exit(2);
  });
}
