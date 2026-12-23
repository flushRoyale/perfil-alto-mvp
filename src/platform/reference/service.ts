// ReferenceDataService (§20.2, §3.6 step 4): the synthetic reference content (content/reference/benchmarks*,
// shock-periods*, holidays*) is loaded idempotently into the web plane at boot as app_system (append-only tables:
// only missing versions/codes are inserted); grantees, branches and gremios come from their reference tables (synced
// from the control plane by the seed and the console reference sync). Every lookup is synchronous from an in-memory
// cache: call `load()` at boot and after a sync (`reload()`).
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../../contracts/errors.ts';
import type { BenchmarkRow, Db, GranteeRef, Logger, ReferenceDataService, ShockPeriod, Tx } from '../../contracts/platform.ts';
import type { IsoDate, LenderId, Uuid, YearMonth } from '../../contracts/primitives.ts';
import type { OutboundScope, ShockKind } from '../../contracts/vocab.ts';
import { isIsoDate, laPazDate, laPazStartOfDay, type PlatformClock } from '../clock/index.ts';
import { sql } from '../db/sql.ts';

export interface BenchmarkFile { version: string; effective_from: string; source_label: string;
  rows: { category: BenchmarkRow['category']; hh_min: number; hh_max: number; p10_centavos: number; p50_centavos: number; p90_centavos: number }[] }
export interface ShockFile { periods: { code: string; name_es: string; kind: ShockKind; region: string | null; start_date: string; end_date: string;
  params: Record<string, number>; source_label: string | null; approved_ref: string | null }[] }
export interface HolidayFile { years: number[]; holidays: { date: string; name_es: string; scope: 'national' | 'department' }[] }

export class ReferenceContentError extends Error {
  constructor(message: string) { super(message); this.name = 'ReferenceContentError'; }
}

const sys = (job: string) => ({ request_id: `req_reference_${job}`, job: `reference.${job}` });

function readJson<T>(file: string): T {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch (e) {
    throw new ReferenceContentError(`${path.basename(file)} is not valid JSON (${e instanceof Error ? e.name : 'error'})`);
  }
}

function filesOf(dir: string, re: RegExp): string[] {
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => re.test(f)).sort().map((f) => path.join(dir, f)) : [];
}

/** Inserts the missing benchmark versions and shock periods of content/reference (app_system, idempotent). */
export async function loadReferenceContent(db: Db, o: { rootDir: string; plane: string; ids: { uuid(): Uuid }; clock: PlatformClock }):
  Promise<{ benchmarks: number; shocks: number }> {
  const dir = path.join(o.rootDir, 'content', 'reference');
  const slug = o.plane.toLowerCase();
  const benches = filesOf(dir, new RegExp(`^benchmarks\\.${slug}\\..+\\.json$`)).map((f) => readJson<BenchmarkFile>(f));
  const shocks = filesOf(dir, new RegExp(`^shock-periods\\.${slug}\\.json$`)).map((f) => readJson<ShockFile>(f));
  for (const b of benches) {
    if (!/^[a-z0-9-]{3,40}$/.test(b.version) || !isIsoDate(b.effective_from) || !Array.isArray(b.rows) || b.rows.length === 0) {
      throw new ReferenceContentError(`benchmarks file ${b.version} is malformed`);
    }
  }
  for (const s of shocks) for (const p of s.periods) {
    if (!isIsoDate(p.start_date) || !isIsoDate(p.end_date) || Object.values(p.params).some((v) => !Number.isSafeInteger(v))) {
      throw new ReferenceContentError(`shock period ${p.code} is malformed (integer params only)`);
    }
  }
  return db.withRole('app_system', sys('load'), async (tx) => {
    let nb = 0;
    let ns = 0;
    for (const b of benches) {
      const have = await tx.maybeOne(sql`SELECT 1 AS x FROM benchmarks WHERE version = ${b.version} LIMIT 1`);
      if (have) continue;
      for (const r of b.rows) {
        await tx.execute(sql`INSERT INTO benchmarks (id, version, category, hh_min, hh_max, p10_centavos, p50_centavos, p90_centavos, source_label, effective_from)
          VALUES (${o.ids.uuid()}, ${b.version}, ${r.category}, ${r.hh_min}, ${r.hh_max}, ${r.p10_centavos}, ${r.p50_centavos}, ${r.p90_centavos},
            ${b.source_label}, ${b.effective_from}::date)`);
        nb++;
      }
    }
    for (const s of shocks) for (const p of s.periods) {
      const r = await tx.execute(sql`INSERT INTO shock_periods (id, code, name_es, kind, region, start_date, end_date, params, source_label, approved_ref, created_at)
        VALUES (${o.ids.uuid()}, ${p.code}, ${p.name_es}, ${p.kind}, ${p.region}, ${p.start_date}::date, ${p.end_date}::date, ${p.params}::jsonb,
          ${p.source_label}, ${p.approved_ref}, ${o.clock.now()}) ON CONFLICT (code) DO NOTHING`);
      ns += r.rowCount;
    }
    return { benchmarks: nb, shocks: ns };
  });
}

interface GranteeRow { lender_id: LenderId; code: string; display_name: string; status: string; default_request: { required: OutboundScope[]; optional: OutboundScope[] }; webhook_enabled: boolean }
interface BranchRow { id: Uuid; lender_id: LenderId; code: string; name: string }
interface GremioRow { id: Uuid; code: string; name: string; market_name: string | null }
interface BenchDbRow { version: string; category: BenchmarkRow['category']; hh_min: number; hh_max: number; p10_centavos: number; p50_centavos: number; p90_centavos: number; effective_from: string }
interface ShockDbRow { code: string; name_es: string; kind: ShockKind; start_date: IsoDate; end_date: IsoDate; params: Record<string, number>; approved_ref: string | null }

