// Resumable uploads (§10.8, tus-inspired) + UploadService (§20.2). Foundation routes on the web listener (guard
// borrower, CSRF header `X-CSRF-Token` from JS):
//   POST  /s/subidas                 {purpose, size, type} → 201 {id, chunkSize: 131072, offset: 0}
//   PATCH /s/subidas/:id             Upload-Offset: n, body ≤ 128 KB → 204 Upload-Offset: n+len (wrong offset → 409 + current)
//   HEAD  /s/subidas/:id             → Upload-Offset (resume after a drop or a reload)
//   POST  /s/subidas/:id/completar   → assemble, size check, magic-byte sniff, SHA-256 → {id, sha256}
//   POST  /s/subidas/directa         multipart (no-JS fallback, same limits) → 303 to `next?subida=<id>` (or JSON)
// Storage: each chunk is AES-256-GCM under a per-upload DEK (sealed with the borrower DEK in
// upload_sessions.upload_dek_wrapped, so shredding the borrower key kills it), chunk index + offset in the AAD, in the
// lifecycle bucket uploads-staging (24 h). The owning module then consumes the upload: readAssembled() (outside any
// transaction) re-checks the SHA-256 and the sniffed type; markConsumed(tx) in the module's own transaction.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { AppError, IntegrityError } from '../../contracts/errors.ts';
import type { AppEnv, BorrowerCtx } from '../../contracts/http.ts';
import type { RouteBuilder } from '../../contracts/module.ts';
import type { AuditService, Logger, PlaneHandle, Tx, UploadService } from '../../contracts/platform.ts';
import type { BorrowerId, UploadId, Uuid } from '../../contracts/primitives.ts';
import { ROUTES } from '../../contracts/routes.ts';
import type { UploadPurpose } from '../../contracts/vocab.ts';
import type { PlatformClock } from '../clock/index.ts';
import type { PlatformFieldCrypto } from '../crypto/field.ts';
import { sha256, sha256Hex } from '../crypto/hash.ts';
import { sql } from '../db/sql.ts';
import { validated } from '../http/context.ts';
import { rateTake, RateLimitedError } from '../security/rateLimit.ts';
import { v } from '../validation/index.ts';
import { CHUNK_SIZE, UPLOAD_LIMITS, UPLOAD_PURPOSES, checkUpload, sniff, type SniffedType } from './sniff.ts';

export const UPLOAD_TTL_MS = 24 * 3_600_000;
export const MAX_OPEN_UPLOADS = 3;
export const UPLOAD_SESSIONS_PER_DAY = 30;
const MAX_FILE = 5 * 1024 * 1024;
const TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;

export class UploadError extends AppError {
  constructor(code: 'upload.too_large' | 'upload.bad_type' | 'upload.offset_mismatch' | 'upload.expired' | 'upload.limit_reached', status: number) {
    super(code, status, `err.${code}`);
    this.name = 'UploadError';
  }
}

interface SessionRow {
  id: UploadId; borrower_id: BorrowerId; purpose: UploadPurpose; declared_size: number; declared_type: SniffedType; received_bytes: number;
  chunk_count: number; staging_prefix: string; upload_dek_wrapped: Buffer | null; status: 'open' | 'complete' | 'consumed' | 'expired';
  sha256: Buffer | null; sniffed_type: SniffedType | null; expires_at: Date;
}
const COLS = sql`id, borrower_id, purpose, declared_size, declared_type, received_bytes, chunk_count, staging_prefix, upload_dek_wrapped, status, sha256,
  sniffed_type, expires_at`;

export interface UploadsDeps {
  plane: () => PlaneHandle;
  crypto: PlatformFieldCrypto;
  clock: PlatformClock;
  ids: { uuid(): Uuid };
  audit: AuditService;
  log?: Logger;
}

