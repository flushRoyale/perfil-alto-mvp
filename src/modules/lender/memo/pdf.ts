// A small layout layer over pdf-lib 1.17.1 (pinned, pure JS; DESIGN §27.4) for the credit memo: A4 pages, the standard
// Helvetica fonts (WinAnsi), wrapped paragraphs, simple tables with right-aligned numbers, automatic page breaks, and a
// header / footer on every page. Text outside WinAnsi is replaced (≥ → >=, − → -, ✓ → OK) so rendering never throws.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

export const A4 = { w: 595.28, h: 841.89 } as const;
const M = { left: 50, right: 50, top: 64, bottom: 60 } as const;
const INK = rgb(0.1, 0.12, 0.14);
const MUTED = rgb(0.38, 0.42, 0.46);
const ACCENT = rgb(0.04, 0.36, 0.29);                       // the platform's theme green
const RULE = rgb(0.82, 0.85, 0.87);

const REPLACE: readonly [RegExp, string][] = [[/≥/g, '>='], [/≤/g, '<='], [/[−–—]/g, '-'], [/✓/g, 'OK'], [/✗/g, 'X'], [/[“”]/g, '"'], [/[‘’]/g, "'"], [/…/g, '...'], [/\u00a0/g, ' ']];
/** WinAnsi-safe text: known replacements, then anything outside Latin-1 printable (plus • and €) becomes '?'. */
export function safe(t: string): string {
  let s = t;
  for (const [re, x] of REPLACE) s = s.replace(re, x);
  return s.replace(/[^\x20-\x7e\xa0-\xff\u2022\u20ac]/g, '?');                  // • and € are in WinAnsi
}

export interface Column { title: string; width: number; align?: 'left' | 'right' }
export interface Chrome { header: string; footer: string }

export class MemoPdf {
  private doc!: PDFDocument;
  private regular!: PDFFont;
  private bold!: PDFFont;
  private page!: PDFPage;
  private y = 0;
  private readonly pages: PDFPage[] = [];
  readonly width = A4.w - M.left - M.right;

  private constructor(private readonly chrome: Chrome) {}

  static async create(chrome: Chrome, meta: { title: string; subject: string; createdAt: Date }): Promise<MemoPdf> {
    const m = new MemoPdf(chrome);
    m.doc = await PDFDocument.create();
    m.doc.setTitle(safe(meta.title));
    m.doc.setSubject(safe(meta.subject));
    m.doc.setProducer('Perfil Alto MVP (synthetic data)');
    m.doc.setCreator('Perfil Alto lender portal');
    m.doc.setCreationDate(meta.createdAt);
    m.doc.setModificationDate(meta.createdAt);
    m.regular = await m.doc.embedFont(StandardFonts.Helvetica);
    m.bold = await m.doc.embedFont(StandardFonts.HelveticaBold);
    m.newPage();
    return m;
  }

  newPage(): void {
    this.page = this.doc.addPage([A4.w, A4.h]);
    this.pages.push(this.page);
    this.y = A4.h - M.top;
  }

  private ensure(h: number): void { if (this.y - h < M.bottom) this.newPage(); }
  space(h = 8): void { this.y -= h; }

  private draw(t: string, x: number, size: number, o: { bold?: boolean; color?: ReturnType<typeof rgb> } = {}): void {
    this.page.drawText(safe(t), { x, y: this.y, size, font: o.bold ? this.bold : this.regular, color: o.color ?? INK });
  }
  textWidth(t: string, size: number, bold = false): number { return (bold ? this.bold : this.regular).widthOfTextAtSize(safe(t), size); }

