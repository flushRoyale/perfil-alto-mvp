// The foundation jobs of §3.5 as JobDefs for the scheduler: events.dispatch, cleanup.ephemeral, backup.snapshot,
// backup.restore_test, keys.rotation_check, ledger.checkpoint and audit.archive. Each closes over its dependencies;
// ctx.plane / ctx.control give the plane handles (db, kms, objects). Data jobs run once per enabled data plane and
// also cover the control plane where the table lists it (idempotent).
import type { ControlPlaneHandle, PlaneHandle, AlertService, Clock } from '../../contracts/platform.ts';
import type { JobContext, JobDef } from '../../contracts/module.ts';
import type { Kms } from '../../contracts/adapters.ts';
import { laPazDate, laPazParts, laPazYearMonth } from '../clock/index.ts';
import { RETENTION } from '../config/retention.ts';
import type { PlatformFieldCrypto } from '../crypto/field.ts';
import type { PlaneName, PlatformDb } from '../db/db.ts';
import { sql } from '../db/sql.ts';
import type { Dispatcher } from '../events/dispatcher.ts';
import { EVENTS_DISPATCH_JOB } from '../events/bus.ts';
import { archiveSegments } from '../ledger/archive.ts';
import { createCheckpoints } from '../ledger/checkpoint.ts';
import { LocalObjectStore } from '../objects/localObjectStore.ts';
import { backupSlot, recordRestoreEvidence, restoreTest, snapshotPlane, type RestoreReport } from './backup.ts';

export const KEY_MAX_AGE_DAYS = 365;

export interface FoundationJobDeps {
  crypto: PlatformFieldCrypto;
  clock: Clock;
  ids: { uuid(): string };
  alerts?: Pick<AlertService, 'raise'>;
  /** events.dispatch: the dispatcher of each data plane. */
  dispatcherFor: (plane: PlaneHandle) => Dispatcher;
  /** backup jobs: the PlatformDb (dump) of a plane, where backups go and the vault root holding the backup KEK. */
  backup?: { backupsDir: string; vaultRoot: string; dbFor: (plane: PlaneName) => PlatformDb; expectedMigrations?: (plane: PlaneName) => number };
  /** keys.rotation_check and backup.restore_test cover every plane. */
  allPlanes: () => readonly { name: PlaneName; kms: Kms }[];
}

const hourKey = (d: Date): string => { const p = laPazParts(d); return `${laPazDate(d)}T${String(p.hour).padStart(2, '0')}`; };

/** Data-plane purge (app_system holds exactly these D grants, §4.6). */
async function cleanupData(ctx: JobContext, now: Date): Promise<Record<string, number>> {
  const day = 86_400_000;
  const at = (ms: number): Date => new Date(now.getTime() - ms);
  const stats: Record<string, number> = {};
  const run = async (name: string, q: ReturnType<typeof sql>): Promise<void> => {
    const r = await ctx.plane.db.withRole('app_system', { request_id: 'req_cleanup', job: 'cleanup.ephemeral' }, (tx) => tx.execute(q));
    stats[name] = r.rowCount;
  };
  const otp = at(RETENTION.otpAndAuthFlowsHours * 3_600_000);
  const ended = at(RETENTION.sessionsAfterEndDays * day);
  await run('otp_challenges', sql`DELETE FROM otp_challenges WHERE created_at < ${otp}`);
  await run('auth_flows', sql`DELETE FROM auth_flows WHERE created_at < ${otp}`);
  await run('borrower_webauthn_challenges', sql`DELETE FROM borrower_webauthn_challenges WHERE coalesce(used_at, expires_at) < ${ended}`);
  await run('step_up_challenges', sql`DELETE FROM step_up_challenges WHERE expires_at < ${ended}`);
  await run('pin_proofs', sql`DELETE FROM pin_proofs WHERE expires_at < ${ended}`);
  await run('borrower_sessions', sql`DELETE FROM borrower_sessions WHERE coalesce(revoked_at, least(idle_expires_at, absolute_expires_at)) < ${ended}`);
  await run('upload_sessions_expired', sql`UPDATE upload_sessions SET status = 'expired' WHERE status IN ('open', 'complete') AND expires_at <= ${now}`);
  await run('upload_sessions', sql`DELETE FROM upload_sessions WHERE status IN ('expired', 'consumed') AND expires_at < ${ended}`);
  await run('device_events', sql`DELETE FROM device_events WHERE occurred_at < ${at(RETENTION.deviceEventsAndIpHmacDays * day)}`);
  await run('notifications', sql`DELETE FROM notifications WHERE created_at < ${at(RETENTION.notificationsDays * day)} AND status <> 'queued'`);
  await run('idempotency_keys', sql`DELETE FROM idempotency_keys WHERE expires_at < ${now}`);
  await run('rate_limit_buckets', sql`DELETE FROM rate_limit_buckets WHERE updated_at < ${at(day)}`);
  if (ctx.plane.objects instanceof LocalObjectStore) stats.staging_objects = (await ctx.plane.objects.expire('uploads-staging', now)).length;
  return stats;
}

