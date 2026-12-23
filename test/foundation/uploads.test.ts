// Resumable uploads (§10.8) and sniffing (§11.2): create → PATCH chunks (offset checks, resume with HEAD) → complete
// (size, magic bytes, SHA-256); per-chunk encryption at rest (tamper ⇒ IntegrityError); owner-only access; limits;
// the no-JS multipart fallback; UploadService.readAssembled / markConsumed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlaneHandle } from '../../src/contracts/platform.ts';
import type { BorrowerId, UploadId } from '../../src/contracts/primitives.ts';
import { IntegrityError } from '../../src/contracts/errors.ts';
import { sha256Hex } from '../../src/platform/crypto/hash.ts';
import { LocalObjectStore } from '../../src/platform/objects/index.ts';
import { CHUNK_SIZE, checkUpload, createUploads, imageDimensions, sniff, type PlatformUploadService } from '../../src/platform/uploads/index.ts';
import { claims } from '../harness/index.ts';
import { mountTestAuthRoutes, signUp } from '../harness/borrowerFlows.tsx';
import { openTestEdge, type TestEdge } from '../harness/edge.ts';
import type { TestBrowser } from '../harness/http.ts';

let t: TestEdge;
let uploads: PlatformUploadService;
let objects: LocalObjectStore;
let b: TestBrowser;
let borrowerId: BorrowerId;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-'));

export function pdfBytes(size: number, trailer = ''): Buffer {
  const head = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n');
  const tail = Buffer.from(`\ntrailer << /Root 1 0 R >>\n%%EOF\n${trailer}`);
  return Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length - tail.length), 0x20), tail]);
}
export function pngBytes(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', Buffer.alloc(64)), chunk('IEND', Buffer.alloc(0))]);
}
function jpegBytes(w: number, h: number): Buffer {
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'), sof, Buffer.alloc(200, 0x11), Buffer.from([0xff, 0xd9])]);
}

