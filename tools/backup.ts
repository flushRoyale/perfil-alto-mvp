// `npm run backup:snapshot` / `npm run backup:restore-test` (§3.5, G07): runs the foundation jobs backup.snapshot (each
// plane's data directory, encrypted with the separate backup KEK into var/backups/<plane>/<slot>.pgdump.enc, 35 days)
// and backup.restore_test (decrypts the newest backup of every plane into a fresh in-memory database, checks schema
// and chains, records gate G07 evidence) now, outside their schedule. Stop the dev server first. Exit 0 = ok, 1 = a
// failed run, 2 = usage / boot error.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BootRefusalError } from '../src/platform/config/index.ts';
import type { RunReport } from '../src/platform/jobs/scheduler.ts';

const JOBS = { snapshot: 'backup.snapshot', 'restore-test': 'backup.restore_test' } as const;

export async function runBackup(cmd: keyof typeof JOBS, o: { env?: Record<string, string | undefined> } = {}): Promise<RunReport[]> {
  const { boot } = await import('../src/main.ts');
  const { createLogger } = await import('../src/platform/logging/index.ts');
  const b = await boot({ argv: [], ...(o.env ? { env: o.env } : {}), log: createLogger({ level: 'error' }) });
  try {
    const job = JOBS[cmd];
    if (!b.platform.scheduler.jobs().some((j) => j.name === job)) throw new BootRefusalError([`${job} is not available: the backup KEK is missing (run npm run setup)`]);
    return await b.platform.scheduler.runNow(job, { runKey: `manual:${b.clock.now().toISOString()}` });
  } finally {
    await b.close();
  }
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2];
  if (cmd !== 'snapshot' && cmd !== 'restore-test') {
    process.stderr.write('uso: tsx tools/backup.ts snapshot|restore-test\n');
    process.exit(2);
  }
  runBackup(cmd).then((reports) => {
    for (const r of reports) process.stdout.write(`${r.job} ${r.plane} ${r.status}${r.error ? ` (${r.error})` : ''} ${JSON.stringify(r.stats ?? {})}\n`);
    process.exit(reports.every((r) => r.status !== 'failed') ? 0 : 1);
  }, (e: unknown) => {
    process.stderr.write(e instanceof BootRefusalError ? `${e.message}\n` : `backup: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}\n`);
    process.exit(2);
  });
}
