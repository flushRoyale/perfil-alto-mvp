// Alerts drill (§16.1, gate G09): replays a synthetic trigger for every alert code against an ISOLATED control
// database (never the live one) and checks that each alert appears with the catalog severity and reaches its
// surfaces: stored once and deduped on a repeat, written to the SIEM sink, e-mailed to the on-call security officers
// when high/critical, visible on the lender portal banner (RLS of control `alerts` as a lender_admin) only for the
// banner codes. Then every registered scheduled rule is evaluated once on the isolated data plane (it must run without
// errors on empty data and raise nothing). The report is the G09 evidence (`npm run alerts:drill`).
import type { ObjectStore } from '../../contracts/adapters.ts';
import type { ControlPlaneHandle, Db, FieldCrypto, PlaneHandle, PlatformServices, Tx } from '../../contracts/platform.ts';
import type { Uuid } from '../../contracts/primitives.ts';
import type { AlertCode, AlertSeverity } from '../../contracts/vocab.ts';
import type { PlatformClock } from '../clock/index.ts';
import { b64url, sha256, sha256Hex } from '../crypto/hash.ts';
import { jcs } from '../crypto/jcs.ts';
import { sql } from '../db/sql.ts';
import { ALERT_CATALOG, PORTAL_BANNER_CODES, pagesOnCall } from './catalog.ts';
import { createAlertRuleRunner, type RegisteredRule } from './rules.ts';
import { createAlertService } from './service.ts';
import { MemorySiemSink } from './siem.ts';

export interface DrillCodeResult {
  code: AlertCode; severity: AlertSeverity; stored: boolean; deduped: boolean; siem: boolean;
  emailed: boolean | null; banner: boolean | null; ok: boolean;
}
export interface DrillRuleResult { code: AlertCode; owner: string; planes: number; errors: number; hits: number; ok: boolean }
export interface DrillReport { kind: 'alerts_drill'; at: string; ok: boolean; codes: DrillCodeResult[]; rules: DrillRuleResult[] }

export interface DrillDeps {
  /** An isolated, migrated control plane (in-memory database). */
  control: ControlPlaneHandle;
  clock: PlatformClock;
  ids: { uuid(): Uuid };
  /** Scheduled rules of the manifests, evaluated on `planes` (isolated data planes). */
  rules?: readonly RegisteredRule[];
  planes?: readonly PlaneHandle[];
  platform?: () => PlatformServices;
}

const DRILL_ORG = { platform: '0192e000-0000-7000-8000-00000000d001', lender: '0192e001-0000-7000-8000-00000000d001' } as const;
const DRILL_USERS = { so: '0192e0f1-0000-7000-8000-00000000d001', co: '0192e0f1-0000-7000-8000-00000000d002', la: '0192e0f1-0000-7000-8000-00000000d003' } as const;

async function seedDrillOrgs(db: Db, now: Date): Promise<void> {
  await db.withRole('ctl_system', { request_id: 'req_alerts_drill', job: 'alerts.drill' }, async (tx: Tx) => {
    await tx.execute(sql`INSERT INTO orgs (id, kind, code, display_name, created_at, updated_at) VALUES
      (${DRILL_ORG.platform}, 'platform', 'DRILL-PLATFORM', 'Simulacro', ${now}, ${now}),
      (${DRILL_ORG.lender}, 'lender', 'DRILL-LENDER', 'Entidad de simulacro', ${now}, ${now}) ON CONFLICT (id) DO NOTHING`);
    await tx.execute(sql`INSERT INTO org_users (id, org_id, email, email_lower, full_name, roles, status, mfa_enrolled_at, created_at) VALUES
      (${DRILL_USERS.so}, ${DRILL_ORG.platform}, 'so@drill.example', 'so@drill.example', 'Oficial de simulacro', ARRAY['security_officer'], 'active', ${now}, ${now}),
      (${DRILL_USERS.co}, ${DRILL_ORG.platform}, 'co@drill.example', 'co@drill.example', 'Cumplimiento de simulacro', ARRAY['compliance_officer'], 'active', ${now}, ${now}),
      (${DRILL_USERS.la}, ${DRILL_ORG.lender}, 'la@drill.example', 'la@drill.example', 'Admin de simulacro', ARRAY['lender_admin'], 'active', ${now}, ${now})
      ON CONFLICT (id) DO NOTHING`);
  });
}

