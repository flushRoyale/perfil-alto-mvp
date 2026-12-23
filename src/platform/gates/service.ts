// GatesService (§21.5, §15.11, §20.2): the launch-gate report. evaluate() runs every gate's auto-check (control
// 0009 names) plus the modules' gateChecks, stores the result (last_auto_result) and answers GO only when every
// blocking gate is approved AND its checks pass. addEvidence() scans uploads for personal data (refused), seals them
// under the control system DEK into the WORM `evidence` bucket and records launch_gate_evidence. approve() is the
// second person: the security owner (technical), a compliance officer (organizational) or either (hybrid), with a
// fresh assertion, never someone who added that gate's evidence, and only while its auto-check passes.
//
// Auto-checks (pass conditions):
//   findings_open_critical_high  no critical/high finding that is open, or fixed without a passed retest (G02, NN11)
//   incident_drill_closed        a closed drill incident (is_drill) with a timeline (incident_events) in the last 183 days (G06, NN12)
//   restore_test_recent          a passed G07 restore test (test_run evidence, note NULL) in the last 35 days
//   mfa_coverage                 0 active org users without a live passkey (view mfa_coverage) (G08)
//   alerts_drill_recent          a passed G09 drill (test_run evidence, note NULL) in the last 90 days and no open critical alert
//   nonneg_test_evidence         the gate's latest test_run evidence (npm run test:nonneg -- --record) passed, ≤ 90 days old (NN01-NN12)
import { AppError } from '../../contracts/errors.ts';
import type { OrgUserCtx } from '../../contracts/http.ts';
import type { GateCheck, GateCheckResult } from '../../contracts/module.ts';
import type { AuditEventInput, ControlPlaneHandle, GateStatusRow, GatesService, Logger, PlatformServices, Tx } from '../../contracts/platform.ts';
import type { Uuid } from '../../contracts/primitives.ts';
import type { GateId, ModuleKey } from '../../contracts/vocab.ts';
import type { PlatformClock } from '../clock/index.ts';
import type { PlatformFieldCrypto } from '../crypto/field.ts';
import { b64url, sha256, sha256Hex } from '../crypto/hash.ts';
import { sql } from '../db/sql.ts';
import { formatDateTimeEs } from '../i18n/es.ts';
import { scanForPersonalData } from './piiScan.ts';

export const FRESH_ASSERTION_MS = 300_000;
const DAY = 86_400_000;

export type AutoCheckName = 'findings_open_critical_high' | 'incident_drill_closed' | 'restore_test_recent' | 'mfa_coverage' | 'alerts_drill_recent' | 'nonneg_test_evidence';

interface GateRow {
  id: GateId; title_es: string; title_en: string; kind: 'organizational' | 'technical' | 'hybrid'; blocking: boolean;
  status: GateStatusRow['status']; auto_check: AutoCheckName | null; evidence_count: number;
}

export interface GatesDeps {
  control: ControlPlaneHandle;
  clock: PlatformClock;
  ids: { uuid(): Uuid };
  crypto: PlatformFieldCrypto;
  audit: () => { append(tx: Tx, ev: AuditEventInput): Promise<unknown> };
  /** The modules' gate checks (manifests). */
  gateChecks?: () => readonly { owner: ModuleKey; check: GateCheck }[];
  /** platform + services for module gate checks (late-bound). */
  context?: () => { platform: PlatformServices; services: never };
  log?: Logger;
}

export interface GatesReport { go: boolean; rows: readonly (GateStatusRow & { titleEn: string })[]; blockingNotApproved: number; at: Date }

export interface PlatformGatesService extends GatesService {
  evaluate(): Promise<GatesReport>;
  /** One auto-check by name (tests, console). */
  autoCheck(name: AutoCheckName, gateId: GateId): Promise<GateCheckResult>;
}

export class EvidenceRejectedError extends AppError {
  constructor(readonly reason: string) { super('validation.failed', 400, 'err.validation.failed', { reason }); this.name = 'EvidenceRejectedError'; }
}

const sys = (job: string) => ({ request_id: `req_gates_${job}`, job: `gates.${job}` });
const EXT: Readonly<Record<string, string>> = { document: 'bin', report: 'json', test_run: 'json', signed_letter: 'pdf', screenshot: 'png', link: 'txt' };

