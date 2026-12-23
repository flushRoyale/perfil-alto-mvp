// LegalTextService (§20.2, §3.6 step 4, AS8): legal and consent texts live in content/legal/<kind-folder>/<version>.es.md
// (folders: consent-loan-evaluation, consent-repayment-reporting, consent-rebuild-referral, auth-bancoa-pull, terms,
// privacy, data-rights; owned by consent and selfservice). Front matter (between `---` lines, `key: value`):
// version, effective_from (YYYY-MM-DD, La Paz) , title, change_summary, approved_ref (null until counsel approves),
// optional summary (JSON), audio_es_ref, audio_ay_ref. Boot inserts every missing (kind, version) into the append-only
// legal_text_versions as app_system; a version whose body changed after it was loaded is a boot error (publish a new
// version instead). Lookups are synchronous from the cache.
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../../contracts/errors.ts';
import type { Db, LegalTextService, LegalTextVersion } from '../../contracts/platform.ts';
import type { Uuid } from '../../contracts/primitives.ts';
import type { LegalTextKind } from '../../contracts/vocab.ts';
import { isIsoDate, laPazStartOfDay, type PlatformClock } from '../clock/index.ts';
import { sha256, sha256Hex } from '../crypto/hash.ts';
import { sql } from '../db/sql.ts';

export const LEGAL_KINDS: readonly LegalTextKind[] = ['terms', 'privacy', 'data_rights', 'consent_loan_evaluation', 'consent_repayment_reporting',
  'consent_rebuild_referral', 'auth_bancoa_pull'];
export const legalFolderOf = (k: LegalTextKind): string => k.replace(/_/g, '-');

export class LegalContentError extends Error {
  constructor(message: string) { super(message); this.name = 'LegalContentError'; }
}

export interface LegalFile {
  kind: LegalTextKind; version: string; title: string; effectiveFrom: Date; changeSummary: string; approvedRef: string | null;
  summary: unknown; audioEsRef: string | null; audioAyRef: string | null; bodyMd: string; file: string;
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
export const compareSemver = (a: string, b: string): number => {
  const x = SEMVER.exec(a)?.slice(1).map(Number) ?? [0, 0, 0];
  const y = SEMVER.exec(b)?.slice(1).map(Number) ?? [0, 0, 0];
  for (let i = 0; i < 3; i++) if ((x[i] as number) !== (y[i] as number)) return (x[i] as number) - (y[i] as number);
  return 0;
};

/** Parses one `<version>.es.md` file (front matter + Markdown body). */
export function parseLegalFile(kind: LegalTextKind, file: string, text: string): LegalFile {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text.replace(/\r\n/g, '\n'));
  if (!m) throw new LegalContentError(`${file}: missing front matter`);
  const meta: Record<string, string> = {};
  for (const line of (m[1] as string).split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const i = line.indexOf(':');
    if (i < 1) throw new LegalContentError(`${file}: bad front-matter line`);
    meta[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^"(.*)"$/, '$1');
  }
  const nul = (v: string | undefined): string | null => (v === undefined || v === '' || v === 'null' || v === '~' ? null : v);
  const version = meta.version ?? '';
  if (!SEMVER.test(version)) throw new LegalContentError(`${file}: version must be MAJOR.MINOR.PATCH`);
  if (path.basename(file) !== `${version}.es.md`) throw new LegalContentError(`${file}: the file name must be <version>.es.md`);
  const eff = meta.effective_from ?? '';
  const effectiveFrom = isIsoDate(eff) ? laPazStartOfDay(eff) : new Date(eff);
  if (!Number.isFinite(effectiveFrom.getTime())) throw new LegalContentError(`${file}: effective_from must be YYYY-MM-DD`);
  const title = meta.title ?? '';
  if (!title) throw new LegalContentError(`${file}: title is required`);
  let summary: unknown = {};
  const rawSummary = nul(meta.summary);
  if (rawSummary) {
    try { summary = JSON.parse(rawSummary); } catch { throw new LegalContentError(`${file}: summary must be JSON`); }
  }
  const bodyMd = (m[2] as string).trim() + '\n';
  return { kind, version, title, effectiveFrom, changeSummary: meta.change_summary ?? '', approvedRef: nul(meta.approved_ref), summary,
    audioEsRef: nul(meta.audio_es_ref), audioAyRef: nul(meta.audio_ay_ref), bodyMd, file };
}