export interface PlatformUploadService extends UploadService {
  /** Creates a session for a borrower (route handler and tests). */
  create(b: BorrowerCtx, input: { purpose: UploadPurpose; size: number; type: string }): Promise<{ id: UploadId; chunkSize: number; offset: number }>;
  append(b: BorrowerCtx, id: UploadId, offset: number, chunk: Uint8Array): Promise<{ offset: number } | { mismatch: number }>;
  offset(b: BorrowerCtx, id: UploadId): Promise<number>;
  complete(b: BorrowerCtx, id: UploadId): Promise<{ id: UploadId; sha256: string; sniffedType: SniffedType }>;
}

const dekRef = (id: UploadId, borrowerId: BorrowerId) => ({ table: 'upload_sessions', column: 'upload_dek_wrapped', rowId: id, owner: { borrowerId } });
const chunkKey = (prefix: string, i: number): string => `${prefix}/${String(i).padStart(5, '0')}`;
const aadOf = (plane: string, id: string, index: number, offset: number, len: number): Buffer => Buffer.from(`pa1chunk|${plane}|${id}|${index}|${offset}|${len}`, 'utf8');

function sealChunk(dek: Buffer, aad: Buffer, plain: Uint8Array): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', dek, iv);
  c.setAAD(aad);
  return Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]);
}

function openChunk(dek: Buffer, aad: Buffer, sealed: Uint8Array): Buffer {
  const b = Buffer.from(sealed);
  if (b.length < 28) throw new IntegrityError('uploads-staging');
  const dc = createDecipheriv('aes-256-gcm', dek, b.subarray(0, 12));
  dc.setAAD(aad);
  dc.setAuthTag(b.subarray(b.length - 16));
  try { return Buffer.concat([dc.update(b.subarray(12, b.length - 16)), dc.final()]); } catch { throw new IntegrityError('uploads-staging'); }
}

