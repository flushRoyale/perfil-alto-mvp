// AlertService (§16.1, §20.2): raise() stores the alert in control `alerts`; an open alert per (rule_code, dedupe_key)
// is incremented (count, last_seen_at, severity escalates) instead of duplicated. Every raise is appended to the SIEM
// sink; a new (or escalated) high/critical alert queues ALERT_EMAIL to the on-call security officers (and to
// compliance for the codes it watches) and writes `security.alert.raised` to the control audit chain.
// Subjects carry ids and codes only (§20.0). A raise from inside an open control-plane transaction is deferred until
// that transaction ends (PGlite has one connection per plane): `flush()` waits for deferred raises.
import type { SiemSink } from '../../contracts/adapters.ts';
import type { AlertService, Clock, Db, Logger, Tx } from '../../contracts/platform.ts';
import type { PlaneId, Uuid } from '../../contracts/primitives.ts';
import type { AlertCode, AlertSeverity } from '../../contracts/vocab.ts';
import { sql } from '../db/sql.ts';
import { isInTransaction, runDetached } from '../db/txContext.ts';
import { ALERT_CATALOG, catalogEntry, pagesOnCall, SEVERITY_RANK } from './catalog.ts';

export class AlertInputError extends Error {
  constructor(message: string) { super(message); this.name = 'AlertInputError'; }
}

export interface AlertRow {
  id: Uuid; rule_code: AlertCode; severity: AlertSeverity; plane: string | null; dedupe_key: string;
  subject: Record<string, string>; first_seen_at: Date; last_seen_at: Date; count: number; status: 'open' | 'acknowledged' | 'closed';
}

export interface AlertRaiseInput { rule: AlertCode; severity: AlertSeverity; dedupeKey: string; subject: Readonly<Record<string, string>>; plane?: PlaneId }

export interface AlertServiceDeps {
  control: { db: Db };
  clock: Clock;
  ids: { uuid(): Uuid; requestId?(): string };
  siem: SiemSink;
  log?: Logger;
  /** Org e-mail (late-bound: the edge's NotifyService is built after the alert service). */
  orgMail?: () => { enqueueOrgIn(tx: Tx, msg: { templateId: 'ALERT_EMAIL'; toEmail: string; params: Readonly<Record<string, string>> }): Promise<unknown> } | null;
  /** Console origin for the alert link (read at call time). */
  consoleOrigin: () => string;
  /** Control audit (late-bound). */
  audit?: () => { append(tx: Tx, ev: { action: 'security.alert.raised'; outcome: 'success'; actor: { type: 'system' }; details: Record<string, string> }): Promise<unknown> } | null;
}

export interface PlatformAlertService extends AlertService {
  raise(a: AlertRaiseInput): Promise<void>;
  /** Waits for raises that were deferred while a control transaction was open. */
  flush(): Promise<void>;
  /** Alerts as ctl_system sees them (tools, drill, tests). */
  list(o?: { rule?: AlertCode; status?: AlertRow['status'] }): Promise<readonly AlertRow[]>;
}

const CODES = new Set<string>(ALERT_CATALOG.map((a) => a.code));
const SEVERITIES = new Set<string>(Object.keys(SEVERITY_RANK));
const SUBJECT_KEY = /^[a-z][a-z0-9_]{0,40}$/;
/** ids and codes only (same hygiene as audit details and event payloads). */
const SUBJECT_VALUE = /^[A-Za-z0-9][A-Za-z0-9_.:/#-]{0,79}$/;
const DEDUPE = /^[A-Za-z0-9][A-Za-z0-9_.:/#@|=-]{0,199}$/;
/** Codes compliance officers are paged for, besides the security officers (§16.7). */
const COMPLIANCE_CODES = new Set<string>(ALERT_CATALOG.filter((a) => a.surfaces.includes('compliance')).map((a) => a.code));

export function checkAlertInput(a: AlertRaiseInput): void {
  if (!CODES.has(a.rule)) throw new AlertInputError(`unknown alert rule ${String(a.rule)}`);
  if (!SEVERITIES.has(a.severity)) throw new AlertInputError(`bad severity ${String(a.severity)}`);
  if (!DEDUPE.test(a.dedupeKey) || /\d{7,}/.test(a.dedupeKey.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ''))) {
    throw new AlertInputError(`${a.rule}: dedupeKey must be an id/code string`);
  }
  const entries = Object.entries(a.subject);
  if (entries.length > 12) throw new AlertInputError(`${a.rule}: subject has too many keys`);
  for (const [k, v] of entries) {
    if (!SUBJECT_KEY.test(k)) throw new AlertInputError(`${a.rule}: bad subject key ${k}`);
    if (typeof v !== 'string' || !SUBJECT_VALUE.test(v) || /\d{7,}/.test(v.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ''))) {
      throw new AlertInputError(`${a.rule}: subject.${k} is not an id or code`);
    }
  }
}