/** Every legal file under content/legal (sorted by kind, then version). */
export function readLegalFiles(rootDir: string): LegalFile[] {
  const out: LegalFile[] = [];
  for (const kind of LEGAL_KINDS) {
    const dir = path.join(rootDir, 'content', 'legal', legalFolderOf(kind));
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.es.md')).sort()) {
      const file = path.join(dir, f);
      out.push(parseLegalFile(kind, file, fs.readFileSync(file, 'utf8')));
    }
  }
  return out.sort((a, b) => (a.kind === b.kind ? compareSemver(a.version, b.version) : a.kind < b.kind ? -1 : 1));
}

interface Row {
  id: Uuid; kind: LegalTextKind; version: string; title: string; summary_json: unknown; body_md: string; body_sha256: Buffer;
  audio_es_ref: string | null; audio_ay_ref: string | null; effective_from: Date; change_summary: string | null; approved_ref: string | null;
}

export interface PlatformLegalTextService extends LegalTextService {
  /** Loads content/legal into the plane (missing versions only) and refreshes the cache. */
  load(): Promise<{ inserted: number }>;
  /** Kinds without any version, and current versions without approved_ref (pilot boot refusal, AS8). */
  problemsForPilot(): string[];
  all(): readonly LegalTextVersion[];
}

export function createLegalTextService(d: { db: Db; rootDir: string; clock: PlatformClock; ids: { uuid(): Uuid } }): PlatformLegalTextService {
  let versions: LegalTextVersion[] = [];
  const toView = (r: Row): LegalTextVersion => ({
    id: r.id, kind: r.kind, version: r.version, title: r.title, summary: r.summary_json, bodyMd: r.body_md, bodySha256Hex: r.body_sha256.toString('hex'),
    audioEsRef: r.audio_es_ref, audioAyRef: r.audio_ay_ref, effectiveFrom: r.effective_from, changeSummary: r.change_summary ?? '', approvedRef: r.approved_ref,
  });
  const ofKind = (k: LegalTextKind): LegalTextVersion[] => versions.filter((v) => v.kind === k).sort((a, b) => compareSemver(b.version, a.version));

  const service: PlatformLegalTextService = {
    async load() {
      const files = readLegalFiles(d.rootDir);
      const claims = { request_id: 'req_legal_load', job: 'legal.load' };
      const inserted = await d.db.withRole('app_system', claims, async (tx) => {
        let n = 0;
        for (const f of files) {
          const have = await tx.maybeOne<{ body_sha256: Buffer }>(sql`SELECT body_sha256 FROM legal_text_versions WHERE kind = ${f.kind} AND version = ${f.version}`);
          if (have) {
            if (have.body_sha256.toString('hex') !== sha256Hex(f.bodyMd)) {
              throw new LegalContentError(`${f.kind} ${f.version} changed after it was published (${path.relative(d.rootDir, f.file)}); publish a new version`);
            }
            continue;
          }
          await tx.execute(sql`INSERT INTO legal_text_versions (id, kind, version, locale, title, summary_json, body_md, body_sha256, audio_es_ref, audio_ay_ref,
              effective_from, change_summary, approved_ref, created_at)
            VALUES (${d.ids.uuid()}, ${f.kind}, ${f.version}, 'es-BO', ${f.title}, ${JSON.stringify(f.summary)}::jsonb, ${f.bodyMd}, ${sha256(f.bodyMd)},
              ${f.audioEsRef}, ${f.audioAyRef}, ${f.effectiveFrom}, ${f.changeSummary}, ${f.approvedRef}, ${d.clock.now()})`);
          n++;
        }
        return n;
      });
      const rows = await d.db.withRole('app_system', claims, (tx) => tx.query<Row>(sql`SELECT id, kind, version, title, summary_json, body_md, body_sha256,
        audio_es_ref, audio_ay_ref, effective_from, change_summary, approved_ref FROM legal_text_versions`));
      versions = rows.map(toView);
      return { inserted };
    },
    current(kind) {
      const now = d.clock.now().getTime();
      const v = ofKind(kind).find((x) => x.effectiveFrom.getTime() <= now);
      if (!v) throw new AppError('not_found', 404, 'err.not_found', { legal_kind: kind });
      return v;
    },
    get: (kind, version) => versions.find((v) => v.kind === kind && v.version === version) ?? null,
    history: (kind) => ofKind(kind),
    all: () => versions,
    problemsForPilot() {
      const p: string[] = [];
      for (const k of LEGAL_KINDS) {
        let cur: LegalTextVersion | null = null;
        try { cur = service.current(k); } catch { p.push(`legal text ${k}: no published version`); continue; }
        if (!cur.approvedRef) p.push(`legal text ${k} ${cur.version} is not approved (approved_ref is null, AS8)`);
      }
      return p;
    },
  };
  return service;
}