export interface PlatformReferenceDataService extends ReferenceDataService {
  /** (Re)loads the cache from the plane and the holiday files. */
  load(): Promise<void>;
  /** Holidays of the loaded years (tests, /c/sistema). */
  holidays(): readonly IsoDate[];
  /** The newest benchmark version effective today. */
  currentBenchmarkVersion(): string | null;
}

export function createReferenceDataService(d: { db: Db; rootDir: string; clock: PlatformClock; log?: Logger }): PlatformReferenceDataService {
  let grantees = new Map<string, GranteeRef>();
  let byCode = new Map<string, GranteeRef>();
  let branches = new Map<string, { id: Uuid; lenderId: LenderId; code: string; name: string }>();
  let gremios = new Map<string, { id: Uuid; code: string; name: string; marketName: string }>();
  let benches: (BenchmarkRow & { effectiveFrom: string })[] = [];
  let shocks: ShockPeriod[] = [];
  let holidaySet = new Set<string>();

  const notFound = (): never => { throw new AppError('not_found', 404, 'err.not_found'); };

  function isBusinessDay(day: IsoDate): boolean {
    const wd = new Date(`${day}T12:00:00.000Z`).getUTCDay();
    return wd !== 0 && wd !== 6 && !holidaySet.has(day);
  }

  const service: PlatformReferenceDataService = {
    async load() {
      const rows = await d.db.withRole('app_system', sys('cache'), async (tx: Tx) => ({
        g: await tx.query<GranteeRow>(sql`SELECT lender_id, code, display_name, status, default_request, webhook_enabled FROM grantees`),
        b: await tx.query<BranchRow>(sql`SELECT id, lender_id, code, name FROM grantee_branches`),
        r: await tx.query<GremioRow>(sql`SELECT id, code, name, market_name FROM gremios`),
        bm: await tx.query<BenchDbRow>(sql`SELECT version, category, hh_min, hh_max, p10_centavos, p50_centavos, p90_centavos, effective_from::text AS effective_from
          FROM benchmarks ORDER BY version, category, hh_min`),
        s: await tx.query<ShockDbRow>(sql`SELECT code, name_es, kind, start_date, end_date, params, approved_ref FROM shock_periods ORDER BY start_date, code`),
      }));
      const g = rows.g.map((r): GranteeRef => ({ lenderId: r.lender_id, code: r.code, displayName: r.display_name,
        defaultRequest: { required: r.default_request.required ?? [], optional: r.default_request.optional ?? [] }, webhookEnabled: r.webhook_enabled }));
      grantees = new Map(g.map((x) => [x.lenderId, x]));
      byCode = new Map(g.map((x) => [x.code, x]));
      branches = new Map(rows.b.map((b) => [b.id, { id: b.id, lenderId: b.lender_id, code: b.code, name: b.name }]));
      gremios = new Map(rows.r.map((x) => [x.id, { id: x.id, code: x.code, name: x.name, marketName: x.market_name ?? '' }]));
      benches = rows.bm.map((r) => ({ version: r.version, category: r.category, hhMin: r.hh_min, hhMax: r.hh_max, p10Centavos: r.p10_centavos,
        p50Centavos: r.p50_centavos, p90Centavos: r.p90_centavos, effectiveFrom: r.effective_from }));
      shocks = rows.s.map((r) => ({ code: r.code, nameEs: r.name_es, kind: r.kind, startDate: r.start_date, endDate: r.end_date, params: r.params, approvedRef: r.approved_ref }));
      const hs = new Set<string>();
      for (const f of filesOf(path.join(d.rootDir, 'content', 'reference'), /^holidays\..+\.json$/)) {
        const h = readJson<HolidayFile>(f);
        for (const x of h.holidays) { if (!isIsoDate(x.date)) throw new ReferenceContentError(`holiday ${x.date} is not a date`); hs.add(x.date); }
      }
      holidaySet = hs;
    },
    grantee: (lenderId) => grantees.get(lenderId) ?? notFound(),
    granteeByCode: (code) => byCode.get(code) ?? notFound(),
    branch: (id) => branches.get(id) ?? notFound(),
    gremio: (id) => gremios.get(id) ?? notFound(),
    benchmarks(version) {
      const v = version ?? service.currentBenchmarkVersion();
      return benches.filter((b) => b.version === v).map(({ effectiveFrom: _e, ...b }) => b);
    },
    currentBenchmarkVersion() {
      const today = laPazDate(d.clock.now());
      const live = [...new Set(benches.filter((b) => b.effectiveFrom <= today).map((b) => b.version))].sort();
      return live[live.length - 1] ?? null;
    },
    shockPeriods: () => shocks,
    shockFor(month: YearMonth) {
      const first = `${month}-01`;
      const [y, m] = month.split('-').map(Number) as [number, number];
      const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      return shocks.find((s) => s.startDate <= last && s.endDate >= first) ?? null;
    },
    isBusinessDay,
    addBusinessDays(from, n) {
      if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('addBusinessDays: n must be a non-negative integer');
      let day = laPazDate(from);
      let left = n;
      while (left > 0) {
        day = laPazDate(new Date(laPazStartOfDay(day).getTime() + 36 * 3_600_000));
        if (isBusinessDay(day)) left--;
      }
      // same La Paz wall time on the target day
      return new Date(laPazStartOfDay(day).getTime() + (from.getTime() - laPazStartOfDay(laPazDate(from)).getTime()));
    },
    holidays: () => [...holidaySet].sort() as IsoDate[],
  };
  return service;
}
