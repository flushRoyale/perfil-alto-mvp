// In-process scheduler (§3.5, §20.1 JobDef, §20.2 JobsService): every run of a scheduled job is keyed in
// job_runs(job, run_key) UNIQUE on the plane that runs it (data jobs once per enabled data plane, control jobs on
// the control plane), so a run happens once even across restarts; a failed run is retried with backoff (10 s · 2^n,
// ≤ 1 h, at most 6 attempts) and raises A15 at the third consecutive failure. Cron schedules use La Paz wall time;
// the latest missed fire runs on the first pass after boot (catch-up). `every` jobs under one minute and `queue`
// jobs are pollers: their safety is their own cursor / row status (§3.5), so they are not recorded in job_runs.
// onEvent jobs are fed by the event dispatcher (with an in-memory per-run-key debounce).
// Tests drive it deterministically: runDue() runs every due job once; kick(name) makes a job due now.
import type { ControlPlaneHandle, PlaneHandle, PlatformServices, JobsService, Logger, AlertService } from '../../contracts/platform.ts';
import type { DomainEvent } from '../../contracts/events.ts';
import type { EventHandlerDef, JobContext, JobDef, JobResult } from '../../contracts/module.ts';
import type { Services } from '../../contracts/services.ts';
import { parseDuration, type PlatformClock } from '../clock/index.ts';
import type { PlaneName } from '../db/db.ts';
import { sql } from '../db/sql.ts';
import { parseCron, prevFire, type CronSpec } from './cron.ts';

export const MAX_JOB_ATTEMPTS = 6;
export const FAILURE_ALERT_AFTER = 3;
const POLLER_MAX_MS = 60_000;

type Target = { kind: 'data'; plane: PlaneHandle } | { kind: 'control'; plane: PlaneHandle };

export interface RunReport {
  job: string; plane: PlaneName; runKey: string; status: 'succeeded' | 'failed' | 'skipped';
  /** skipped: the run key already succeeded or gave up (true), or a failed run waits for its backoff (false). */
  final?: boolean;
  attempt?: number; stats?: JobResult['stats']; error?: string;
}

export interface SchedulerOptions {
  clock: PlatformClock;
  log?: Logger;
  /** Enabled data planes (the first is the web plane) and the control plane. */
  planes: () => readonly PlaneHandle[];
  control: ControlPlaneHandle;
  /** platform + services handed to jobs (A4 wires the real ones; foundation jobs close over their own deps). */
  extras?: () => { platform: PlatformServices; services: Services };
  alerts?: Pick<AlertService, 'raise'>;
  /** Called after a failed run (e.g. audit job.failed). Errors are logged, never thrown. */
  onFailure?: (r: RunReport) => Promise<void>;
  /** Real-timer tick interval when started (default 1 s). */
  tickMs?: number;
}

interface Registered { job: JobDef; cron: CronSpec | null; everyMs: number | null; poller: boolean; debounceMs: number }

export class Scheduler implements JobsService {
  readonly #o: SchedulerOptions;
  readonly #jobs = new Map<string, Registered>();
  readonly #lastRun = new Map<string, number>();                 // `${job}@${plane}` → ms of the last attempt (every/poller)
  readonly #cronDone = new Map<string, string>();                // `${job}@${plane}` → run key known to be finished
  readonly #kicked = new Set<string>();
  readonly #pending = new Map<string, { job: string; plane: PlaneName; runKey: string; event: DomainEvent; dueAt: number }>();
  readonly #pollerFailures = new Map<string, number>();
  #running: Promise<RunReport[]> | null = null;
  #again = false;
  #timer: { cancel(): void } | null = null;
  #stopped = true;