/** Control-plane purge: expired WebAuthn challenges and ended org sessions (ctl_system), request nonces and idle API buckets (ctl_gateway). */
async function cleanupControl(control: ControlPlaneHandle, now: Date): Promise<Record<string, number>> {
  const ended = new Date(now.getTime() - RETENTION.sessionsAfterEndDays * 86_400_000);
  const c = { request_id: 'req_cleanup', job: 'cleanup.ephemeral' };
  const ch = await control.db.withRole('ctl_system', c, (tx) => tx.execute(sql`DELETE FROM webauthn_challenges WHERE coalesce(used_at, expires_at) < ${ended}`));
  const ss = await control.db.withRole('ctl_system', c, (tx) => tx.execute(
    sql`DELETE FROM org_sessions WHERE coalesce(revoked_at, least(idle_expires_at, absolute_expires_at)) < ${ended}`));
  const nn = await control.db.withRole('ctl_gateway', { request_id: 'req_cleanup' }, (tx) => tx.execute(
    sql`DELETE FROM api_nonces WHERE seen_at < ${new Date(now.getTime() - RETENTION.challengesAndNoncesMinutes * 60_000)}`));
  // API buckets (per client, per consent, auth failures, blocks): one idle for a day is full again, so deleting it is neutral
  const rb = await control.db.withRole('ctl_gateway', { request_id: 'req_cleanup' }, (tx) => tx.execute(
    sql`DELETE FROM rate_limit_buckets WHERE updated_at < ${new Date(now.getTime() - 86_400_000)}`));
  return { webauthn_challenges: ch.rowCount, org_sessions: ss.rowCount, api_nonces: nn.rowCount, rate_limit_buckets: rb.rowCount };
}

