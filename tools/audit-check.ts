// `tsx tools/audit-check.ts` (the last step of `npm run check`, orchestrator decision 2026-10-13, replaces
// `npm audit --audit-level=high`): runs `npm audit --json` and fails on any high or critical advisory that is not
// listed in docs/security/audit-exceptions.json or whose exception has expired. Each exception records id (GHSA),
// package, reason, mitigation, expires (ISO date) and approved_by. Exit 0 = clean or fully excepted, 1 = an
// unexcepted / expired advisory, 2 = npm audit could not run or answered something unreadable.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EXCEPTIONS_FILE = path.join(ROOT, 'docs', 'security', 'audit-exceptions.json');

export interface AuditException { id: string; package: string; reason: string; mitigation: string; expires: string; approved_by: string; range?: string }
export interface Advisory { id: string; package: string; severity: 'low' | 'moderate' | 'high' | 'critical'; title: string; url: string }
export interface AuditVerdict { ok: boolean; blocking: (Advisory & { why: 'not_excepted' | 'expired' })[]; excepted: (Advisory & { expires: string })[]; lower: number }

/** Advisories of an `npm audit --json` report (npm ≥ 7 format), deduplicated by id + package. */
export function advisoriesOf(report: unknown): Advisory[] {
  const vulns = (report as { vulnerabilities?: Record<string, { via?: unknown[] }> }).vulnerabilities;
  if (!vulns || typeof vulns !== 'object') throw new Error('npm audit --json: no "vulnerabilities" object');
  const out = new Map<string, Advisory>();
  for (const [pkg, v] of Object.entries(vulns)) {
    for (const via of v.via ?? []) {
      if (!via || typeof via !== 'object') continue;                  // a string: the advisory is listed under that package
      const a = via as { url?: string; title?: string; severity?: string; name?: string; source?: number };
      const id = /GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}/.exec(a.url ?? '')?.[0] ?? `npm-${a.source ?? 'unknown'}`;
      const name = a.name ?? pkg;
      const sev = (a.severity ?? 'low') as Advisory['severity'];
      out.set(`${id}|${name}`, { id, package: name, severity: sev, title: a.title ?? '', url: a.url ?? '' });
    }
  }
  return [...out.values()];
}

/** The verdict for `today` (YYYY-MM-DD, La Paz): an exception is valid while today < expires. */
export function evaluateAudit(advisories: readonly Advisory[], exceptions: readonly AuditException[], today: string): AuditVerdict {
  const v: AuditVerdict = { ok: true, blocking: [], excepted: [], lower: 0 };
  for (const a of advisories) {
    if (a.severity !== 'high' && a.severity !== 'critical') { v.lower++; continue; }
    const e = exceptions.find((x) => x.id === a.id && x.package === a.package);
    if (!e) v.blocking.push({ ...a, why: 'not_excepted' });
    else if (!(today < e.expires)) v.blocking.push({ ...a, why: 'expired' });
    else v.excepted.push({ ...a, expires: e.expires });
  }
  v.ok = v.blocking.length === 0;
  return v;
}

export function readExceptions(file = EXCEPTIONS_FILE): AuditException[] {
  const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { exceptions?: AuditException[] };
  const list = j.exceptions ?? [];
  for (const e of list) {
    for (const k of ['id', 'package', 'reason', 'mitigation', 'expires', 'approved_by'] as const) {
      if (typeof e[k] !== 'string' || e[k].trim() === '') throw new Error(`audit exception ${e.id ?? '?'}: missing ${k}`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.expires)) throw new Error(`audit exception ${e.id}: expires must be YYYY-MM-DD`);
  }
  return list;
}

const laPazToday = (): string => new Date(Date.now() - 4 * 3_600_000).toISOString().slice(0, 10);

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry === fileURLToPath(import.meta.url)) {
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['audit', '--json'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  let verdict: AuditVerdict;
  try {
    verdict = evaluateAudit(advisoriesOf(JSON.parse(r.stdout || '{}')), readExceptions(), laPazToday());
  } catch (e) {
    process.stderr.write(`audit-check: ${e instanceof Error ? e.message : String(e)}\n${(r.stderr ?? '').slice(0, 500)}\n`);
    process.exit(2);
  }
  for (const a of verdict.excepted) process.stdout.write(`excepted  ${a.severity.padEnd(8)} ${a.id} ${a.package} (until ${a.expires})\n`);
  for (const a of verdict.blocking) process.stdout.write(`BLOCKING  ${a.severity.padEnd(8)} ${a.id} ${a.package} ${a.why} — ${a.title}\n`);
  process.stdout.write(verdict.ok ? `audit-check: OK (${verdict.excepted.length} excepted high/critical, ${verdict.lower} lower)\n`
    : `audit-check: FAIL (${verdict.blocking.length} high/critical advisory not excepted or expired)\n`);
  process.exit(verdict.ok ? 0 : 1);
}
