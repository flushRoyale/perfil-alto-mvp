// Scheduler, cron and the foundation jobs (§3.5): job_runs(job, run_key) makes each run happen once (also across a
// restart), failures retry with backoff and raise A15 at the third, kicks run pollers now, onEvent jobs debounce,
// and the foundation jobs purge, checkpoint, archive, check key ages and back up / restore-test the planes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DomainEvent } from '../../src/contracts/events.ts';
import type { JobDef } from '../../src/contracts/module.ts';
import type { ControlPlaneHandle, PlaneHandle } from '../../src/contracts/platform.ts';
import { sql } from '../../src/platform/db/index.ts';
import { createDispatcher } from '../../src/platform/events/index.ts';
import {
  CronError, Scheduler, backupSlot, cronMatches, foundationJobs, latestBackup, nextFire, parseCron, prevFire,
} from '../../src/platform/jobs/index.ts';
import { createFieldCrypto } from '../../src/platform/crypto/field.ts';
import { createBackupKek } from '../../src/platform/kms/vault.ts';
import { LocalObjectStore } from '../../src/platform/objects/index.ts';
import { adminSql, claims, openTestPlane, type TestPlane } from '../harness/index.ts';

describe('cron in La Paz time', () => {
  it('matches wall-clock minutes in America/La_Paz (UTC-4)', () => {
    const s = parseCron('5 0 * * *');
    expect(cronMatches(s, new Date('2026-10-12T04:05:00.000Z'))).toBe(true);    // 00:05 La Paz
    expect(cronMatches(s, new Date('2026-10-12T00:05:00.000Z'))).toBe(false);
    expect(prevFire(s, new Date('2026-10-12T14:00:00.000Z'))?.toISOString()).toBe('2026-10-12T04:05:00.000Z');
    expect(nextFire(s, new Date('2026-10-12T14:00:00.000Z'))?.toISOString()).toBe('2026-10-13T04:05:00.000Z');
    expect(prevFire(parseCron('0 4 1 * *'), new Date('2026-10-12T14:00:00.000Z'))?.toISOString()).toBe('2026-10-01T08:00:00.000Z');
    expect(prevFire(parseCron('*/15 * * * *'), new Date('2026-10-12T14:07:30.000Z'))?.toISOString()).toBe('2026-10-12T14:00:00.000Z');
    expect(prevFire(parseCron('0 9 5,10 * *'), new Date('2026-10-12T14:00:00.000Z'))?.toISOString()).toBe('2026-10-10T13:00:00.000Z');
    expect(nextFire(parseCron('0 9 * * 1-5'), new Date('2026-10-16T14:00:00.000Z'))?.toISOString()).toBe('2026-10-19T13:00:00.000Z'); // Fri → Mon
    for (const bad of ['* * * *', '60 * * * *', '* 24 * * *', '*/0 * * * *', '5-1 * * * *', 'a * * * *']) expect(() => parseCron(bad)).toThrow(CronError);
  });
});

