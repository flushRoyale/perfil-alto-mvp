// Alerts (§16): catalog, AlertService (dedupe + SIEM + on-call e-mail), the scheduled-rule runner and the drill (G09).
import type { PlatformServices } from '../../contracts/platform.ts';
import type { AlertRuleRunner } from './rules.ts';

export * from './catalog.ts';
export * from './siem.ts';
export * from './service.ts';
export * from './rules.ts';
export * from './drill.ts';

const RUNNERS = new WeakMap<object, AlertRuleRunner>();

/** Binds the rule runner to a PlatformServices object (createPlatform). */
export function bindAlertRuleRunner(platform: object, runner: AlertRuleRunner): void { RUNNERS.set(platform, runner); }

/** The scheduled-rule runner for the console's `console.alert_rules` job: `await alertRuleRunner(ctx.platform).runDue(ctx.now)`. */
export function alertRuleRunner(platform: PlatformServices): AlertRuleRunner {
  const r = RUNNERS.get(platform);
  if (!r) throw new Error('alertRuleRunner: this PlatformServices object was not built by createPlatform');
  return r;
}
