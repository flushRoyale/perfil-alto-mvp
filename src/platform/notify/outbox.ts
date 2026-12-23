// Dev outbox (§17.5): every message attempt is a JSONL line in var/<plane>/outbox.jsonl with a masked recipient
// ({at, channel, to_masked:"+591 7••• ••01", template, version, text, status, provider_ref}). Tests use the memory
// outbox, which also keeps the full number so `otpFor(phone)` works (tests only, never on disk).
import fs from 'node:fs';
import path from 'node:path';

export interface OutboxEntry {
  at: string;
  channel: 'whatsapp' | 'sms' | 'email';
  to_masked: string;
  template: string;
  version: number;
  text: string;
  status: 'sent' | 'rejected' | 'blocked_by_guard';
  provider_ref: string | null;
}

export interface OutboxSink { write(e: OutboxEntry, to: string): void }

/** '+59170000001' → '+591 7••• ••01'; e-mails → 'a•••@dominio'. */
export function maskRecipient(to: string): string {
  if (to.includes('@')) {
    const [user = '', domain = ''] = to.split('@');
    return `${user.slice(0, 1)}•••@${domain}`;
  }
  const d = to.replace(/\D/g, '');
  const local = d.startsWith('591') ? d.slice(3) : d;
  return `+591 ${local.slice(0, 1)}••• ••${local.slice(-2)}`;
}

/** Appends JSONL lines (0600 file under a 0700 directory). */
export function jsonlOutbox(file: string): OutboxSink {
  return {
    write(e) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.appendFileSync(file, `${JSON.stringify(e)}\n`, { mode: 0o600 });
    },
  };
}

export interface MemoryOutboxEntry extends OutboxEntry { to: string }

/** In-memory outbox for tests (§21.1 t.outbox). */
export class MemoryOutbox implements OutboxSink {
  readonly entries: MemoryOutboxEntry[] = [];
  write(e: OutboxEntry, to: string): void { this.entries.push({ ...e, to }); }
  all(): readonly MemoryOutboxEntry[] { return this.entries; }
  last(to?: string): MemoryOutboxEntry | undefined {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i] as MemoryOutboxEntry;
      if (!to || e.to === to) return e;
    }
    return undefined;
  }
  /** The last OTP sent to a phone (tests only). */
  otpFor(phone: string): string | null {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i] as MemoryOutboxEntry;
      if (e.to === phone && e.template === 'OTP_CODE' && e.status === 'sent') return /\b(\d{6})\b/.exec(e.text)?.[1] ?? null;
    }
    return null;
  }
  clear(): void { this.entries.length = 0; }
}

/** Fan-out to several sinks (JSONL file + memory). */
export const teeOutbox = (...sinks: OutboxSink[]): OutboxSink => ({ write: (e, to) => { for (const s of sinks) s.write(e, to); } });