describe('scheduler', () => {
  let t: TestPlane;
  let control: TestPlane;
  let plane: PlaneHandle;
  let ctl: ControlPlaneHandle;
  let dir: string;
  const alerts: { rule: string; dedupeKey: string }[] = [];
  const mk = (): Scheduler => new Scheduler({ clock: t.clock, planes: () => [plane], control: ctl, alerts: { raise: async (a) => { alerts.push(a); } } });
  /** FieldCrypto routed by plane, as main.ts builds it (each plane's own KMS). */
  const both = () => createFieldCrypto({ kms: (p) => (p === 'control' ? control.kms : t.kms), defaultPlane: 'BO-B', clock: t.clock });

  beforeAll(async () => {
    t = await openTestPlane();
    control = await openTestPlane({ plane: 'control', clock: t.clock });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-jobs-'));
    plane = { id: 'BO-B', db: t.db, kms: t.kms, objects: new LocalObjectStore({ root: path.join(dir, 'bo-b'), clock: t.clock }) };
    ctl = { id: 'control', db: control.db, kms: control.kms, objects: new LocalObjectStore({ root: path.join(dir, 'control'), clock: t.clock }) };
  });
  afterAll(async () => { await t.close(); await control.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('runs a daily cron job once per run key, also after a restart (job_runs UNIQUE)', async () => {
    let runs = 0;
    const job: JobDef = { name: 'test.daily', schedule: { cron: '5 0 * * *' }, plane: 'data', runKey: ({ now }) => now.toISOString().slice(0, 10),
      run: async () => { runs++; return { stats: { n: runs } }; } };
    const s1 = mk();
    s1.register(job);
    expect((await s1.runDue()).map((r) => r.status)).toEqual(['succeeded']);        // boot catch-up of today's 00:05 fire
    expect(await s1.runDue()).toEqual([]);
    const s2 = mk();                                                                 // a restart
    s2.register(job);
    expect(await s2.runDue()).toEqual([]);
    expect(runs).toBe(1);
    const rows = await adminSql<{ run_key: string; status: string; stats: { n: number } }>(t.db, "SELECT run_key, status, stats FROM job_runs WHERE job = 'test.daily'");
    expect(rows).toEqual([{ run_key: '2026-10-12', status: 'succeeded', stats: { n: 1 } }]);
    await expect(adminSql(t.db, "INSERT INTO job_runs (job, run_key, status, started_at) VALUES ('test.daily', '2026-10-12', 'running', now())"))
      .rejects.toThrow(/duplicate key/);
    t.clock.advance('1d');
    expect((await s2.runDue()).map((r) => `${r.runKey}:${r.status}`)).toEqual(['2026-10-13:succeeded']);
    expect(runs).toBe(2);
  });

  it('retries a failing run with backoff and raises A15 at the third consecutive failure', async () => {
    let calls = 0;
    const s = mk();
    s.register({ name: 'test.flaky', schedule: { cron: '0 * * * *' }, plane: 'data', runKey: () => 'fixed',
      run: async () => { calls++; if (calls <= 3) throw Object.assign(new Error('boom'), { code: 'boom' }); return {}; } });
    expect((await s.runDue())[0]).toMatchObject({ status: 'failed', attempt: 1, error: 'boom' });
    expect(await s.runDue()).toEqual([]);                                             // backoff 10 s not elapsed
    t.clock.advance('10s');
    expect((await s.runDue())[0]).toMatchObject({ status: 'failed', attempt: 2 });
    t.clock.advance('20s');
    expect((await s.runDue())[0]).toMatchObject({ status: 'failed', attempt: 3 });
    expect(alerts.filter((a) => a.rule === 'A15')).toEqual([expect.objectContaining({ dedupeKey: 'job:test.flaky:BO-B' })]);
    t.clock.advance('40s');
    expect((await s.runDue())[0]).toMatchObject({ status: 'succeeded', attempt: 4 });
    const [row] = await adminSql<{ status: string; attempt: number }>(t.db, "SELECT status, attempt FROM job_runs WHERE job = 'test.flaky'");
    expect(row).toEqual({ status: 'succeeded', attempt: 4 });
  });

  it('pollers run every interval without job_runs rows; a kick runs a job now', async () => {
    let n = 0;
    const s = mk();
    s.register({ name: 'test.poll', schedule: { every: '5s' }, plane: 'data', runKey: () => 'poll', run: async () => { n++; return {}; } });
    await s.runDue();
    await s.runDue();
    expect(n).toBe(1);
    s.kick('test.poll');
    await s.runDue();
    expect(n).toBe(2);
    t.clock.advance('5s');
    await s.runDue();
    expect(n).toBe(3);
    expect(await adminSql(t.db, "SELECT 1 FROM job_runs WHERE job = 'test.poll'")).toEqual([]);
  });

  it('onEvent jobs run once per run key after the debounce, with the latest event', async () => {
    const seen: string[] = [];
    const s = mk();
    s.register({ name: 'test.recompute', schedule: { onEvent: ['income.changed'], debounce: '2m' }, plane: 'data',
      runKey: ({ event }) => `b:${(event?.payload as { borrower_id: string }).borrower_id}`,
      run: async (ctx) => { seen.push(ctx.event?.event_id ?? ''); return {}; } });
    const ev = (id: string): DomainEvent => ({ event_id: id as DomainEvent['event_id'], seq: 1, name: 'income.changed', occurred_at: t.clock.now().toISOString() as DomainEvent['occurred_at'],
      payload: { borrower_id: '0192f0aa-0000-7000-8000-000000000001', source: 'self_report', months: [] } as unknown as DomainEvent['payload'] });
    expect(s.eventJobHandlers().map((h) => h.id)).toEqual(['job:test.recompute:income.changed']);
    s.enqueueEventRun('test.recompute', ev('e1'));
    s.enqueueEventRun('test.recompute', ev('e2'));
    await s.runDue();
    expect(seen).toEqual([]);
    t.clock.advance('2m');
    await s.runDue();
    expect(seen).toEqual(['e2']);
  });

  it('cleanup.ephemeral purges expired rows on both planes; keys.rotation_check raises A22 for keys older than a year', async () => {
    const now = t.clock.now();
    const old = new Date(now.getTime() - 2 * 86_400_000);
    await adminSql(t.db, `INSERT INTO otp_challenges (id, purpose, phone_bidx, phone_enc, channel, code_hmac, expires_at, created_at)
      VALUES ($1, 'signup', '\\x01', '\\x01', 'sms', '\\x01', $2, $2), ($3, 'signup', '\\x01', '\\x01', 'sms', '\\x01', $4, $4)`,
      [t.ids.uuid(), old, t.ids.uuid(), now]);
    await adminSql(control.db, "INSERT INTO api_nonces (api_client_id, nonce, seen_at) VALUES ($1, 'n1', $2), ($1, 'n2', $3)",
      [t.ids.uuid(), new Date(now.getTime() - 20 * 60_000), now]);
    await adminSql(control.db, `INSERT INTO rate_limit_buckets (bucket_key, tokens, capacity, refill_per_sec, updated_at)
      VALUES ('client:old', 1, 10, 1, $1), ('client:live', 1, 10, 1, $2)`, [old, now]);
    const s = mk();
    for (const j of foundationJobs({ crypto: t.crypto, clock: t.clock, ids: t.ids, alerts: { raise: async (a) => { alerts.push(a); } },
      dispatcherFor: () => ({ dispatch: async () => ({ delivered: 0, failed: 0, skipped: 0, byHandler: {} }), poisoned: () => [] }),
      allPlanes: () => [{ name: 'BO-B', kms: t.kms }, { name: 'control', kms: control.kms }] })) s.register(j);
    const [rep] = await s.runNow('cleanup.ephemeral');
    expect(rep).toMatchObject({ status: 'succeeded', stats: expect.objectContaining({ otp_challenges: 1, control_api_nonces: 1 }) });
    expect((await adminSql(t.db, 'SELECT 1 FROM otp_challenges')).length).toBe(1);
    expect((await adminSql(control.db, 'SELECT 1 FROM api_nonces')).length).toBe(1);
    expect((await adminSql(control.db, 'SELECT bucket_key FROM rate_limit_buckets')).map((r) => r.bucket_key)).toEqual(['client:live']);   // idle > 1 day purged
    await s.runNow('keys.rotation_check');
    expect(alerts.some((a) => a.rule === 'A22')).toBe(false);                       // the seeded keys date from 2026-01-01
    t.clock.set('2027-01-02T14:00:00.000Z');
    await s.runNow('keys.rotation_check');
    expect(alerts.filter((a) => a.rule === 'A22').map((a) => a.dedupeKey).sort()).toEqual([
      'bo-b/ed25519.ledger:v1', 'bo-b/ed25519.webhook:v1', 'bo-b/kek:v1', 'bo-b/pepper.pin:v1', 'control/ed25519.ledger:v1', 'control/kek:v1']);
  });

  it('ledger.checkpoint and audit.archive close every day of both planes from the cron', async () => {
    const s = mk();
    for (const j of foundationJobs({ crypto: both(), clock: t.clock, ids: t.ids,
      dispatcherFor: () => ({ dispatch: async () => ({ delivered: 0, failed: 0, skipped: 0, byHandler: {} }), poisoned: () => [] }),
      allPlanes: () => [] })) s.register(j);
    const reps = await s.runDue();
    expect(reps.filter((r) => r.job === 'ledger.checkpoint' || r.job === 'audit.archive').map((r) => r.status)).toEqual(['succeeded', 'succeeded']);
    const cps = await adminSql<{ n: number }>(t.db, 'SELECT count(*)::int AS n FROM ledger_checkpoints');
    expect(cps[0]?.n).toBeGreaterThan(0);
    const keys: string[] = [];
    for await (const k of ctl.objects.list('audit-archive', 'control/audit/')) keys.push(k);
    expect(keys.length).toBeGreaterThan(0);
  });
});

describe('backups (§3.5 backup.snapshot / backup.restore_test, G07)', () => {
  it('snapshots each plane encrypted per 15-min slot, restores the newest into a fresh DB and records G07 evidence', async () => {
    const t = await openTestPlane();
    const control = await openTestPlane({ plane: 'control', clock: t.clock });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-bk-'));
    const vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-bkv-'));
    fs.chmodSync(vaultRoot, 0o700);
    createBackupKek({ root: vaultRoot });
    try {
      const plane: PlaneHandle = { id: 'BO-B', db: t.db, kms: t.kms, objects: new LocalObjectStore({ root: path.join(dir, 'o-bob'), clock: t.clock }) };
      const ctl: ControlPlaneHandle = { id: 'control', db: control.db, kms: control.kms, objects: new LocalObjectStore({ root: path.join(dir, 'o-ctl'), clock: t.clock }) };
      const s = new Scheduler({ clock: t.clock, planes: () => [plane], control: ctl });
      const crypto = createFieldCrypto({ kms: (p) => (p === 'control' ? control.kms : t.kms), defaultPlane: 'BO-B', clock: t.clock });
      for (const j of foundationJobs({ crypto, clock: t.clock, ids: t.ids,
        dispatcherFor: () => ({ dispatch: async () => ({ delivered: 0, failed: 0, skipped: 0, byHandler: {} }), poisoned: () => [] }),
        allPlanes: () => [{ name: 'BO-B', kms: t.kms }, { name: 'control', kms: control.kms }],
        backup: { backupsDir: path.join(dir, 'backups'), vaultRoot, dbFor: (p) => (p === 'control' ? control.db : t.db) } })) s.register(j);
      const [snap] = await s.runNow('backup.snapshot');
      expect(snap).toMatchObject({ status: 'succeeded', runKey: backupSlot(t.clock.now()) });
      const file = latestBackup(path.join(dir, 'backups'), 'BO-B');
      expect(file?.slot).toBe('20261012T1400Z');
      const bytes = fs.readFileSync(file?.file as string);
      expect(bytes.includes(Buffer.from('schema_migrations'))).toBe(false);           // encrypted at rest
      expect(fs.statSync(file?.file as string).mode & 0o777).toBe(0o600);
      const [restore] = await s.runNow('backup.restore_test');
      expect(restore).toMatchObject({ status: 'succeeded', stats: { planes: 2, ok: 2 } });
      const ev = await adminSql<{ gate_id: string; kind: string; title: string }>(control.db, 'SELECT gate_id, kind, title FROM launch_gate_evidence');
      expect(ev).toEqual([{ gate_id: 'G07', kind: 'test_run', title: 'Prueba de restauración 2026-10: correcta' }]);
    } finally {
      await t.close(); await control.close();
      fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(vaultRoot, { recursive: true, force: true });
    }
  });
});

describe('a dispatcher wired as the events.dispatch job', () => {
  it('delivers through the scheduler kick', async () => {
    const t = await openTestPlane();
    const control = await openTestPlane({ plane: 'control', clock: t.clock });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-d-'));
    try {
      const got: string[] = [];
      const dispatcher = createDispatcher({ db: t.db, plane: 'BO-B', clock: t.clock, contextFor: () => ({ platform: {} as never, services: {} as never, log: { debug() {}, info() {}, warn() {}, error() {} } }),
        handlers: () => [{ id: 'test.h', event: 'borrower.deleted', handle: async (ev) => { got.push(ev.event_id); } }] });
      const plane: PlaneHandle = { id: 'BO-B', db: t.db, kms: t.kms, objects: new LocalObjectStore({ root: tmp, clock: t.clock }) };
      const s = new Scheduler({ clock: t.clock, planes: () => [plane], control: { id: 'control', db: control.db, kms: control.kms, objects: plane.objects } });
      const [dispatch] = foundationJobs({ crypto: t.crypto, clock: t.clock, ids: t.ids, dispatcherFor: () => dispatcher, allPlanes: () => [] });
      s.register(dispatch as JobDef);
      await t.db.withRole('app_system', claims.system(), (tx) => tx.query(sql`SELECT event_emit('borrower.deleted', ${{ borrower_id: t.ids.uuid() }}::jsonb)`));
      s.kick('events.dispatch');
      await s.runDue();
      expect(got).toHaveLength(1);
    } finally {
      await t.close(); await control.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
