// Alerts (§16.1, §16.8): dedupe per (rule, dedupe_key), the SIEM line, on-call e-mail for high/critical, deferred
// raises inside control transactions, subject hygiene, the scheduled-rule runner (cursor, period, thresholds) and the
// two-person threshold change; the drill (G09) passes on an isolated plane.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AlertRule } from '../../src/contracts/module.ts';
import type { ControlPlaneHandle, PlaneHandle, PlatformServices } from '../../src/contracts/platform.ts';
import type { ObjectStore } from '../../src/contracts/adapters.ts';
import { createActionRegistry, createAuditService } from '../../src/platform/audit/index.ts';
import {
  AlertInputError, MemorySiemSink, createAlertRuleRunner, createAlertService, jsonlSiemSink, runAlertsDrill, type PlatformAlertService,
} from '../../src/platform/alerts/index.ts';
import { sql } from '../../src/platform/db/sql.ts';
import { createSettingsService, type PlatformSettingsService } from '../../src/platform/settings/index.ts';
import { adminSql, claims, openTestPlane, type TestPlane } from '../harness/index.ts';
import { FakeClock } from '../harness/clock.ts';
import { insertOrgPersonas, orgUser } from '../harness/org.ts';

let ctl: TestPlane;
let bob: TestPlane;
let clock: FakeClock;
let siem: MemorySiemSink;
let alerts: PlatformAlertService;
let settings: PlatformSettingsService;
const mails: { to: string; code: string; severity: string }[] = [];

beforeAll(async () => {
  clock = new FakeClock('2026-10-12T14:00:00.000Z');
  ctl = await openTestPlane({ plane: 'control', clock });
  bob = await openTestPlane({ clock });
  await insertOrgPersonas(ctl.db, { now: clock.now() });
  const audit = createAuditService({ registry: createActionRegistry([]), crypto: ctl.crypto, clock, ids: ctl.ids, dbFor: () => ctl.db });
  siem = new MemorySiemSink();
  alerts = createAlertService({
    control: ctl, clock, ids: ctl.ids, siem, consoleOrigin: () => 'https://localhost:3200', audit: () => audit,
    orgMail: () => ({ async enqueueOrgIn(_tx, m) { mails.push({ to: m.toEmail, code: m.params.code ?? '', severity: m.params.severity ?? '' }); return null; } }),
  });
  settings = createSettingsService({ control: ctl as unknown as ControlPlaneHandle, clock, ids: ctl.ids, audit: () => audit,
    consoleOrigin: () => 'https://localhost:3200', partnerOrigin: () => 'https://localhost:3100' });
  await settings.load();
});
afterAll(async () => { await ctl.close(); await bob.close(); });