function contentTypeOf(bytes: Uint8Array): { type: string; ext: string } {
  const head = Buffer.from(bytes.subarray(0, 8));
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return { type: 'application/pdf', ext: 'pdf' };
  if (head[0] === 0x89 && head.subarray(1, 4).toString('latin1') === 'PNG') return { type: 'image/png', ext: 'png' };
  if (head[0] === 0xff && head[1] === 0xd8) return { type: 'image/jpeg', ext: 'jpg' };
  const t = Buffer.from(bytes).toString('utf8');
  if (/^\s*[{[]/.test(t)) return { type: 'application/json', ext: 'json' };
  return { type: 'text/plain; charset=utf-8', ext: 'txt' };
}

export function createGatesService(d: GatesDeps): PlatformGatesService {
  async function autoCheck(name: AutoCheckName, gateId: GateId, tx?: Tx): Promise<GateCheckResult> {
    const run = async (t: Tx): Promise<GateCheckResult> => {
      const now = d.clock.now();
      switch (name) {
        case 'findings_open_critical_high': {
          const r = await t.one<{ n: number }>(sql`SELECT count(*)::int AS n FROM security_findings WHERE severity IN ('critical', 'high')
            AND (status = 'open' OR (status = 'fixed' AND retest_passed_at IS NULL))`);
          return { pass: r.n === 0, summary: { open_critical_high: r.n } };
        }
        case 'incident_drill_closed': {
          const r = await t.one<{ n: number }>(sql`SELECT count(*)::int AS n FROM incidents i WHERE i.is_drill AND i.status = 'closed'
            AND i.closed_at >= ${new Date(now.getTime() - 183 * DAY)} AND EXISTS (SELECT 1 FROM incident_events e WHERE e.incident_id = i.id)`);
          return { pass: r.n > 0, summary: { closed_drills: r.n } };
        }
        case 'restore_test_recent':
        case 'alerts_drill_recent':
        case 'nonneg_test_evidence': {
          const days = name === 'restore_test_recent' ? 35 : 90;
          const latest = await t.maybeOne<{ added_at: Date; note: string | null; sha: Buffer | null }>(sql`SELECT added_at, note, sha256 AS sha FROM launch_gate_evidence
            WHERE gate_id = ${gateId} AND kind = 'test_run' ORDER BY added_at DESC, id DESC LIMIT 1`);
          const recent = latest !== null && latest.added_at.getTime() >= now.getTime() - days * DAY;
          const passed = recent && latest?.note === null;
          const summary: Record<string, string | number | boolean> = { evidence: latest ? (latest.sha ? latest.sha.toString('hex').slice(0, 8) : 'sí') : 'ninguna', recent, passed };
          if (name === 'alerts_drill_recent') {
            const c = await t.one<{ n: number }>(sql`SELECT count(*)::int AS n FROM alerts WHERE severity = 'critical' AND status <> 'closed'`);
            summary.open_critical_alerts = c.n;
            return { pass: passed && c.n === 0, summary };
          }
          return { pass: passed, summary };
        }
        case 'mfa_coverage': {
          const r = await t.one<{ active: number; without: number }>(sql`SELECT coalesce(sum(active_users), 0)::int AS active,
            coalesce(sum(active_without_credential), 0)::int AS without FROM mfa_coverage`);
          return { pass: r.without === 0, summary: { active_users: r.active, without_passkey: r.without } };
        }
        default:
          return { pass: false, summary: { unknown_check: String(name) } };
      }
    };
    return tx ? run(tx) : d.control.db.withRole('ctl_system', sys('auto_check'), run);
  }

  async function evaluate(): Promise<GatesReport> {
    const now = d.clock.now();
    const gates = await d.control.db.withRole('ctl_system', sys('evaluate'), (tx) => tx.query<GateRow>(sql`
      SELECT g.id, g.title_es, g.title_en, g.kind, g.blocking, g.status, g.auto_check,
        (SELECT count(*)::int FROM launch_gate_evidence e WHERE e.gate_id = g.id) AS evidence_count
      FROM launch_gates g ORDER BY (g.id LIKE 'NN%'), g.id`));
    const moduleChecks = d.gateChecks?.() ?? [];
    const rows: (GateStatusRow & { titleEn: string })[] = [];
    for (const g of gates) {
      const results: GateCheckResult[] = [];
      if (g.auto_check) results.push(await autoCheck(g.auto_check, g.id));
      for (const m of moduleChecks.filter((x) => x.check.gateId === g.id)) {
        try {
          const ctx = d.context?.();
          if (!ctx) throw new Error('no platform context');
          results.push(await m.check.run({ platform: ctx.platform, services: ctx.services, now }));
        } catch (e) {
          d.log?.error('gates.module_check_failed', { gate: g.id, owner: m.owner }, e);
          results.push({ pass: false, summary: { [`${m.owner}_check`]: 'error' } });
        }
      }
      const auto: GateCheckResult | null = results.length
        ? { pass: results.every((r) => r.pass), summary: Object.assign({}, ...results.map((r) => r.summary)) as Record<string, string | number | boolean> }
        : null;
      rows.push({ id: g.id, titleEs: g.title_es, titleEn: g.title_en, kind: g.kind, blocking: g.blocking, status: g.status, autoCheck: auto, evidenceCount: g.evidence_count });
    }
    await d.control.db.withRole('ctl_system', sys('evaluate'), async (tx) => {
      for (const r of rows) {
        if (!r.autoCheck) continue;
        await tx.execute(sql`UPDATE launch_gates SET last_auto_result = ${{ pass: r.autoCheck.pass, ...r.autoCheck.summary }}::jsonb, last_auto_at = ${now}
          WHERE id = ${r.id}`);
      }
    });
    const blockingNotApproved = rows.filter((r) => r.blocking && (r.status !== 'approved' || (r.autoCheck !== null && !r.autoCheck.pass))).length;
    return { go: blockingNotApproved === 0, rows, blockingNotApproved, at: now };
  }

  const service: PlatformGatesService = {
    evaluate,
    autoCheck: (name, gateId) => autoCheck(name, gateId),

    async addEvidence(by, gateId, e) {
      if (!by.can('gates.evidence.add')) throw new AppError('permission.denied', 403, 'err.permission.denied');
      const title = e.title.trim();
      if (title.length < 3 || title.length > 200) throw new AppError('validation.failed', 400, 'err.validation.failed');
      if (e.kind === 'link') {
        if (!e.link || !/^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9._~%/?=&#-]*)?$/.test(e.link) || e.link.length > 500) throw new EvidenceRejectedError('link');
      } else if (!e.bytes || e.bytes.length === 0 || e.bytes.length > 10 * 1024 * 1024) {
        throw new EvidenceRejectedError('size');
      }
      const note = e.note?.trim() || null;
      const scan = scanForPersonalData([title, note ?? '', e.link ?? ''].join('\n'), e.bytes);
      if (scan) throw new EvidenceRejectedError(scan);
      const id = d.ids.uuid();
      const bytes = e.bytes ?? Buffer.from(e.link ?? '', 'utf8');
      const ct = e.kind === 'link' ? { type: 'text/plain; charset=utf-8', ext: 'txt' } : contentTypeOf(bytes);
      const objectKey = `${gateId}/${id}-${sha256Hex(bytes).slice(0, 12)}.${ct.ext ?? EXT[e.kind] ?? 'bin'}`;
      const sealed = await d.control.db.withRole('ctl_system', sys('evidence'), async (tx) => {
        const g = await tx.maybeOne(sql`SELECT 1 AS x FROM launch_gates WHERE id = ${gateId}`);
        if (!g) throw new AppError('not_found', 404, 'err.not_found');
        return d.crypto.sealObject(tx, { bucket: 'evidence', key: objectKey, owner: { system: 'archive' }, plaintext: bytes });
      });
      await d.control.objects.put('evidence', objectKey, sealed.ciphertext, { sha256Hex: sealed.sha256Hex, contentType: ct.type, dekWrapped: b64url.encode(sealed.dekWrapped) });
      await d.control.db.withRole('ctl_system', sys('evidence'), async (tx) => {
        await tx.execute(sql`INSERT INTO launch_gate_evidence (id, gate_id, kind, title, object_key, sha256, added_by, added_at, note)
          VALUES (${id}, ${gateId}, ${e.kind}, ${title}, ${objectKey}, ${sha256(bytes)}, ${by.orgUserId}, ${d.clock.now()}, ${note})`);
        await tx.execute(sql`UPDATE launch_gates SET status = 'evidence_submitted', updated_at = ${d.clock.now()} WHERE id = ${gateId} AND status IN ('open', 'in_progress')`);
        await d.audit().append(tx, { action: 'gate.evidence.added', outcome: 'success', actor: { type: 'staff', id: by.orgUserId, orgId: by.orgId },
          resource: { type: 'launch_gate_evidence', id }, details: { gate_id: gateId, kind: e.kind } });
      });
      return id;
    },

    async approve(by, gateId) {
      if (!by.can('gates.approve')) throw new AppError('permission.denied', 403, 'err.permission.denied');
      if (d.clock.now().getTime() - by.freshAssertionAt.getTime() > FRESH_ASSERTION_MS) {
        throw new AppError('auth.fresh_assertion_required', 401, 'err.auth.fresh_assertion_required');
      }
      await d.control.db.withRole('ctl_system', sys('approve'), async (tx) => {
        const g = await tx.maybeOne<GateRow>(sql`SELECT id, title_es, title_en, kind, blocking, status, auto_check, 0 AS evidence_count FROM launch_gates
          WHERE id = ${gateId} FOR UPDATE`);
        if (!g) throw new AppError('not_found', 404, 'err.not_found');
        if (g.status === 'approved') return;
        const isSo = by.roles.includes('security_officer') && by.securityOwner;
        const isCo = by.roles.includes('compliance_officer');
        const allowed = g.kind === 'technical' ? isSo : g.kind === 'organizational' ? isCo : isSo || isCo;
        if (!allowed) throw new AppError('permission.denied', 403, 'err.permission.denied');
        const ev = await tx.query<{ added_by: string | null }>(sql`SELECT added_by FROM launch_gate_evidence WHERE gate_id = ${gateId}`);
        if (ev.length === 0) throw new AppError('conflict', 409, 'err.conflict', { reason: 'no_evidence' });
        if (ev.some((x) => x.added_by === by.orgUserId)) throw new AppError('permission.denied', 403, 'err.permission.denied');
        if (g.auto_check) {
          const r = await autoCheck(g.auto_check, gateId, tx);
          if (!r.pass) throw new AppError('conflict', 409, 'err.conflict', { reason: 'auto_check_failing' });
        }
        await tx.execute(sql`UPDATE launch_gates SET status = 'approved', approved_by = ${by.orgUserId}, approved_at = ${d.clock.now()}, updated_at = ${d.clock.now()}
          WHERE id = ${gateId}`);
        await d.audit().append(tx, { action: 'gate.approved', outcome: 'success', actor: { type: 'staff', id: by.orgUserId, orgId: by.orgId },
          resource: { type: 'launch_gate', id: gateId }, details: { gate_id: gateId } });
      });
    },
  };
  return service;
}

const pad = (s: string, n: number): string => (s.length >= n ? `${s.slice(0, n - 1)}…` : s.padEnd(n));

function autoText(r: GateStatusRow): string {
  if (!r.autoCheck) return '—';
  const s = r.autoCheck.summary;
  const main = 'open_critical_high' in s ? `${String(s.open_critical_high)} open crit/high`
    : 'without_passkey' in s ? `${String(s.without_passkey)} without passkey`
      : 'closed_drills' in s ? `${String(s.closed_drills)} closed drills`
        : 'evidence' in s ? `evidence ${String(s.evidence)}` : Object.entries(s).map(([k, v]) => `${k}=${String(v)}`).join(' ');
  return `${main} ${r.autoCheck.pass ? '✓' : '✗'}`;
}

/** The text table of `npm run gates` and of the pilot boot refusal (§21.5). */
export function formatGatesTable(r: GatesReport, o: { launchMode: string }): string {
  const lines = [`PERFIL ALTO · LAUNCH GATES · ${formatDateTimeEs(r.at)} (LAUNCH_MODE=${o.launchMode})`,
    `${pad('ID', 6)}${pad('Gate', 45)}${pad('Kind', 15)}${pad('Block', 7)}${pad('Status', 20)}${pad('Auto-check', 30)}Evidence`];
  for (const g of r.rows) {
    lines.push(`${pad(g.id, 6)}${pad(g.titleEn, 45)}${pad(g.kind, 15)}${pad(g.blocking ? 'yes' : 'no', 7)}${pad(g.status, 20)}${pad(autoText(g), 30)}${g.evidenceCount}`);
  }
  lines.push(r.go ? 'RESULT: GO' : `RESULT: NO-GO (${r.blockingNotApproved} blocking gates not approved)`);
  return lines.join('\n');
}