export function createAlertService(d: AlertServiceDeps): PlatformAlertService {
  const pending = new Set<Promise<void>>();
  const claims = (): { request_id: string; job: string } => ({ request_id: d.ids.requestId?.() ?? `req_alert_${d.ids.uuid()}`, job: 'alerts.raise' });

  async function doRaise(a: AlertRaiseInput): Promise<void> {
    const now = d.clock.now();
    const id = d.ids.uuid();
    const res = await d.control.db.withRole('ctl_system', claims(), async (tx) => {
      const row = await tx.one<{ id: Uuid; count: number; severity: AlertSeverity; inserted: boolean; prev_rank: number | null }>(sql`
        WITH prev AS (SELECT array_position(ARRAY['info','low','medium','high','critical'], severity) AS r
                      FROM alerts WHERE rule_code = ${a.rule} AND dedupe_key = ${a.dedupeKey} AND status <> 'closed')
        INSERT INTO alerts AS t (id, rule_code, severity, plane, dedupe_key, subject, first_seen_at, last_seen_at, count, status)
        VALUES (${id}, ${a.rule}, ${a.severity}, ${a.plane ?? null}, ${a.dedupeKey}, ${{ ...a.subject }}::jsonb, ${now}, ${now}, 1, 'open')
        ON CONFLICT (rule_code, dedupe_key) WHERE status <> 'closed' DO UPDATE SET
          count = t.count + 1, last_seen_at = EXCLUDED.last_seen_at,
          severity = CASE WHEN array_position(ARRAY['info','low','medium','high','critical'], EXCLUDED.severity)
                             > array_position(ARRAY['info','low','medium','high','critical'], t.severity) THEN EXCLUDED.severity ELSE t.severity END
        RETURNING t.id, t.count, t.severity, (t.xmax = 0) AS inserted, (SELECT r FROM prev) AS prev_rank`);
      const escalated = !row.inserted && row.prev_rank !== null && SEVERITY_RANK[row.severity] + 1 > row.prev_rank;
      if ((row.inserted || escalated) && pagesOnCall(row.severity)) {
        const mail = d.orgMail?.();
        if (mail) {
          const recipients = await tx.query<{ email: string }>(sql`SELECT u.email FROM org_users u JOIN orgs o ON o.id = u.org_id
            WHERE o.kind = 'platform' AND u.status = 'active'
              AND (u.roles && ARRAY['security_officer']::text[] OR (${COMPLIANCE_CODES.has(a.rule)} AND u.roles && ARRAY['compliance_officer']::text[]))
            ORDER BY u.email`);
          const link = `${d.consoleOrigin()}/c/seguridad/alertas/${row.id}`;
          for (const r of recipients) await mail.enqueueOrgIn(tx, { templateId: 'ALERT_EMAIL', toEmail: r.email, params: { code: a.rule, severity: row.severity, link } });
        }
      }
      if (row.inserted) {
        await d.audit?.()?.append(tx, { action: 'security.alert.raised', outcome: 'success', actor: { type: 'system' },
          details: { rule_code: a.rule, severity: row.severity, alert_id: row.id } });
      }
      return row;
    });
    await d.siem.write({ at: now.toISOString(), plane: a.plane ?? 'control', kind: 'alert', code: a.rule, severity: res.severity, subject: { ...a.subject, alert_id: res.id } })
      .catch((e: unknown) => d.log?.error('alerts.siem_failed', { rule: a.rule }, e));
    d.log?.warn('alerts.raised', { rule: a.rule, severity: res.severity, count: res.count });
  }

  return {
    async raise(a) {
      checkAlertInput(a);
      catalogEntry(a.rule);
      if (isInTransaction('control')) {
        const p: Promise<void> = runDetached(() => doRaise(a)).catch((e: unknown) => d.log?.error('alerts.raise_failed', { rule: a.rule }, e))
          .finally(() => { pending.delete(p); });
        pending.add(p);
        return;
      }
      await doRaise(a);
    },
    async flush() {
      while (pending.size) await Promise.all([...pending]);
    },
    async list(o = {}) {
      return d.control.db.withRole('ctl_system', { request_id: `req_alert_list_${d.ids.uuid()}`, job: 'alerts.list' }, (tx) => tx.query<AlertRow>(sql`
        SELECT id, rule_code, severity, plane, dedupe_key, subject, first_seen_at, last_seen_at, count, status FROM alerts
        WHERE (${o.rule ?? null}::text IS NULL OR rule_code = ${o.rule ?? null}) AND (${o.status ?? null}::text IS NULL OR status = ${o.status ?? null})
        ORDER BY first_seen_at, id`));
    },
  };
}