describe('AlertService', () => {
  it('stores one open alert per (rule, dedupe_key) and counts repeats', async () => {
    await alerts.raise({ rule: 'A10', severity: 'medium', dedupeKey: 'org_login:u1', subject: { org_user_id: '0192e0f1-0000-7000-8000-000000000005' } });
    await alerts.raise({ rule: 'A10', severity: 'medium', dedupeKey: 'org_login:u1', subject: { org_user_id: '0192e0f1-0000-7000-8000-000000000005' } });
    await alerts.raise({ rule: 'A10', severity: 'medium', dedupeKey: 'org_login:u2', subject: { ip_prefix: 'iphmac1' } });
    const rows = await alerts.list({ rule: 'A10' });
    expect(rows.map((r) => [r.dedupe_key, r.count])).toEqual([['org_login:u1', 2], ['org_login:u2', 1]]);
    await adminSql(ctl.db, `UPDATE alerts SET status = 'closed', closed_at = now() WHERE dedupe_key = 'org_login:u1'`);
    await alerts.raise({ rule: 'A10', severity: 'medium', dedupeKey: 'org_login:u1', subject: { org_user_id: '0192e0f1-0000-7000-8000-000000000005' } });
    const again = (await alerts.list({ rule: 'A10' })).filter((r) => r.dedupe_key === 'org_login:u1');
    expect(again.map((r) => [r.status, r.count])).toEqual([['closed', 2], ['open', 1]]);
  });

  it('appends every raise to the SIEM sink (ids only) and writes JSONL per plane', async () => {
    const n = siem.records.length;
    await alerts.raise({ rule: 'A14', severity: 'medium', dedupeKey: 'webhook:x1', subject: { webhook_id: 'x1' }, plane: 'BO-B' });
    const r = siem.records[n];
    expect(r).toMatchObject({ plane: 'BO-B', kind: 'alert', code: 'A14', severity: 'medium' });
    expect(r?.subject.webhook_id).toBe('x1');
    expect(typeof r?.subject.alert_id).toBe('string');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'siem-'));
    await jsonlSiemSink(dir).write({ at: clock.now().toISOString(), plane: 'BO-B', kind: 'alert', code: 'A14', severity: 'medium', subject: { a: 'b' } });
    const line = JSON.parse(fs.readFileSync(path.join(dir, 'bo-b.jsonl'), 'utf8').trim()) as { code: string };
    expect(line.code).toBe('A14');
    expect(fs.statSync(path.join(dir, 'bo-b.jsonl')).mode & 0o777).toBe(0o600);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('pages the on-call security officers once for a new high alert, escalates severity, audits it', async () => {
    mails.length = 0;
    await alerts.raise({ rule: 'A05', severity: 'high', dedupeKey: 'travel:u9', subject: { org_user_id: '0192e0f1-0000-7000-8000-000000000001' } });
    await alerts.raise({ rule: 'A05', severity: 'high', dedupeKey: 'travel:u9', subject: { org_user_id: '0192e0f1-0000-7000-8000-000000000001' } });
    expect(mails.map((m) => m.to).sort()).toEqual(['seguridad1@perfilalto.example', 'seguridad2@perfilalto.example']);
    expect(mails.every((m) => m.code === 'A05' && m.severity === 'high')).toBe(true);
    await alerts.raise({ rule: 'A04', severity: 'low', dedupeKey: 'offhours:1', subject: { staff_id: 's1' } });
    await alerts.raise({ rule: 'A04', severity: 'critical', dedupeKey: 'offhours:1', subject: { staff_id: 's1' } });
    const a04 = await alerts.list({ rule: 'A04' });
    expect(a04[0]?.severity).toBe('critical');
    expect(mails.filter((m) => m.code === 'A04')).toHaveLength(2);
    const audited = await adminSql<{ n: number }>(ctl.db, `SELECT count(*)::int AS n FROM audit_events WHERE action = 'security.alert.raised'`);
    expect(audited[0]?.n).toBeGreaterThanOrEqual(3);
  });

  it('defers a raise from inside an open control transaction (no deadlock)', async () => {
    await ctl.db.withRole('ctl_system', claims.system('test'), async () => {
      await alerts.raise({ rule: 'A15', severity: 'medium', dedupeKey: 'deferred:1', subject: { kind: 'test' } });
    });
    await alerts.flush();
    expect((await alerts.list({ rule: 'A15' })).some((r) => r.dedupe_key === 'deferred:1')).toBe(true);
  });

  it('refuses personal data in subjects and unknown codes', async () => {
    await expect(alerts.raise({ rule: 'A11', severity: 'high', dedupeKey: 'pin:1', subject: { phone: '+59170000001' } })).rejects.toThrow(AlertInputError);
    await expect(alerts.raise({ rule: 'A11', severity: 'high', dedupeKey: 'pin:1', subject: { name: 'Juana Mamani' } })).rejects.toThrow(AlertInputError);
    await expect(alerts.raise({ rule: 'A99' as 'A11', severity: 'high', dedupeKey: 'x', subject: {} })).rejects.toThrow(AlertInputError);
    await expect(alerts.raise({ rule: 'A11', severity: 'high', dedupeKey: 'ci:9990012', subject: {} })).rejects.toThrow(AlertInputError);
  });
});