export async function runAlertsDrill(d: DrillDeps): Promise<DrillReport> {
  const now = d.clock.now();
  await seedDrillOrgs(d.control.db, now);
  const siem = new MemorySiemSink();
  const mails: { code: string; severity: string; to: string }[] = [];
  const alerts = createAlertService({
    control: d.control, clock: d.clock, ids: d.ids, siem, consoleOrigin: () => 'https://localhost:3200',
    orgMail: () => ({
      async enqueueOrgIn(_tx, msg) { mails.push({ code: msg.params.code ?? '', severity: msg.params.severity ?? '', to: msg.toEmail }); return null; },
    }),
  });

  const codes: DrillCodeResult[] = [];
  for (const entry of ALERT_CATALOG) {
    const dedupeKey = `drill:${entry.code}`;
    const subject = { drill: 'true', lender_id: DRILL_ORG.lender };
    const before = siem.records.length;
    const mailsBefore = mails.length;
    await alerts.raise({ rule: entry.code, severity: entry.severity, dedupeKey, subject });
    await alerts.raise({ rule: entry.code, severity: entry.severity, dedupeKey, subject });
    const rows = (await alerts.list({ rule: entry.code })).filter((r) => r.dedupe_key === dedupeKey);
    const stored = rows.length === 1 && rows[0]?.severity === entry.severity;
    const deduped = rows.length === 1 && rows[0]?.count === 2;
    const siemOk = siem.records.slice(before).filter((r) => r.code === entry.code && r.severity === entry.severity).length === 2;
    const sent = mails.slice(mailsBefore).filter((m) => m.code === entry.code);
    const emailed = pagesOnCall(entry.severity) ? sent.some((m) => m.to === 'so@drill.example') && sent.length >= 1 : sent.length === 0 ? null : false;
    const visible = await d.control.db.withRole('ctl_org', {
      request_id: 'req_alerts_drill', org_user_id: DRILL_USERS.la, org_id: DRILL_ORG.lender, org_kind: 'lender', roles: 'lender_admin',
    }, (tx) => tx.query<{ id: string }>(sql`SELECT id FROM alerts WHERE rule_code = ${entry.code} AND dedupe_key = ${dedupeKey}`));
    const bannerWanted = PORTAL_BANNER_CODES.includes(entry.code);
    const banner = bannerWanted ? visible.length === 1 : visible.length === 0 ? null : false;
    const ok = stored && deduped && siemOk && emailed !== false && banner !== false;
    codes.push({ code: entry.code, severity: entry.severity, stored, deduped, siem: siemOk, emailed, banner, ok });
  }

  const rules: DrillRuleResult[] = [];
  const registered = d.rules ?? [];
  if (registered.length && d.planes?.length && d.platform) {
    const runner = createAlertRuleRunner({
      rules: () => registered, planes: () => d.planes ?? [], control: d.control, alerts, setting: () => undefined, platform: d.platform,
    });
    const reports = await runner.runDue(now, { force: true });
    for (const r of registered) {
      const mine = reports.filter((x) => x.rule === r.rule.code);
      const errors = mine.filter((x) => x.error).length;
      const hits = mine.reduce((n, x) => n + x.hits, 0);
      rules.push({ code: r.rule.code, owner: r.owner, planes: mine.length, errors, hits, ok: errors === 0 && hits === 0 });
    }
  }
  return { kind: 'alerts_drill', at: now.toISOString(), ok: codes.every((c) => c.ok) && rules.every((r) => r.ok), codes, rules };
}

/** Gate G09 evidence (§21.5): the drill report in the WORM `evidence` bucket + a launch_gate_evidence row (note NULL = passed). */
export async function recordDrillEvidence(o: { controlDb: Db; controlObjects: ObjectStore; crypto: Pick<FieldCrypto, 'sealObject'>; report: DrillReport;
  ids: { uuid(): string }; now: Date }): Promise<{ evidenceId: string; objectKey: string }> {
  const body = jcs({ ...o.report, codes: o.report.codes.map((c) => ({ ...c })), rules: o.report.rules.map((r) => ({ ...r })) });
  const objectKey = `G09/alerts-drill-${o.report.at.slice(0, 10)}-${sha256Hex(body).slice(0, 12)}.json`;
  const claims = { request_id: 'req_alerts_drill', job: 'alerts.drill' };
  const sealed = await o.controlDb.withRole('ctl_system', claims, (tx) =>
    o.crypto.sealObject(tx, { bucket: 'evidence', key: objectKey, owner: { system: 'archive' }, plaintext: body }));
  if (!(await o.controlObjects.exists('evidence', objectKey))) {
    await o.controlObjects.put('evidence', objectKey, sealed.ciphertext, { sha256Hex: sealed.sha256Hex, contentType: 'application/json', dekWrapped: b64url.encode(sealed.dekWrapped) });
  }
  const evidenceId = o.ids.uuid();
  await o.controlDb.withRole('ctl_system', claims, (tx) => tx.execute(sql`
    INSERT INTO launch_gate_evidence (id, gate_id, kind, title, object_key, sha256, added_by, added_at, note)
    VALUES (${evidenceId}, 'G09', 'test_run', ${`Simulacro de alertas ${o.report.at.slice(0, 10)}: ${o.report.ok ? 'correcto' : 'con fallas'}`}, ${objectKey},
      ${sha256(body)}, NULL, ${o.now}, ${o.report.ok ? null : 'Ver el informe: alguna alerta no llegó a su destino'})`));
  return { evidenceId, objectKey };
}