  /** Splits text into lines that fit `width` at `size`. */
  wrap(t: string, size: number, width: number, bold = false): string[] {
    const out: string[] = [];
    for (const para of safe(t).split('\n')) {
      let line = '';
      for (const w of para.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${w}` : w;
        if (this.textWidth(next, size, bold) > width && line) { out.push(line); line = w; } else line = next;
      }
      out.push(line);
    }
    return out;
  }

  title(t: string): void { this.ensure(30); this.draw(t, M.left, 18, { bold: true, color: ACCENT }); this.y -= 26; }
  heading(t: string): void {
    this.ensure(34);
    this.y -= 6;
    this.draw(t.toUpperCase(), M.left, 10.5, { bold: true, color: ACCENT });
    this.y -= 5;
    this.page.drawLine({ start: { x: M.left, y: this.y }, end: { x: A4.w - M.right, y: this.y }, thickness: 0.6, color: RULE });
    this.y -= 14;
  }
  paragraph(t: string, o: { size?: number; bold?: boolean; muted?: boolean; indent?: number } = {}): void {
    const size = o.size ?? 9.5;
    const indent = o.indent ?? 0;
    for (const line of this.wrap(t, size, this.width - indent, o.bold)) {
      this.ensure(size + 4);
      this.draw(line, M.left + indent, size, { ...(o.bold ? { bold: true } : {}), ...(o.muted ? { color: MUTED } : {}) });
      this.y -= size + 3.5;
    }
  }
  bullet(t: string, size = 9): void {
    const lines = this.wrap(t, size, this.width - 12);
    lines.forEach((line, i) => {
      this.ensure(size + 4);
      if (i === 0) this.draw('•', M.left + 2, size);
      this.draw(line, M.left + 12, size);
      this.y -= size + 3;
    });
  }
  /** Label: value rows (two columns). */
  keyValues(rows: readonly (readonly [string, string])[], o: { labelWidth?: number; size?: number } = {}): void {
    const size = o.size ?? 9.5;
    const lw = o.labelWidth ?? 170;
    for (const [k, v] of rows) {
      const lines = this.wrap(v, size, this.width - lw);
      this.ensure((size + 4) * lines.length);
      this.draw(k, M.left, size, { color: MUTED });
      lines.forEach((line, i) => { this.draw(line, M.left + lw, size); if (i < lines.length - 1) this.y -= size + 3; });
      this.y -= size + 5;
    }
  }
  /** A boxed callout (recommendation). */
  callout(lines: readonly string[], o: { size?: number } = {}): void {
    const size = o.size ?? 11;
    const h = lines.length * (size + 5) + 14;
    this.ensure(h + 6);
    this.page.drawRectangle({ x: M.left, y: this.y - h + size + 2, width: this.width, height: h, color: rgb(0.93, 0.97, 0.95), borderColor: ACCENT, borderWidth: 1 });
    this.y -= 6;
    lines.forEach((l, i) => { this.draw(l, M.left + 10, i === 0 ? size + 1 : size - 1, { bold: i === 0, color: i === 0 ? ACCENT : INK }); this.y -= size + 5; });
    this.y -= 10;
  }
  table(cols: readonly Column[], rows: readonly (readonly string[])[], o: { size?: number; boldRows?: ReadonlySet<number>; mutedRows?: ReadonlySet<number> } = {}): void {
    const size = o.size ?? 8.5;
    const total = cols.reduce((a, c) => a + c.width, 0);
    const scale = this.width / total;
    const xs: number[] = [];
    let x = M.left;
    for (const c of cols) { xs.push(x); x += c.width * scale; }
    const cell = (t: string, i: number, bold: boolean, color?: ReturnType<typeof rgb>) => {
      const c = cols[i] as Column;
      const w = c.width * scale - 4;
      let s = safe(t);
      while (s.length > 1 && this.textWidth(s, size, bold) > w) s = s.slice(0, -1);
      const tx = c.align === 'right' ? (xs[i] as number) + w - this.textWidth(s, size, bold) : (xs[i] as number);
      this.page.drawText(s, { x: tx, y: this.y, size, font: bold ? this.bold : this.regular, color: color ?? INK });
    };
    const header = () => {
      this.ensure(size + 10);
      cols.forEach((c, i) => cell(c.title, i, true, MUTED));
      this.y -= 4;
      this.page.drawLine({ start: { x: M.left, y: this.y }, end: { x: A4.w - M.right, y: this.y }, thickness: 0.5, color: RULE });
      this.y -= size + 3;
    };
    header();
    rows.forEach((r, ri) => {
      if (this.y - (size + 4) < M.bottom) { this.newPage(); header(); }
      r.forEach((t, i) => cell(t, i, !!o.boldRows?.has(ri), o.mutedRows?.has(ri) ? MUTED : undefined));
      this.y -= size + 4;
    });
    this.y -= 6;
  }

  /** Header and footer on every page, then the bytes. */
  async finish(): Promise<Uint8Array> {
    const n = this.pages.length;
    this.pages.forEach((p, i) => {
      p.drawText(safe(this.chrome.header), { x: M.left, y: A4.h - 36, size: 8, font: this.bold, color: MUTED });
      p.drawLine({ start: { x: M.left, y: A4.h - 42 }, end: { x: A4.w - M.right, y: A4.h - 42 }, thickness: 0.5, color: RULE });
      p.drawLine({ start: { x: M.left, y: 44 }, end: { x: A4.w - M.right, y: 44 }, thickness: 0.5, color: RULE });
      p.drawText(safe(this.chrome.footer), { x: M.left, y: 32, size: 7.5, font: this.regular, color: MUTED });
      const pg = `Page ${i + 1} of ${n}`;
      p.drawText(pg, { x: A4.w - M.right - this.regular.widthOfTextAtSize(pg, 7.5), y: 32, size: 7.5, font: this.regular, color: MUTED });
    });
    return this.doc.save({ useObjectStreams: false });
  }
}
