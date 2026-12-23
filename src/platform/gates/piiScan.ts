// Personal-data scan of launch-gate evidence (§3.4 `evidence`: "No personal data: an upload is rejected if the content
// scan finds CI-, phone- or name-list-like patterns"). Heuristic by design: it scans the text fields, the raw bytes
// and, for PDFs, the inflated content streams. A hit returns the reason code; nothing is logged about the content.
import { inflateSync } from 'node:zlib';

const CI_LIKE = /(?<![0-9A-Za-z])\d{6,8}(?:-\d[A-Z])?\s?(?:LP|CB|SC|OR|PT|CH|TJ|BE|PD)(?![0-9A-Za-z])/;
const PHONE_LIKE = /(?<![0-9A-Za-z])(?:\+?591[\s.-]?)?[67]\d{2}[\s.-]?\d{2}[\s.-]?\d{3}(?![0-9A-Za-z])/;
const NAME_LINE = /^\s*[A-ZÁÉÍÓÚÑ][a-záéíóúñü]+(?:\s+(?:de\s+|del\s+|la\s+)?[A-ZÁÉÍÓÚÑ][a-záéíóúñü]+){1,3}\s*[,;]?\s*$/;

function pdfStreams(buf: Buffer): string[] {
  const out: string[] = [];
  const s = buf.toString('latin1');
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  let guard = 0;
  while ((m = re.exec(s)) !== null && guard++ < 2000) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endstream', start);
    if (end < 0) break;
    try { out.push(inflateSync(buf.subarray(start, end)).toString('latin1')); } catch { /* not flate */ }
    re.lastIndex = end;
  }
  return out;
}

/** Strings of a PDF content stream: (text) Tj / [(te)12(xt)] TJ → "text". */
const pdfText = (stream: string): string => stream.replace(/\)\s*-?\d+(?:\.\d+)?\s*\(/g, '').match(/\(([^)]*)\)/g)?.map((x) => x.slice(1, -1)).join('\n') ?? '';

export function scanText(text: string): 'ci_like' | 'phone_like' | 'name_list' | null {
  if (CI_LIKE.test(text)) return 'ci_like';
  if (PHONE_LIKE.test(text)) return 'phone_like';
  const names = text.split(/\r?\n/).filter((l) => NAME_LINE.test(l)).length;
  if (names >= 5) return 'name_list';
  return null;
}

/** Reason code when the evidence looks like it carries personal data, else null. */
export function scanForPersonalData(fields: string, bytes?: Uint8Array): string | null {
  const f = scanText(fields);
  if (f) return f;
  if (!bytes) return null;
  const buf = Buffer.from(bytes);
  const texts = [buf.toString('utf8')];
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') for (const st of pdfStreams(buf)) texts.push(st, pdfText(st));
  for (const t of texts) {
    const r = scanText(t);
    if (r) return r;
  }
  return null;
}