export function createUploads(d: UploadsDeps): { service: PlatformUploadService; registerRoutes(r: RouteBuilder): void } {
  const now = () => d.clock.now();

  async function load(tx: Tx, id: UploadId, lock = false): Promise<SessionRow> {
    const row = lock
      ? await tx.maybeOne<SessionRow>(sql`SELECT ${COLS} FROM upload_sessions WHERE id = ${id} FOR UPDATE`)
      : await tx.maybeOne<SessionRow>(sql`SELECT ${COLS} FROM upload_sessions WHERE id = ${id}`);
    if (!row) throw new AppError('not_found', 404, 'err.not_found');
    return row;
  }

  /** Reads and decrypts every chunk (outside transactions). */
  async function assemble(row: SessionRow, dek: Buffer): Promise<Buffer> {
    const plane = d.plane();
    const parts: Buffer[] = [];
    let offset = 0;
    for (let i = 0; i < row.chunk_count; i++) {
      const o = await plane.objects.get('uploads-staging', chunkKey(row.staging_prefix, i));
      const plain = openChunk(dek, aadOf(plane.id, row.id, i, offset, o.ciphertext.length - 28), o.ciphertext);
      if (sha256Hex(plain) !== o.meta.sha256Hex) throw new IntegrityError('uploads-staging');
      parts.push(plain);
      offset += plain.length;
    }
    return Buffer.concat(parts);
  }

  const service: PlatformUploadService = {
    async create(b, input) {
      const lim = UPLOAD_LIMITS[input.purpose];
      const max = lim.types[input.type as SniffedType];
      if (max === undefined) throw new UploadError('upload.bad_type', 415);
      if (input.size > max) throw new UploadError('upload.too_large', 413);
      const id = d.ids.uuid() as UploadId;
      const at = now();
      const dek = randomBytes(32);
      await d.plane().db.withRole('app_borrower', b.claims(), async (tx) => {
        const t = await rateTake(tx, `brw:upload:${b.borrowerId}`, UPLOAD_SESSIONS_PER_DAY, UPLOAD_SESSIONS_PER_DAY / 86_400);
        if (!t.allowed) throw new RateLimitedError(t.retryAfterS);
        const open = await tx.one<{ n: number }>(sql`SELECT count(*)::int AS n FROM upload_sessions WHERE borrower_id = ${b.borrowerId} AND status = 'open'
          AND expires_at > ${at}`);
        if (open.n >= MAX_OPEN_UPLOADS) throw new UploadError('upload.limit_reached', 429);
        const wrapped = await d.crypto.seal(tx, dekRef(id, b.borrowerId), dek);
        await tx.execute(sql`INSERT INTO upload_sessions (id, borrower_id, purpose, declared_size, declared_type, received_bytes, chunk_count, staging_prefix,
            upload_dek_wrapped, status, created_at, expires_at)
          VALUES (${id}, ${b.borrowerId}, ${input.purpose}, ${input.size}, ${input.type}, 0, 0, ${`${b.borrowerId}/${id}`}, ${wrapped}, 'open', ${at},
            ${new Date(at.getTime() + UPLOAD_TTL_MS)})`);
      });
      dek.fill(0);
      return { id, chunkSize: CHUNK_SIZE, offset: 0 };
    },

    async append(b, id, offset, chunk) {
      if (chunk.length === 0 || chunk.length > CHUNK_SIZE) throw new UploadError('upload.too_large', 413);
      const plane = d.plane();
      const pre = await plane.db.withRole('app_borrower', b.claims(), async (tx) => {
        const row = await load(tx, id, true);
        if (row.borrower_id !== b.borrowerId) throw new AppError('not_found', 404, 'err.not_found');
        if (row.status !== 'open' || row.expires_at <= now()) throw new UploadError('upload.expired', 410);
        if (offset !== row.received_bytes) return { mismatch: row.received_bytes } as const;
        if (row.received_bytes + chunk.length > row.declared_size) throw new UploadError('upload.too_large', 413);
        const dek = await d.crypto.open<Buffer>(tx, dekRef(id, b.borrowerId), row.upload_dek_wrapped as Buffer);
        return { row, dek } as const;
      });
      if ('mismatch' in pre) return { mismatch: pre.mismatch as number };
      const { row, dek } = pre;
      const key = chunkKey(row.staging_prefix, row.chunk_count);
      const sealed = sealChunk(dek, aadOf(plane.id, id, row.chunk_count, offset, chunk.length), chunk);
      dek.fill(0);
      if (await plane.objects.exists('uploads-staging', key)) await plane.objects.delete('uploads-staging', key);   // a retried chunk
      await plane.objects.put('uploads-staging', key, sealed, { sha256Hex: sha256Hex(chunk), contentType: 'application/octet-stream' });
      const n = await plane.db.withRole('app_borrower', b.claims(), (tx) => tx.execute(sql`UPDATE upload_sessions
        SET received_bytes = received_bytes + ${chunk.length}, chunk_count = chunk_count + 1
        WHERE id = ${id} AND status = 'open' AND received_bytes = ${offset} AND chunk_count = ${row.chunk_count}`));
      if (n.rowCount !== 1) {
        const cur = await service.offset(b, id);
        return { mismatch: cur };
      }
      return { offset: offset + chunk.length };
    },

    async offset(b, id) {
      return d.plane().db.withRole('app_borrower', b.claims(), async (tx) => {
        const row = await load(tx, id);
        if (row.borrower_id !== b.borrowerId) throw new AppError('not_found', 404, 'err.not_found');
        return row.received_bytes;
      });
    },

    async complete(b, id) {
      const plane = d.plane();
      const { row, dek } = await plane.db.withRole('app_borrower', b.claims(), async (tx) => {
        const r = await load(tx, id);
        if (r.borrower_id !== b.borrowerId) throw new AppError('not_found', 404, 'err.not_found');
        if (r.status === 'complete' && r.sha256 && r.sniffed_type) return { row: r, dek: null };
        if (r.status !== 'open' || r.expires_at <= now()) throw new UploadError('upload.expired', 410);
        if (r.received_bytes !== r.declared_size) throw new UploadError('upload.offset_mismatch', 409);
        return { row: r, dek: await d.crypto.open<Buffer>(tx, dekRef(id, b.borrowerId), r.upload_dek_wrapped as Buffer) };
      });
      if (!dek) return { id, sha256: (row.sha256 as Buffer).toString('hex'), sniffedType: row.sniffed_type as SniffedType };
      const bytes = await assemble(row, dek);
      dek.fill(0);
      if (bytes.length !== row.declared_size) throw new UploadError('upload.offset_mismatch', 409);
      const check = checkUpload(row.purpose, row.declared_type, bytes);
      if (!check.ok) {
        await plane.db.withRole('app_borrower', b.claims(), (tx) => tx.execute(sql`UPDATE upload_sessions SET status = 'expired' WHERE id = ${id} AND status = 'open'`));
        throw new UploadError(check.reason === 'too_large' ? 'upload.too_large' : 'upload.bad_type', check.reason === 'too_large' ? 413 : 415);
      }
      const digest = sha256(bytes);
      await plane.db.withRole('app_borrower', b.claims(), async (tx) => {
        const n = await tx.execute(sql`UPDATE upload_sessions SET status = 'complete', sha256 = ${digest}, sniffed_type = ${check.sniffed.type}, completed_at = ${now()}
          WHERE id = ${id} AND status = 'open'`);
        if (n.rowCount !== 1) throw new AppError('conflict', 409, 'err.conflict');
        await d.audit.append(tx, { action: 'upload.completed', outcome: 'success', actor: { type: 'borrower', id: b.borrowerId }, subjectBorrowerId: b.borrowerId,
          resource: { type: 'upload_session', id }, details: { purpose: row.purpose, size: bytes.length, sniffed_type: check.sniffed.type.replace('/', '_') } });
      });
      return { id, sha256: digest.toString('hex'), sniffedType: check.sniffed.type };
    },

    async readAssembled(uploadId, owner) {
      const claims = { request_id: `req_upload_read_${uploadId}`, job: 'uploads.read_assembled' };
      const { row, dek } = await d.plane().db.withRole('app_system', claims, async (tx) => {
        const r = await load(tx, uploadId);
        if (r.borrower_id !== owner || r.status !== 'complete' || !r.sha256 || !r.sniffed_type) throw new AppError('not_found', 404, 'err.not_found');
        return { row: r, dek: await d.crypto.open<Buffer>(tx, dekRef(uploadId, owner), r.upload_dek_wrapped as Buffer) };
      });
      const bytes = await assemble(row, dek);
      dek.fill(0);
      if (!sha256(bytes).equals(row.sha256 as Buffer)) throw new IntegrityError('uploads-staging');
      const check = checkUpload(row.purpose, row.declared_type, bytes);
      if (!check.ok || check.sniffed.type !== row.sniffed_type) throw new IntegrityError('uploads-staging');
      return { bytes: new Uint8Array(bytes), sha256Hex: (row.sha256 as Buffer).toString('hex'), sniffedType: row.sniffed_type, size: bytes.length, purpose: row.purpose };
    },

    async markConsumed(tx, uploadId) {
      const r = await tx.maybeOne<{ staging_prefix: string; chunk_count: number }>(sql`UPDATE upload_sessions SET status = 'consumed', consumed_at = ${now()}
        WHERE id = ${uploadId} AND status = 'complete' RETURNING staging_prefix, chunk_count`);
      if (!r) throw new AppError('conflict', 409, 'err.conflict');
      const plane = d.plane();
      tx.afterCommit(() => {
        void (async () => {
          for (let i = 0; i < r.chunk_count; i++) await plane.objects.delete('uploads-staging', chunkKey(r.staging_prefix, i)).catch(() => {});
        })();
      });
    },
  };

  const borrowerOf = (c: Context<AppEnv>): BorrowerCtx => {
    const b = c.var.borrower;
    if (!b) throw new AppError('auth.required', 401, 'err.auth.required');
    return b;
  };
  const createSchema = v.object({ purpose: v.enumOf(UPLOAD_PURPOSES), size: v.int({ min: 1, max: MAX_FILE }), type: v.enumOf(TYPES) });
  const idSchema = v.object({ id: v.uuid() });

  function registerRoutes(r: RouteBuilder): void {
    r.post(ROUTES.web.uploads, { guard: 'borrower', schema: { body: createSchema } }, async (c) => {
      const body = validated<{ purpose: UploadPurpose; size: number; type: string }>(c).body;
      return c.json(await service.create(borrowerOf(c), body), 201);
    });
    r.patch(ROUTES.web.upload, { guard: 'borrower', schema: { params: idSchema }, bodyLimitBytes: CHUNK_SIZE }, async (c) => {
      const id = validated(c).params.id as UploadId;
      const raw = c.req.header('upload-offset') ?? '';
      if (!/^\d{1,9}$/.test(raw)) throw new AppError('validation.failed', 400, 'err.validation.failed');
      const chunk = new Uint8Array(await c.req.arrayBuffer());
      const res = await service.append(borrowerOf(c), id, Number(raw), chunk);
      if ('mismatch' in res) return c.json({ error: 'upload.offset_mismatch', offset: res.mismatch }, 409, { 'Upload-Offset': String(res.mismatch) });
      return c.body(null, 204, { 'Upload-Offset': String(res.offset) });
    });
    // HEAD /s/subidas/:id: Hono answers HEAD with the GET handler minus the body, so the offset is served on GET.
    r.get(ROUTES.web.upload, { guard: 'borrower', schema: { params: idSchema } }, async (c) => {
      const off = await service.offset(borrowerOf(c), validated(c).params.id as UploadId);
      return c.json({ offset: off }, 200, { 'Upload-Offset': String(off) });
    });
    r.post(ROUTES.web.uploadComplete, { guard: 'borrower', schema: { params: idSchema } }, async (c) => {
      const res = await service.complete(borrowerOf(c), validated(c).params.id as UploadId);
      return c.json({ id: res.id, sha256: res.sha256 });
    });
    r.post(ROUTES.web.uploadDirect, { guard: 'borrower', bodyLimitBytes: MAX_FILE + 64 * 1024 }, async (c) => {
      const b = borrowerOf(c);
      const form = (validated<Record<string, unknown>>(c).body ?? {}) as Record<string, unknown>;
      const purpose = v.enumOf(UPLOAD_PURPOSES).parse(form.proposito ?? form.purpose);
      const next = form.next === undefined || form.next === '' ? null : v.relativePath(/^\/s\/[A-Za-z0-9/_-]*$/).parse(form.next);
      const file = form.archivo ?? form.file;
      if (!(file instanceof File) || file.size === 0) throw new AppError('validation.failed', 400, 'err.validation.failed');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const type = checkUpload(purpose, (file.type || 'application/octet-stream') as SniffedType, bytes);
      const sniffed = type.ok ? type.sniffed.type : sniff(bytes)?.type ?? 'application/octet-stream';
      const s = await service.create(b, { purpose, size: bytes.length, type: sniffed });
      for (let off = 0; off < bytes.length; off += CHUNK_SIZE) {
        const r2 = await service.append(b, s.id, off, bytes.subarray(off, Math.min(bytes.length, off + CHUNK_SIZE)));
        if ('mismatch' in r2) throw new UploadError('upload.offset_mismatch', 409);
      }
      const done = await service.complete(b, s.id);
      if ((c.req.header('accept') ?? '').includes('application/json')) return c.json({ id: done.id, sha256: done.sha256 }, 201);
      return c.redirect(`${next ?? '/s/inicio'}?subida=${done.id}`, 303);
    });
  }

  return { service, registerRoutes };
}
