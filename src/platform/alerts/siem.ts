// SIEM sinks (§16.1, §16.7): every alert (and, through createPlatform, every audit record's metadata) is appended as
// one JSON line to var/siem/<plane>.jsonl. Records carry ids and codes only (SiemRecord, §20.3).
import fs from 'node:fs';
import path from 'node:path';
import type { SiemRecord, SiemSink } from '../../contracts/adapters.ts';

/** var/siem/<plane lowercase>.jsonl (dir 0700, files 0600). */
export function jsonlSiemSink(dir: string): SiemSink {
  return {
    async write(r) {
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
      const file = path.join(dir, `${r.plane.toLowerCase()}.jsonl`);
      await fs.promises.appendFile(file, `${JSON.stringify(r)}\n`, { mode: 0o600 });
    },
  };
}

/** In-memory sink (tests, drill). */
export class MemorySiemSink implements SiemSink {
  readonly records: SiemRecord[] = [];
  async write(r: SiemRecord): Promise<void> { this.records.push({ ...r, subject: { ...r.subject } }); }
}

/** Fan-out to several sinks; a failing sink never breaks the others. */
export function teeSiem(...sinks: SiemSink[]): SiemSink {
  return {
    async write(r) {
      await Promise.all(sinks.map((s) => s.write(r).catch(() => undefined)));
    },
  };
}
