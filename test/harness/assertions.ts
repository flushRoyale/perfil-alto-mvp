// Assertions of §21.1: expectNoPII (no persona name, CI, phone or money string), expectAudit (an audit_events row),
// expectProblem (problem+json with the code). Synthetic personas only.
import { expect } from 'vitest';
import { PERSONAS } from '../../src/contracts/personas.ts';
import type { ProblemCode } from '../../src/contracts/errors.ts';
import type { PlatformDb } from '../../src/platform/db/db.ts';
import { adminSql } from './db.ts';

const words = (s: string): string[] => s.split(/\s+/).filter((w) => w.length >= 4);

/** Every persona string that must never appear where personal data is forbidden (messages, logs, outbox, URLs). */
export function personaPiiNeedles(): { label: string; re: RegExp }[] {
  const out: { label: string; re: RegExp }[] = [];
  const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const [k, b] of Object.entries(PERSONAS.borrowers)) {
    out.push({ label: `${k}.fullName`, re: new RegExp(esc(b.fullName), 'i') });
    for (const w of words(b.fullName)) out.push({ label: `${k}.name:${w}`, re: new RegExp(`(?<![\\p{L}])${esc(w)}(?![\\p{L}])`, 'iu') });
    out.push({ label: `${k}.ci`, re: new RegExp(`(?<!\\d)${esc(b.ci)}(?!\\d)`) });
    out.push({ label: `${k}.phone`, re: new RegExp(`${esc(b.phone)}|(?<!\\d)${esc(b.phone.slice(4))}(?!\\d)`) });
  }
  for (const [k, u] of Object.entries(PERSONAS.orgUsers)) out.push({ label: `${k}.email`, re: new RegExp(esc(u.email), 'i') });
  return out;
}

const MONEY = /\bBs\.?\s?\d|\$\s?\d|\d[\d.]*,\d{2}\b/;

/** Fails when a persona name, CI, phone, org e-mail or (unless allowMoney) an amount string appears in `body`. */
export function expectNoPII(body: unknown, o: { allowMoney?: boolean; allowNames?: readonly string[] } = {}): void {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const hits = personaPiiNeedles().filter((n) => !(o.allowNames ?? []).some((a) => n.label.endsWith(`:${a}`)) && n.re.test(text)).map((n) => n.label);
  if (!o.allowMoney && MONEY.test(text)) hits.push('money');
  expect(hits, `personal data found: ${hits.join(', ')}`).toEqual([]);
}

export interface AuditQuery {
  action: string;
  subject?: string;
  consentId?: string;
  outcome?: 'success' | 'denied' | 'failure';
  /** Default: the data plane. */
  db: PlatformDb;
}

/** Asserts at least one matching audit_events row and returns the rows (newest last). */
export async function expectAudit(q: AuditQuery): Promise<Record<string, unknown>[]> {
  const cond: string[] = ['action = $1'];
  const vals: unknown[] = [q.action];
  if (q.subject) { vals.push(q.subject); cond.push(`subject_borrower_id = $${vals.length}`); }
  if (q.consentId) { vals.push(q.consentId); cond.push(`consent_id = $${vals.length}`); }
  if (q.outcome) { vals.push(q.outcome); cond.push(`outcome = $${vals.length}`); }
  const rows = await adminSql(q.db, `SELECT * FROM audit_events WHERE ${cond.join(' AND ')} ORDER BY seq`, vals) as Record<string, unknown>[];
  expect(rows.length, `audit ${q.action} missing`).toBeGreaterThan(0);
  return rows;
}

/** Asserts an RFC 9457 problem response with `code` (status from the code unless given). */
export function expectProblem(res: { status: number; headers: Record<string, string> | Headers; json?: Record<string, unknown>; text?: string }, code: ProblemCode, status?: number): void {
  const ct = res.headers instanceof Headers ? res.headers.get('content-type') : res.headers['content-type'];
  expect(ct).toMatch(/^application\/problem\+json/);
  const json = res.json ?? (JSON.parse(res.text ?? '{}') as Record<string, unknown>);
  expect(json.code).toBe(code);
  if (status !== undefined) expect(res.status).toBe(status);
  expect(JSON.stringify(json)).not.toMatch(/stack|Error:|at \//);
}
