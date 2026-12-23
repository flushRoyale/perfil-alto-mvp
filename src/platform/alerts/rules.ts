// Scheduled alert rules (§16.1): the modules' AlertRule declarations, run by the console's `console.alert_rules` job
// (every minute) through this runner. Each rule runs on every enabled data plane when its `every` period is due; its
// cursor (e.g. the last audit seq it looked at) and last run time live in control `alert_rule_state.cursor` as
// { "<plane>": { "cursor": …, "last_run_at": "…" } }. Thresholds are the rule's defaults overridden by the runtime
// settings `alert.<code>.<name>` (changed only through a two-person `alert.threshold` request). Hits are raised through
// the AlertService (dedupe by dedupe_key).
import type { AlertHit, AlertRule, AlertRuleContext } from '../../contracts/module.ts';
import type { ControlPlaneHandle, Logger, PlaneHandle, PlatformServices } from '../../contracts/platform.ts';
import type { AlertCode, ModuleKey } from '../../contracts/vocab.ts';
import { parseDuration } from '../clock/index.ts';
import { sql } from '../db/sql.ts';
import type { PlatformAlertService } from './service.ts';

export interface RegisteredRule { owner: ModuleKey | 'foundation'; rule: AlertRule }

export interface AlertRuleRunnerDeps {
  rules: () => readonly RegisteredRule[];
  planes: () => readonly PlaneHandle[];
  control: ControlPlaneHandle;
  alerts: PlatformAlertService;
  /** Runtime settings lookup (SettingsService.get). */
  setting: (key: string) => unknown;
  platform: () => PlatformServices;
  log?: Logger;
}

export interface RuleRunReport { rule: AlertCode; plane: string; hits: number; skipped?: boolean; error?: string }

/** Problems of a set of rule declarations (boot validation). */
export function alertRuleProblems(rules: readonly RegisteredRule[]): string[] {
  const p: string[] = [];
  const seen = new Map<string, string>();
  for (const { owner, rule } of rules) {
    const prev = seen.get(rule.code);
    if (prev) p.push(`alert rule ${rule.code} declared by ${prev} and ${owner}`);
    seen.set(rule.code, owner);
    if (!['1m', '5m', '1h', '1d'].includes(rule.every)) p.push(`alert rule ${rule.code}: bad every ${String(rule.every)}`);
    for (const [k, v] of Object.entries(rule.thresholds)) {
      if (!/^[a-z][a-z0-9_]{0,40}$/.test(k) || typeof v !== 'number' || !Number.isFinite(v)) p.push(`alert rule ${rule.code}: bad threshold ${k}`);
    }
  }
  return p;
}

/** Effective thresholds: defaults overridden by runtime settings alert.<code>.<name>. */
export function effectiveThresholds(rule: AlertRule, setting: (key: string) => unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(rule.thresholds)) {
    const o = setting(`alert.${rule.code}.${k}`);
    out[k] = typeof o === 'number' && Number.isFinite(o) ? o : v;
  }
  return out;
}

type StateRow = Record<string, { cursor?: unknown; last_run_at?: string }>;

export function createAlertRuleRunner(d: AlertRuleRunnerDeps) {
  const ctlClaims = { request_id: 'req_alert_rules', job: 'console.alert_rules' };

  async function loadState(code: string): Promise<StateRow> {
    const r = await d.control.db.withRole('ctl_system', ctlClaims, (tx) => tx.maybeOne<{ cursor: StateRow | null }>(
      sql`SELECT cursor FROM alert_rule_state WHERE rule_code = ${code}`));
    return r?.cursor ?? {};
  }

  async function saveState(code: string, state: StateRow, now: Date): Promise<void> {
    await d.control.db.withRole('ctl_system', ctlClaims, (tx) => tx.execute(sql`
      INSERT INTO alert_rule_state (rule_code, cursor, updated_at) VALUES (${code}, ${state}::jsonb, ${now})
      ON CONFLICT (rule_code) DO UPDATE SET cursor = EXCLUDED.cursor, updated_at = EXCLUDED.updated_at`));
  }

  /** One pass: every due rule on every data plane. `force` ignores `every` (drill, tests). */
  async function runDue(now: Date, o: { force?: boolean; only?: readonly AlertCode[] } = {}): Promise<RuleRunReport[]> {
    const reports: RuleRunReport[] = [];
    for (const { rule } of d.rules()) {
      if (o.only && !o.only.includes(rule.code)) continue;
      const state = await loadState(rule.code);
      let changed = false;
      for (const plane of d.planes()) {
        const st = state[plane.id] ?? {};
        const last = st.last_run_at ? Date.parse(st.last_run_at) : null;
        if (!o.force && last !== null && now.getTime() - last < parseDuration(rule.every)) {
          reports.push({ rule: rule.code, plane: plane.id, hits: 0, skipped: true });
          continue;
        }
        let cursor: unknown = st.cursor ?? null;
        const ctx: AlertRuleContext = {
          now, thresholds: effectiveThresholds(rule, d.setting), plane, control: d.control,
          cursor, setCursor: (c) => { cursor = c; }, platform: d.platform(),
        };
        try {
          const hits: readonly AlertHit[] = await rule.evaluate(ctx);
          for (const h of hits) {
            await d.alerts.raise({ rule: rule.code, severity: h.severity ?? rule.defaultSeverity, dedupeKey: h.dedupeKey, subject: h.subject, plane: plane.id });
          }
          state[plane.id] = { cursor, last_run_at: now.toISOString() };
          changed = true;
          reports.push({ rule: rule.code, plane: plane.id, hits: hits.length });
        } catch (e) {
          d.log?.error('alerts.rule_failed', { rule: rule.code, plane: plane.id }, e);
          reports.push({ rule: rule.code, plane: plane.id, hits: 0, error: e instanceof Error ? e.name : 'error' });
        }
      }
      if (changed) await saveState(rule.code, state, now);
    }
    return reports;
  }

  return { runDue };
}

export type AlertRuleRunner = ReturnType<typeof createAlertRuleRunner>;