  constructor(o: SchedulerOptions) { this.#o = o; }

  register(job: JobDef): void {
    if (this.#jobs.has(job.name)) throw new Error(`job ${job.name} registered twice`);
    const s = job.schedule;
    let cron: CronSpec | null = null;
    let everyMs: number | null = null;
    let debounceMs = 0;
    if ('cron' in s) cron = parseCron(s.cron);
    else if ('onEvent' in s) debounceMs = s.debounce ? parseDuration(s.debounce) : 0;
    else everyMs = parseDuration(s.every);
    const poller = ('queue' in s && s.queue) || (everyMs !== null && everyMs < POLLER_MAX_MS);
    this.#jobs.set(job.name, { job, cron, everyMs, poller, debounceMs });
  }

  jobs(): readonly JobDef[] { return [...this.#jobs.values()].map((r) => r.job); }

  /** JobsService.kick: the job runs on the next pass (immediately when the scheduler is started). */
  kick(jobName: string): void {
    if (!this.#jobs.has(jobName)) { this.#o.log?.warn('jobs.kick_unknown', { job: jobName }); return; }
    this.#kicked.add(jobName);
    if (!this.#stopped) void this.#pass();
  }

  #targets(job: JobDef): Target[] {
    if (job.plane === 'control') {
      const web = this.#o.planes()[0];
      return web ? [{ kind: 'control', plane: web }] : [];
    }
    return this.#o.planes().map((p) => ({ kind: 'data' as const, plane: p }));
  }

  #targetName(t: Target): PlaneName { return t.kind === 'control' ? 'control' : t.plane.id; }
  #db(t: Target) { return t.kind === 'control' ? this.#o.control.db : t.plane.db; }
  #role(t: Target): 'ctl_system' | 'app_system' { return t.kind === 'control' ? 'ctl_system' : 'app_system'; }

  /** Event handlers that feed onEvent jobs (the dispatcher registers them next to the modules' handlers). */
  eventJobHandlers(): EventHandlerDef[] {
    const out: EventHandlerDef[] = [];
    for (const r of this.#jobs.values()) {
      const s = r.job.schedule;
      if (!('onEvent' in s)) continue;
      for (const name of s.onEvent) {
        out.push({ id: `job:${r.job.name}:${name}`, event: name, handle: async (ev) => { this.enqueueEventRun(r.job.name, ev); } });
      }
    }
    return out;
  }

  /** Queues a run of an onEvent job for this event (debounced per run key; the latest event wins). */
  enqueueEventRun(jobName: string, ev: DomainEvent): void {
    const r = this.#jobs.get(jobName);
    if (!r) return;
    const now = this.#o.clock.now().getTime();
    for (const t of this.#targets(r.job)) {
      const runKey = r.job.runKey({ now: new Date(now), event: ev });
      const k = `${jobName}@${this.#targetName(t)}#${runKey}`;
      this.#pending.set(k, { job: jobName, plane: this.#targetName(t), runKey, event: ev, dueAt: now + r.debounceMs });
    }
    if (!this.#stopped) void this.#pass();
  }

  /** One deterministic pass: every due job once (tests call this; the timer calls it every tick). */
  runDue(): Promise<RunReport[]> { return this.#pass(); }

  /** Runs a job now on every target, regardless of its schedule (manual runs, CLIs, boot catch-up). */
  async runNow(jobName: string, opts: { runKey?: string } = {}): Promise<RunReport[]> {
    const r = this.#jobs.get(jobName);
    if (!r) throw new Error(`unknown job ${jobName}`);
    const out: RunReport[] = [];
    const now = this.#o.clock.now();
    for (const t of this.#targets(r.job)) {
      out.push(await this.#runOne(r, t, opts.runKey ?? r.job.runKey({ now }), now));
    }
    return out;
  }

  async #pass(): Promise<RunReport[]> {
    if (this.#running) { this.#again = true; return this.#running; }
    this.#running = (async () => {
      const reports: RunReport[] = [];
      try {
        do {
          this.#again = false;
          reports.push(...await this.#passOnce());
        } while (this.#again);
      } finally {
        this.#running = null;
      }
      return reports;
    })();
    return this.#running;
  }

  async #passOnce(): Promise<RunReport[]> {
    const reports: RunReport[] = [];
    const now = this.#o.clock.now();
    const kicked = new Set(this.#kicked);
    this.#kicked.clear();
    for (const r of this.#jobs.values()) {
      if ('onEvent' in r.job.schedule) continue;
      for (const t of this.#targets(r.job)) {
        const key = `${r.job.name}@${this.#targetName(t)}`;
        if (r.cron) {
          const fire = prevFire(r.cron, now);
          if (!fire) continue;
          const runKey = r.job.runKey({ now: fire });
          if (!kicked.has(r.job.name) && this.#cronDone.get(key) === runKey) continue;
          const rep = await this.#runOne(r, t, runKey, now);
          if (rep.status === 'succeeded' || (rep.status === 'skipped' && rep.final)) this.#cronDone.set(key, runKey);
          if (rep.status !== 'skipped' || kicked.has(r.job.name)) reports.push(rep);
          continue;
        }
        const last = this.#lastRun.get(key);
        if (!kicked.has(r.job.name) && last !== undefined && now.getTime() - last < (r.everyMs as number)) continue;
        this.#lastRun.set(key, now.getTime());
        const rep = await this.#runOne(r, t, r.job.runKey({ now }), now);
        if (rep.status !== 'skipped') reports.push(rep);
      }
    }
    for (const [k, p] of [...this.#pending]) {
      if (p.dueAt > now.getTime()) continue;
      this.#pending.delete(k);
      const r = this.#jobs.get(p.job);
      const t = r && this.#targets(r.job).find((x) => this.#targetName(x) === p.plane);
      if (r && t) reports.push(await this.#runOne(r, t, p.runKey, now, p.event));
    }
    return reports;
  }

  async #runOne(r: Registered, t: Target, runKey: string, now: Date, event?: DomainEvent): Promise<RunReport> {
    const plane = this.#targetName(t);
    const base = { job: r.job.name, plane, runKey };
    const db = this.#db(t);
    const claims = { request_id: `req_job_${r.job.name}`, job: r.job.name };
    let attempt = 1;
    if (!r.poller) {
      const timeoutMs = r.job.timeoutMs ?? 60_000;
      const row = await db.withRole(this.#role(t), claims, (tx) => tx.maybeOne<{ attempt: number }>(sql`
        INSERT INTO job_runs (job, run_key, status, attempt, started_at) VALUES (${r.job.name}, ${runKey}, 'running', 1, ${now})
        ON CONFLICT (job, run_key) DO UPDATE SET status = 'running', attempt = job_runs.attempt + 1, started_at = EXCLUDED.started_at,
          finished_at = NULL, error_code = NULL
        WHERE (job_runs.status = 'failed' AND job_runs.attempt < ${MAX_JOB_ATTEMPTS}
               AND job_runs.finished_at <= ${now}::timestamptz - make_interval(secs => least(3600, 10 * power(2, job_runs.attempt - 1))))
           OR (job_runs.status = 'running' AND job_runs.started_at < ${now}::timestamptz - make_interval(secs => ${Math.ceil((timeoutMs * 2) / 1000)}))
        RETURNING attempt`));
      if (!row) {
        const cur = await db.withRole(this.#role(t), claims, (tx) => tx.maybeOne<{ status: string; attempt: number }>(
          sql`SELECT status, attempt FROM job_runs WHERE job = ${r.job.name} AND run_key = ${runKey}`));
        const final = cur?.status === 'succeeded' || (cur?.status === 'failed' && cur.attempt >= MAX_JOB_ATTEMPTS);
        return { ...base, status: 'skipped', final };
      }
      attempt = row.attempt;
    }
    const controller = new AbortController();
    const timer = this.#o.clock.setTimer(() => controller.abort(), r.job.timeoutMs ?? 60_000);
    try {
      const extras = this.#o.extras?.() ?? { platform: {} as PlatformServices, services: {} as Services };
      const ctx: JobContext = {
        runKey, now, signal: controller.signal, plane: t.plane, control: this.#o.control, log: this.#o.log ?? silent,
        ...(event ? { event } : {}), ...extras,
      };
      const result = await r.job.run(ctx);
      if (!r.poller) {
        await db.withRole(this.#role(t), claims, (tx) => tx.execute(sql`UPDATE job_runs SET status = 'succeeded', finished_at = ${this.#o.clock.now()},
          stats = ${result.stats ?? null}::jsonb WHERE job = ${r.job.name} AND run_key = ${runKey}`));
      } else {
        this.#pollerFailures.delete(`${r.job.name}@${plane}`);
      }
      return { ...base, status: 'succeeded', attempt, ...(result.stats ? { stats: result.stats } : {}) };
    } catch (e) {
      const code = errorCode(e);
      let failures = attempt;
      if (!r.poller) {
        await db.withRole(this.#role(t), claims, (tx) => tx.execute(sql`UPDATE job_runs SET status = 'failed', finished_at = ${this.#o.clock.now()},
          error_code = ${code} WHERE job = ${r.job.name} AND run_key = ${runKey}`)).catch((err: unknown) => this.#o.log?.error('jobs.bookkeeping_failed', { job: r.job.name }, err));
      } else {
        failures = (this.#pollerFailures.get(`${r.job.name}@${plane}`) ?? 0) + 1;
        this.#pollerFailures.set(`${r.job.name}@${plane}`, failures);
      }
      this.#o.log?.error('jobs.run_failed', { job: r.job.name, plane, run_key: runKey, attempt: failures, code }, e);
      const rep: RunReport = { ...base, status: 'failed', attempt: failures, error: code };
      if (failures === FAILURE_ALERT_AFTER) {
        await this.#o.alerts?.raise({ rule: 'A15', severity: 'medium', dedupeKey: `job:${r.job.name}:${plane}`, subject: { job: r.job.name, plane, kind: 'job_failing' } })
          .catch((err: unknown) => this.#o.log?.error('jobs.alert_failed', { job: r.job.name }, err));
      }
      await this.#o.onFailure?.(rep).catch((err: unknown) => this.#o.log?.error('jobs.on_failure_failed', { job: r.job.name }, err));
      return rep;
    } finally {
      timer.cancel();
    }
  }

  /** Starts the real-timer loop (main.ts). The first pass is the boot catch-up. */
  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    const tick = (): void => {
      if (this.#stopped) return;
      void this.#pass().catch((e: unknown) => this.#o.log?.error('jobs.pass_failed', {}, e)).finally(() => {
        if (!this.#stopped) this.#timer = this.#o.clock.setTimer(tick, this.#o.tickMs ?? 1000);
      });
    };
    tick();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#timer?.cancel();
    if (this.#running) await this.#running.catch(() => []);
  }
}

const silent: Logger = { debug() {}, info() {}, warn() {}, error() {} };

function errorCode(e: unknown): string {
  if (e && typeof e === 'object') {
    const c = (e as { code?: unknown }).code;
    if (typeof c === 'string' && c.length <= 40) return c;
    const n = (e as { name?: unknown }).name;
    if (typeof n === 'string') return n.slice(0, 40);
  }
  return 'error';
}

export function createScheduler(o: SchedulerOptions): Scheduler {
  return new Scheduler(o);
}
