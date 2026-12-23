// DB-backed boot refusals (§3.6 step 7, §15.1 release manifest, AS8): in `pilot` the boot calls gates.evaluate()
// (any blocking gate not approved ⇒ NO-GO table + exit 78) and refuses unapproved legal texts, unapproved or missing
// ceiling parameters, synthetic rows, and a release manifest not built by an active engineer. (Mock providers,
// devtools, the dev signer and LocalKms are refused earlier from the config alone.)
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../../contracts/platform.ts';
import { BootRefusalError } from '../config/load.ts';
import { sha256Hex } from '../crypto/hash.ts';
import { jcs } from '../crypto/jcs.ts';
import { sql } from '../db/sql.ts';
import { formatGatesTable, type PlatformGatesService } from '../gates/service.ts';
import type { PlatformLegalTextService } from '../legal/service.ts';

/** A pilot refusal; `gatesTable` is the NO-GO table printed before the reasons (§3.6 step 7). */
export class PilotRefusalError extends BootRefusalError {
  constructor(reasons: readonly string[], readonly gatesTable: string | null) {
    super(reasons);
    this.name = 'PilotRefusalError';
  }
}

export interface ReleaseManifest {
  version: string; built_by: string; built_at: string; sbom_sha256: string | null; files: Record<string, string>;
  signature: { alg: 'EdDSA'; kid: string; sig: string };
}

/** The shipped files a release manifest covers (repo-relative, sorted): src, db, static, content, tools + root config. */
export function releaseFiles(rootDir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full)) return;
    for (const e of fs.readdirSync(full, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) out.push(r);
    }
  };
  for (const d of ['src', 'db', 'static', 'content', 'tools']) walk(d);
  for (const f of ['package.json', 'package-lock.json', 'tsconfig.json']) if (fs.existsSync(path.join(rootDir, f))) out.push(f);
  return out.sort();
}

/** Signature (control `ledger` key) and file hashes of the release manifest (§19.10); problems, empty when valid. */
export function verifyReleaseManifest(o: { rootDir: string; varDir: string; kms: { verify(keyId: string, data: Uint8Array, sig: Uint8Array): boolean } }): string[] {
  const m = readReleaseManifest(o.varDir);
  if (!m) return ['release manifest missing (run npm run release)'];
  const p: string[] = [];
  const { signature, ...body } = m;
  if (!signature || !o.kms.verify(signature.kid, jcs(body), Buffer.from(signature.sig, 'base64url'))) p.push('release manifest signature is not valid');
  const now = releaseFiles(o.rootDir);
  const changed = now.filter((f) => m.files[f] !== sha256Hex(fs.readFileSync(path.join(o.rootDir, f))));
  const missing = Object.keys(m.files).filter((f) => !now.includes(f));
  if (changed.length) p.push(`${changed.length} files differ from the release manifest (e.g. ${changed.slice(0, 3).join(', ')})`);
  if (missing.length) p.push(`${missing.length} files of the release manifest are missing (e.g. ${missing.slice(0, 3).join(', ')})`);
  return p;
}

export const RELEASE_MANIFEST_FILE = (varDir: string): string => path.join(varDir, 'release', 'manifest.json');

export function readReleaseManifest(varDir: string): ReleaseManifest | null {
  const f = RELEASE_MANIFEST_FILE(varDir);
  if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, 'utf8')) as ReleaseManifest; } catch { return null; }
}

export async function pilotRefusals(o: {
  gates: PlatformGatesService; legal: PlatformLegalTextService; webDb: Db; controlDb: Db; varDir: string; launchMode: string;
  /** Signature + file-hash check of the release manifest (boot passes the control KMS). */
  verifyRelease?: () => string[];
}): Promise<{ reasons: string[]; gatesTable: string | null }> {
  const reasons: string[] = [];
  const report = await o.gates.evaluate();
  const gatesTable = report.go ? null : formatGatesTable(report, { launchMode: o.launchMode });
  if (!report.go) reasons.push(`launch gates: NO-GO (${report.blockingNotApproved} blocking gates not approved)`);
  reasons.push(...o.legal.problemsForPilot());
  const sys = { request_id: 'req_boot_pilot_checks', job: 'boot.pilot_checks' };
  const data = await o.webDb.withRole('app_system', sys, async (tx) => ({
    params: await tx.maybeOne<{ version: string; approved_ref: string | null }>(sql`SELECT version, approved_ref FROM ceiling_param_sets
      WHERE effective_from <= app_now() ORDER BY effective_from DESC, version DESC LIMIT 1`),
    synthetic: await tx.one<{ n: number }>(sql`SELECT count(*)::int AS n FROM borrowers WHERE is_synthetic`),
  }));
  if (!data.params) reasons.push('ceiling parameters: no active ceiling_param_sets row');
  else if (!data.params.approved_ref) reasons.push(`ceiling parameters ${data.params.version} are not approved (approved_ref is null)`);
  if (data.synthetic.n > 0) reasons.push(`${data.synthetic.n} synthetic borrower rows exist (is_synthetic); pilot needs a clean data plane`);
  const rm = readReleaseManifest(o.varDir);
  if (!rm) reasons.push('release manifest missing (run npm run release)');
  else {
    reasons.push(...(o.verifyRelease?.() ?? []).filter((x) => !x.startsWith('release manifest missing')));
    const eng = await o.controlDb.withRole('ctl_system', sys, (tx) => tx.maybeOne<{ ok: boolean }>(sql`SELECT true AS ok FROM org_users
      WHERE email_lower = ${rm.built_by.toLowerCase()} AND status = 'active' AND roles && ARRAY['engineer']::text[]`));
    if (!eng) reasons.push('release manifest built_by is not an active engineer (§15.1)');
  }
  return { reasons, gatesTable };
}