describe('scheduled rules + thresholds', () => {
  const plane = (): PlaneHandle => ({ id: 'BO-B', db: bob.db, kms: bob.kms, objects: {} as ObjectStore });
  let calls = 0;
  const rule: AlertRule = {
    code: 'A10', title: 'test rule', defaultSeverity: 'medium', thresholds: { failed_logins: 5 }, every: '5m',
    async evaluate(ctx) {
      calls++;
      const seen = (ctx.cursor as number | null) ?? 0;
      ctx.setCursor(seen + 4);                                     // 4 more "failures" per run
      return seen + 4 >= (ctx.thresholds.failed_logins ?? 5) ? [{ dedupeKey: `rule:${seen + 4}`, subject: { failures: String(seen + 4) } }] : [];
    },
  };
  const runner = () => createAlertRuleRunner({ rules: () => [{ owner: 'console', rule }], planes: () => [plane()], control: ctl as unknown as ControlPlaneHandle,
    alerts, setting: (k) => settings.get(k), platform: () => ({}) as PlatformServices });

  it('persists the cursor per plane and honors `every`', async () => {
    const r1 = await runner().runDue(clock.now());
    expect(r1).toEqual([{ rule: 'A10', plane: 'BO-B', hits: 0 }]);
    const r2 = await runner().runDue(clock.now());
    expect(r2[0]?.skipped).toBe(true);
    clock.advance('5m');
    const r3 = await runner().runDue(clock.now());
    expect(r3[0]?.hits).toBe(1);                                  // cursor 8 ≥ 5
    const st = await adminSql<{ cursor: Record<string, { cursor: number }> }>(ctl.db, `SELECT cursor FROM alert_rule_state WHERE rule_code = 'A10'`);
    expect(st[0]?.cursor['BO-B']?.cursor).toBe(8);
    expect(calls).toBe(2);
  });

  it('a threshold changes only through a two-person alert.threshold request', async () => {
    const sara = orgUser('sara', { freshAt: clock.now() });
    const teo = orgUser('teo', { freshAt: clock.now() });
    const clara = orgUser('clara', { freshAt: new Date(clock.now().getTime() - 10 * 60_000) });
    await expect(settings.request(orgUser('clara'), 'alert.threshold', 'alert.A10.failed_logins', { value: 50 })).rejects.toMatchObject({ code: 'permission.denied' });
    const id = await settings.request(sara, 'alert.threshold', 'alert.A10.failed_logins', { value: 50 });
    await expect(settings.approve(sara, id)).rejects.toMatchObject({ code: 'permission.denied' });       // never the requester
    await expect(settings.approve(teo, id)).rejects.toMatchObject({ code: 'permission.denied' });       // approver = compliance officer
    await expect(settings.approve(clara, id)).rejects.toMatchObject({ code: 'auth.fresh_assertion_required' });
    expect(settings.get('alert.A10.failed_logins')).toBeUndefined();
    await settings.approve(orgUser('clara', { freshAt: clock.now() }), id);
    expect(settings.get('alert.A10.failed_logins')).toBe(50);
    const row = await ctl.db.withRole('ctl_system', claims.system('t'), (tx) => tx.one<{ status: string; approved_by: string }>(
      sql`SELECT status, approved_by FROM settings_change_requests WHERE id = ${id}`));
    expect(row).toEqual({ status: 'applied', approved_by: orgUser('clara').orgUserId });
    clock.advance('5m');
    const r = await runner().runDue(clock.now());
    expect(r[0]?.hits).toBe(0);                                   // cursor 12 < 50
    const acts = await adminSql<{ action: string }>(ctl.db, `SELECT action FROM audit_events WHERE action LIKE 'settings.change.%' ORDER BY seq`);
    expect(acts.map((a) => a.action)).toEqual(['settings.change.requested', 'settings.change.approved', 'settings.change.applied']);
  });
});

describe('alerts drill (G09)', () => {
  it('every catalog code is stored, deduped, sent to the SIEM, paged and bannered as documented', async () => {
    const iso = await openTestPlane({ plane: 'control', clock });
    try {
      const report = await runAlertsDrill({ control: { id: 'control', db: iso.db, kms: iso.kms, objects: {} as ObjectStore }, clock, ids: iso.ids });
      expect(report.codes).toHaveLength(31);
      expect(report.codes.filter((c) => !c.ok)).toEqual([]);
      expect(report.codes.find((c) => c.code === 'A01')).toMatchObject({ emailed: true, banner: true });
      expect(report.codes.find((c) => c.code === 'A04')).toMatchObject({ emailed: null, banner: null });
      expect(report.ok).toBe(true);
    } finally {
      await iso.close();
    }
  });
});