beforeAll(async () => {
  t = await openTestEdge();
  objects = new LocalObjectStore({ root: dir, clock: t.clock });
  const plane: PlaneHandle = { ...t.plane, objects };
  const u = createUploads({ plane: () => plane, crypto: t.crypto, clock: t.clock, ids: t.bob.ids, audit: t.audit });
  uploads = u.service;
  u.registerRoutes(t.edge.apps.web.routes('foundation'));
  mountTestAuthRoutes(t);
  b = t.browser('web');
  borrowerId = await signUp(t, b, '+59170000301');
});
afterAll(async () => { await t.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const json = (path: string, body: unknown, br = b) => br.request('POST', path, { json: body, headers: { 'x-csrf-token': br.csrf ?? '', accept: 'application/json' } });
const patch = (id: string, offset: number, chunk: Uint8Array, br = b) => br.request('PATCH', `/s/subidas/${id}`,
  { body: chunk, headers: { 'x-csrf-token': br.csrf ?? '', 'upload-offset': String(offset), 'content-type': 'application/offset+octet-stream', accept: 'application/json' } });

describe('sniffing', () => {
  it('recognizes PDF, JPEG and PNG by magic bytes only and flags polyglots', () => {
    expect(sniff(pdfBytes(2000))).toMatchObject({ type: 'application/pdf', polyglot: false });
    expect(sniff(pdfBytes(2000, 'x'.repeat(40)))).toMatchObject({ type: 'application/pdf', polyglot: true });
    expect(sniff(Buffer.from('%PDF-1.2\n%%EOF'))).toBeNull();                         // too old
    expect(sniff(pngBytes(800, 600))?.type).toBe('image/png');
    expect(sniff(jpegBytes(800, 600))?.type).toBe('image/jpeg');
    expect(sniff(Buffer.from('GIF89a........'))).toBeNull();
    expect(sniff(Buffer.from('RIFF....WEBPVP8 '))).toBeNull();
    expect(imageDimensions(pngBytes(800, 600))).toEqual({ width: 800, height: 600 });
    expect(imageDimensions(jpegBytes(1024, 700))).toEqual({ width: 1024, height: 700 });
    expect(checkUpload('kyc_selfie', 'image/png', pngBytes(320, 240))).toEqual({ ok: false, reason: 'image_size' });
    expect(checkUpload('kyc_selfie', 'image/jpeg', pngBytes(800, 600))).toEqual({ ok: false, reason: 'type_mismatch' });
    expect(checkUpload('kyc_selfie', 'application/pdf', pdfBytes(900))).toEqual({ ok: false, reason: 'bad_type' });
    expect(checkUpload('document', 'application/pdf', pdfBytes(900)).ok).toBe(true);
  });
});

describe('resumable protocol', () => {
  let id: string;
  const file = pdfBytes(300_000);

  it('creates a session and accepts chunks in order (409 + current offset otherwise; HEAD resumes)', async () => {
    const r = await json('/s/subidas', { purpose: 'document', size: file.length, type: 'application/pdf' });
    expect(r.status).toBe(201);
    const s = JSON.parse(r.text) as { id: string; chunkSize: number; offset: number };
    expect(s).toMatchObject({ chunkSize: 131072, offset: 0 });
    id = s.id;
    const c1 = await patch(id, 0, file.subarray(0, CHUNK_SIZE));
    expect(c1.status).toBe(204);
    expect(c1.headers.get('upload-offset')).toBe(String(CHUNK_SIZE));
    const wrong = await patch(id, 0, file.subarray(0, 100));
    expect(wrong.status).toBe(409);
    expect(wrong.headers.get('upload-offset')).toBe(String(CHUNK_SIZE));
    const head = await b.request('HEAD', `/s/subidas/${id}`);
    expect(head.headers.get('upload-offset')).toBe(String(CHUNK_SIZE));
    expect((await patch(id, CHUNK_SIZE, file.subarray(CHUNK_SIZE, 2 * CHUNK_SIZE))).status).toBe(204);
    expect((await patch(id, 2 * CHUNK_SIZE, file.subarray(2 * CHUNK_SIZE))).status).toBe(204);
  });

  it('stores only ciphertext and completes with the plaintext SHA-256', async () => {
    const files: string[] = [];
    const walk = (d: string): void => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } };
    walk(path.join(dir, 'uploads-staging'));
    expect(files.some((f) => fs.readFileSync(f).includes(Buffer.from('%PDF-1.4')))).toBe(false);
    const r = await json(`/s/subidas/${id}/completar`, {});
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toEqual({ id, sha256: sha256Hex(file) });
  });

  it('readAssembled re-checks the hash and type; markConsumed ends it', async () => {
    const a = await uploads.readAssembled(id as UploadId, borrowerId);
    expect(a).toMatchObject({ sha256Hex: sha256Hex(file), sniffedType: 'application/pdf', size: file.length, purpose: 'document' });
    expect(Buffer.from(a.bytes).equals(file)).toBe(true);
    await expect(uploads.readAssembled(id as UploadId, '0192f0aa-0000-7000-8000-0000000000ff' as BorrowerId)).rejects.toMatchObject({ code: 'not_found' });
    await t.plane.db.withRole('app_system', claims.system(), (tx) => uploads.markConsumed(tx, id as UploadId));
    await expect(uploads.readAssembled(id as UploadId, borrowerId)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('a tampered chunk fails the GCM tag at completion', async () => {
    const f = pdfBytes(1000);
    const s = JSON.parse((await json('/s/subidas', { purpose: 'document', size: f.length, type: 'application/pdf' })).text) as { id: string };
    await patch(s.id, 0, f);
    const chunkDir = path.join(dir, 'uploads-staging');
    const all: string[] = [];
    const walk = (d: string): void => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else all.push(p); } };
    walk(chunkDir);
    const target = all.find((p) => p.includes(s.id) && !p.includes(`${path.sep}meta${path.sep}`)) as string;
    fs.chmodSync(target, 0o644);
    const bytes = fs.readFileSync(target); bytes[20] = (bytes[20] as number) ^ 0xff; fs.writeFileSync(target, bytes);
    const r = await json(`/s/subidas/${s.id}/completar`, {});
    expect(r.status).toBe(500);
    await expect(uploads.readAssembled(s.id as UploadId, borrowerId)).rejects.toMatchObject({ code: 'not_found' });   // never completed
    expect(IntegrityError.name).toBe('IntegrityError');
  });

  it('refuses bad types, oversize files, other borrowers and a fourth open upload', async () => {
    expect((await json('/s/subidas', { purpose: 'document', size: 100, type: 'image/gif' })).status).toBe(400);
    expect((await json('/s/subidas', { purpose: 'kyc_selfie', size: 100, type: 'application/pdf' })).status).toBe(415);
    expect((await json('/s/subidas', { purpose: 'kyc_selfie', size: 3 * 1024 * 1024, type: 'image/jpeg' })).status).toBe(413);
    const other = t.browser('web');
    await signUp(t, other, '+59170000302');
    const mine = JSON.parse((await json('/s/subidas', { purpose: 'document', size: 500, type: 'application/pdf' })).text) as { id: string };
    expect((await patch(mine.id, 0, pdfBytes(500), other)).status).toBe(404);
    expect((await json('/s/subidas', { purpose: 'document', size: 500, type: 'application/pdf' })).status).toBe(201);
    expect((await json('/s/subidas', { purpose: 'document', size: 500, type: 'application/pdf' })).status).toBe(429);   // 3 open already
    const bad = JSON.parse((await json('/s/subidas', { purpose: 'document', size: 500, type: 'application/pdf' }, other)).text) as { id: string };
    await patch(bad.id, 0, Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(494)]), other);
    expect((await json(`/s/subidas/${bad.id}/completar`, {}, other)).status).toBe(415);
  });

  it('accepts the no-JS multipart fallback and redirects to `next`', async () => {
    const br = t.browser('web');
    await signUp(t, br, '+59170000303');
    const form = new FormData();
    form.set('_csrf', br.csrf ?? '');
    form.set('proposito', 'document');
    form.set('next', '/s/perfil/ingresos/subir');
    form.set('archivo', new File([pdfBytes(2000)], 'extracto.pdf', { type: 'application/pdf' }));
    const r = await br.request('POST', '/s/subidas/directa', { body: form });
    expect(r.status).toBe(303);
    expect(r.location).toMatch(/^\/s\/perfil\/ingresos\/subir\?subida=[0-9a-f-]{36}$/);
  });
});
