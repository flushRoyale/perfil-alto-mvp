// `npm run audit:verify [--plane BO-B|control|all] [--ledger audit|consent|all] [--from YYYY-MM-DD] [--witness <dir>]
//  [--json] [--demo-tamper]` (§18.4). Opens each plane's on-disk database, vault and object store (stop the dev
// server first: PGlite holds one process per data directory) and runs the nine checks of src/platform/ledger/verify.ts.
// Exit codes: 0 = all good (summary), 1 = integrity failure naming the first failing seq and check, 2 = usage error.
// --demo-tamper (LAUNCH_MODE=dev only) rewrites the latest audit event first, so the run shows its detection (§18.3).
import fs from 'node:fs';
import path from 'node:path';
import type { PlaneId } from '../src/contracts/primitives.ts';
import { systemClock } from '../src/platform/clock/index.ts';
import { BootRefusalError, loadConfig, type AppConfig } from '../src/platform/config/index.ts';
import { createFieldCrypto } from '../src/platform/crypto/field.ts';
import { createDb, openPglite, relationExists, type PlaneName, type PlatformDb } from '../src/platform/db/index.ts';
import { LocalKms } from '../src/platform/kms/index.ts';
import { demoTamper, describeReport, verifyLedgers, type LedgerName, type VerifyReport } from '../src/platform/ledger/index.ts';
import { LocalObjectStore } from '../src/platform/objects/index.ts';

interface Args { planes: PlaneName[] | 'all'; ledger: LedgerName | 'all'; from?: string; witness?: string; json: boolean; demoTamper: boolean }

class UsageError extends Error {}

export function parseArgs(argv: readonly string[]): Args {
  const a: Args = { planes: 'all', ledger: 'all', json: false, demoTamper: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const val = (): string => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${k} needs a value`);
      return v;
    };
    switch (k) {
      case '--plane': { const v = val(); a.planes = v === 'all' ? 'all' : [v as PlaneName]; break; }
      case '--ledger': { const v = val(); if (!['audit', 'consent', 'all'].includes(v)) throw new UsageError(`bad --ledger ${v}`); a.ledger = v as Args['ledger']; break; }
      case '--from': { const v = val(); if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new UsageError('--from must be YYYY-MM-DD'); a.from = v; break; }
      case '--witness': a.witness = path.resolve(val()); break;
      case '--json': a.json = true; break;
      case '--demo-tamper': a.demoTamper = true; break;
      default: throw new UsageError(`unknown argument ${k}`);
    }
  }
  return a;
}

function planesOf(cfg: AppConfig, sel: Args['planes']): { name: PlaneName; dbDir: string; vaultDir: string; objectsDir: string }[] {
  const all = [
    ...cfg.planes.filter((p) => p.enabled).map((p) => ({ name: p.id as PlaneName, dbDir: p.dbDir as string, vaultDir: p.vaultDir as string, objectsDir: p.objectsDir as string })),
    { name: 'control' as PlaneName, dbDir: cfg.control.dbDir, vaultDir: cfg.control.vaultDir, objectsDir: cfg.control.objectsDir },
  ];
  if (sel === 'all') return all;
  const picked = all.filter((p) => sel.includes(p.name));
  if (picked.length !== sel.length) throw new UsageError(`unknown or disabled plane ${sel.join(',')}`);
  return picked;
}

async function main(): Promise<number> {
  let args: Args;
  let cfg: AppConfig;
  try {
    args = parseArgs(process.argv.slice(2));
    cfg = loadConfig({ env: process.env });
  } catch (e) {
    process.stderr.write(`${e instanceof UsageError || e instanceof BootRefusalError ? e.message : String(e)}\n`);
    return 2;
  }
  const reports: VerifyReport[] = [];
  let tampered = false;                                        // --demo-tamper: the first plane (in order) that has audit records
  for (const p of planesOf(cfg, args.planes)) {
    if (!fs.existsSync(p.dbDir) || !fs.existsSync(p.vaultDir)) {
      process.stderr.write(`${p.name}: no database or vault at ${p.dbDir} (run npm run setup)\n`);
      return 2;
    }
    const kms = LocalKms.open({ dir: p.vaultDir, plane: p.name as PlaneId | 'control', launchMode: cfg.launchMode });
    const db: PlatformDb = createDb(await openPglite({ dataDir: p.dbDir }), { plane: p.name, launchMode: cfg.launchMode, clock: systemClock });
    try {
      if (!(await relationExists(db, 'ledger_heads'))) {
        process.stderr.write(`${p.name}: database not migrated (run npm run setup)\n`);
        return 2;
      }
      if (args.demoTamper) {
        if (cfg.launchMode !== 'dev') { process.stderr.write('--demo-tamper runs only with LAUNCH_MODE=dev\n'); return 2; }
        if (!tampered) {
          const seq = await demoTamper(db, { launchMode: cfg.launchMode });
          if (seq !== null) {
            tampered = true;
            if (!args.json) process.stdout.write(`${p.name}: demo tamper rewrote audit seq ${seq}\n`);
          }
        }
      }
      const crypto = createFieldCrypto({ kms: () => kms, defaultPlane: p.name, clock: systemClock });
      const objects = new LocalObjectStore({ root: p.objectsDir, clock: systemClock });
      reports.push(await verifyLedgers({
        db, plane: p.name, kms, objects, crypto,
        ...(args.ledger === 'all' ? {} : { ledgers: [args.ledger] }),
        ...(args.from ? { from: args.from } : {}), ...(args.witness ? { witnessDir: args.witness } : {}),
      }));
    } finally {
      await db.close();
      kms.destroy();
    }
  }
  if (args.demoTamper && !tampered) process.stderr.write('--demo-tamper: no audit records to tamper yet (run npm run setup)\n');
  if (args.json) process.stdout.write(`${JSON.stringify({ ok: reports.every((r) => r.ok), reports }, null, 2)}\n`);
  else for (const r of reports) process.stdout.write(`${describeReport(r)}\n`);
  return reports.every((r) => r.ok) ? 0 : 1;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry.endsWith(`${path.sep}tools${path.sep}audit-verify.ts`)) {
  main().then((code) => process.exit(code), (e: unknown) => {
    process.stderr.write(`audit-verify failed: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(2);
  });
}
