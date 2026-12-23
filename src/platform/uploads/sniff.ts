// Magic-byte sniffing and upload limits (§10.8, §11.2). The declared type and the file name are never trusted:
//  - PDF: `%PDF-1.[3-7]` or `%PDF-2.0` at offset 0 and `%%EOF` within the last 1 KiB;
//  - JPEG: `FF D8 FF` at offset 0 and `FF D9` at the end;
//  - PNG: the 8-byte signature, IHDR as the first chunk and IEND as the last;
//  - more than 16 bytes after %%EOF / EOI / IEND ⇒ `polyglot` (the scanner treats it as suspicious, §11.3);
//  - anything else (HEIC, WebP, GIF, SVG, TIFF, DOCX, ZIP…) is refused.
import type { UploadPurpose } from '../../contracts/vocab.ts';

export type SniffedType = 'application/pdf' | 'image/jpeg' | 'image/png';
export interface SniffResult { type: SniffedType; trailingBytes: number; polyglot: boolean }

export const CHUNK_SIZE = 131_072;
export const MAX_TRAILING_BYTES = 16;

/** Per purpose: accepted types, max bytes per type, image pixel limits (§11.2). */
export const UPLOAD_LIMITS: { readonly [P in UploadPurpose]: { types: Readonly<Partial<Record<SniffedType, number>>>; minSide?: number; maxSide: number; maxPixels?: number } } = {
  kyc_ci_front: { types: { 'image/jpeg': 2 * 1024 * 1024, 'image/png': 2 * 1024 * 1024 }, minSide: 640, maxSide: 4096 },
  kyc_ci_back: { types: { 'image/jpeg': 2 * 1024 * 1024, 'image/png': 2 * 1024 * 1024 }, minSide: 640, maxSide: 4096 },
  kyc_selfie: { types: { 'image/jpeg': 2 * 1024 * 1024, 'image/png': 2 * 1024 * 1024 }, minSide: 640, maxSide: 4096 },
  kyc_liveness_frame: { types: { 'image/jpeg': 2 * 1024 * 1024, 'image/png': 2 * 1024 * 1024 }, minSide: 640, maxSide: 4096 },
  document: { types: { 'application/pdf': 5 * 1024 * 1024, 'image/jpeg': 4 * 1024 * 1024, 'image/png': 4 * 1024 * 1024 }, maxSide: 6000, maxPixels: 36_000_000 },
};

export const UPLOAD_PURPOSES = Object.keys(UPLOAD_LIMITS) as UploadPurpose[];

function lastIndexOf(buf: Uint8Array, needle: readonly number[], from = buf.length - needle.length): number {
  for (let i = Math.min(from, buf.length - needle.length); i >= 0; i--) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) if (buf[i + j] !== needle[j]) { ok = false; break; }
    if (ok) return i;
  }
  return -1;
}

const ascii = (buf: Uint8Array, start: number, end: number): string => Buffer.from(buf.subarray(start, end)).toString('latin1');

function sniffPdf(b: Uint8Array): SniffResult | null {
  if (!/^%PDF-(1\.[3-7]|2\.0)/.test(ascii(b, 0, 8))) return null;
  const eof = lastIndexOf(b, [0x25, 0x25, 0x45, 0x4f, 0x46]);           // %%EOF
  if (eof < 0 || eof < b.length - 1024) return null;
  let end = eof + 5;
  while (end < b.length && (b[end] === 0x0a || b[end] === 0x0d)) end++;
  const trailing = b.length - end;
  return { type: 'application/pdf', trailingBytes: trailing, polyglot: trailing > MAX_TRAILING_BYTES };
}

function sniffJpeg(b: Uint8Array): SniffResult | null {
  if (!(b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)) return null;
  const eoi = lastIndexOf(b, [0xff, 0xd9]);
  if (eoi < 3) return null;
  const trailing = b.length - (eoi + 2);
  return { type: 'image/jpeg', trailingBytes: trailing, polyglot: trailing > MAX_TRAILING_BYTES };
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function sniffPng(b: Uint8Array): SniffResult | null {
  if (b.length < 8 + 25 || !PNG_SIG.every((x, i) => b[i] === x)) return null;
  const view = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  let off = 8;
  let first = true;
  while (off + 12 <= b.length) {
    const len = view.readUInt32BE(off);
    const type = ascii(b, off + 4, off + 8);
    if (first && type !== 'IHDR') return null;
    first = false;
    const next = off + 12 + len;
    if (next > b.length) return null;
    if (type === 'IEND') {
      const trailing = b.length - next;
      return { type: 'image/png', trailingBytes: trailing, polyglot: trailing > MAX_TRAILING_BYTES };
    }
    off = next;
  }
  return null;
}

/** The sniffed type of a file, or null when it is none of PDF / JPEG / PNG. */
export function sniff(bytes: Uint8Array): SniffResult | null {
  return sniffPdf(bytes) ?? sniffJpeg(bytes) ?? sniffPng(bytes);
}

/** Pixel size of a PNG (IHDR) or JPEG (first SOFn marker); null when it cannot be read. */
export function imageDimensions(b: Uint8Array): { width: number; height: number } | null {
  const view = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  if (PNG_SIG.every((x, i) => b[i] === x) && b.length >= 24) return { width: view.readUInt32BE(16), height: view.readUInt32BE(20) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    let off = 2;
    while (off + 4 <= b.length) {
      if (b[off] !== 0xff) { off++; continue; }
      const marker = b[off + 1] as number;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { off += 2; continue; }
      if (marker === 0xd9 || marker === 0xda) return null;
      const len = view.readUInt16BE(off + 2);
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof && off + 9 <= b.length) return { height: view.readUInt16BE(off + 5), width: view.readUInt16BE(off + 7) };
      off += 2 + len;
    }
  }
  return null;
}

export type UploadRefusal = 'bad_type' | 'too_large' | 'type_mismatch' | 'image_size';

/** Checks a complete file against its purpose: the sniffed type must equal the declared one and fit the limits. */
export function checkUpload(purpose: UploadPurpose, declaredType: string, bytes: Uint8Array): { ok: true; sniffed: SniffResult } | { ok: false; reason: UploadRefusal } {
  const lim = UPLOAD_LIMITS[purpose];
  const s = sniff(bytes);
  if (!s || lim.types[s.type] === undefined) return { ok: false, reason: 'bad_type' };
  if (s.type !== declaredType) return { ok: false, reason: 'type_mismatch' };
  if (bytes.length > (lim.types[s.type] as number)) return { ok: false, reason: 'too_large' };
  if (s.type !== 'application/pdf') {
    const dim = imageDimensions(bytes);
    if (!dim) return { ok: false, reason: 'bad_type' };
    const tooSmall = lim.minSide !== undefined && Math.min(dim.width, dim.height) < lim.minSide;
    const tooBig = Math.max(dim.width, dim.height) > lim.maxSide || (lim.maxPixels !== undefined && dim.width * dim.height > lim.maxPixels);
    if (tooSmall || tooBig) return { ok: false, reason: 'image_size' };
  }
  return { ok: true, sniffed: s };
}