export function foundationJobs(d: FoundationJobDeps): JobDef[] {
  const eventsDispatch: JobDef = {
    name: EVENTS_DISPATCH_JOB, schedule: { every: '1s' }, plane: 'data',
    runKey: ({ now }) => `poll:${now.getTime()}`,
    async run(ctx) {
      const r = await d.dispatcherFor(ctx.plane).dispatch();
      return { stats: { delivered: r.delivered, failed: r.failed, skipped: r.skipped } };
    },
  };

  const cleanup: JobDef = {
    name: 'cleanup.ephemeral', schedule: { cron: '7 * * * *' }, plane: 'data',
    runKey: ({ now }) => hourKey(now),
    async run(ctx) {
      const data = await cleanupData(ctx, ctx.now);
      const control = await cleanupControl(ctx.control, ctx.now);
      return { stats: { ...data, ...Object.fromEntries(Object.entries(control).map(([k, v]) => [`control_${k}`, v])) } };
    },
  };

  const checkpoint: JobDef = {
    name: 'ledger.checkpoint', schedule: { cron: '5 0 * * *' }, plane: 'data',
    runKey: ({ now }) => laPazDate(now),
    async run(ctx) {
      const data = await createCheckpoints({ db: ctx.plane.db, plane: ctx.plane.id, kms: ctx.plane.kms, now: ctx.now });
      const control = await createCheckpoints({ db: ctx.control.db, plane: 'control', kms: ctx.control.kms, now: ctx.now });
      return { stats: { checkpoints: data.length + control.length } };
    },
  };

  const archive: JobDef = {
    name: 'audit.archive', schedule: { cron: '15 0 * * *' }, plane: 'data',
    runKey: ({ now }) => laPazDate(now),
    async run(ctx) {
      const base = { crypto: d.crypto, ...(d.alerts ? { alerts: d.alerts } : {}) };
      const data = await archiveSegments({ ...base, db: ctx.plane.db, plane: ctx.plane.id, objects: ctx.plane.objects, kms: ctx.plane.kms });
      const control = await archiveSegments({ ...base, db: ctx.control.db, plane: 'control', objects: ctx.control.objects, kms: ctx.control.kms });
      const mismatches = data.mismatches.length + control.mismatches.length;
      if (mismatches) throw Object.assign(new Error('segment hash mismatch (A13 raised)'), { code: 'segment_mismatch' });
      return { stats: { archived: data.archived.length + control.archived.length } };
    },
  };

  const keysCheck: JobDef = {
    name: 'keys.rotation_check', schedule: { cron: '30 3 * * *' }, plane: 'control',
    runKey: ({ now }) => laPazDate(now),
    async run(ctx) {
      let old = 0;
      for (const p of d.allPlanes()) {
        const latest = new Map<string, { version: number; createdAt: Date }>();
        for (const a of p.kms.keyAges()) {
          if (!/\/(kek|pepper\.pin|ed25519\.(ledger|webhook))$/.test(a.name)) continue;
          const cur = latest.get(a.name);
          if (!cur || a.version > cur.version) latest.set(a.name, { version: a.version, createdAt: a.createdAt });
        }
        for (const [name, k] of latest) {
          const ageDays = Math.floor((ctx.now.getTime() - k.createdAt.getTime()) / 86_400_000);
          if (ageDays <= KEY_MAX_AGE_DAYS) continue;
          old++;
          await d.alerts?.raise({ rule: 'A22', severity: 'medium', dedupeKey: `${name}:v${k.version}`,
            subject: { plane: p.name, key: name, version: String(k.version), age_days: String(ageDays) } });
        }
      }
      return { stats: { old_keys: old } };
    },
  };

  const jobs: JobDef[] = [eventsDispatch, cleanup, checkpoint, archive, keysCheck];

  const b = d.backup;
  if (b) {
    jobs.push({
      name: 'backup.snapshot', schedule: { every: '15m' }, plane: 'data',
      runKey: ({ now }) => backupSlot(now),                               // run_key = 15-min slot (§3.5)
      async run(ctx) {
        const data = await snapshotPlane({ db: b.dbFor(ctx.plane.id), plane: ctx.plane.id, backupsDir: b.backupsDir, vaultRoot: b.vaultRoot, now: ctx.now });
        const control = await snapshotPlane({ db: b.dbFor('control'), plane: 'control', backupsDir: b.backupsDir, vaultRoot: b.vaultRoot, now: ctx.now });
        return { stats: { bytes: data.bytes + control.bytes, created: Number(data.created) + Number(control.created), removed: data.removed + control.removed } };
      },
    });
    jobs.push({
      name: 'backup.restore_test', schedule: { cron: '0 4 1 * *' }, plane: 'control',
      runKey: ({ now }) => laPazYearMonth(now),
      timeoutMs: 300_000,
      async run(ctx) {
        const reports: RestoreReport[] = [];
        for (const p of d.allPlanes()) {
          const expected = b.expectedMigrations?.(p.name);
          reports.push(await restoreTest({ plane: p.name, backupsDir: b.backupsDir, vaultRoot: b.vaultRoot, kms: p.kms,
            ...(expected !== undefined ? { expectedMigrations: expected } : {}) }));
        }
        const ev = await recordRestoreEvidence({ controlDb: ctx.control.db, controlObjects: ctx.control.objects, crypto: d.crypto, reports,
          month: laPazYearMonth(ctx.now), ids: d.ids, now: ctx.now });
        if (!reports.every((r) => r.ok)) throw Object.assign(new Error(`restore test failed (${ev.objectKey})`), { code: 'restore_failed' });
        return { stats: { planes: reports.length, ok: reports.filter((r) => r.ok).length } };
      },
    });
  }
  return jobs;
}
