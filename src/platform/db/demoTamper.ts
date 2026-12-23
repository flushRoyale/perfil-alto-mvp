// `npm run audit:verify -- --demo-tamper` (§18.3, dev only): performs the residual-risk attack on purpose - the PGlite
// superuser disables the triggers and rewrites one recorded audit event (payload AND columns, as a careful attacker
// would) without being able to forge the hash chain - so the demo shows that verification catches it at that seq.
// Lives in src/platform/db/ because it needs the superuser (unsafeAdmin is allowlisted only here, §4.2).
import type { PlatformDb } from './db.ts';
import { canonicalize } from '../crypto/jcs.ts';

export class DemoTamperRefusedError extends Error {
  constructor() { super('--demo-tamper runs only with LAUNCH_MODE=dev'); this.name = 'DemoTamperRefusedError'; }
}

/** Rewrites the actor label of one audit event (default: the latest). Returns the tampered seq, or null when empty. */
export async function demoTamper(db: PlatformDb, o: { launchMode: 'dev' | 'staging' | 'pilot'; seq?: number; label?: string }): Promise<number | null> {
  if (o.launchMode !== 'dev') throw new DemoTamperRefusedError();
  const admin = db.unsafeAdmin();
  return admin.transaction(async (s) => {
    const pick = o.seq === undefined
      ? await s.query<{ seq: number; payload_canonical: Buffer }>('SELECT seq, payload_canonical FROM audit_events ORDER BY seq DESC LIMIT 1', [])
      : await s.query<{ seq: number; payload_canonical: Buffer }>('SELECT seq, payload_canonical FROM audit_events WHERE seq = $1', [o.seq]);
    const row = pick.rows[0];
    if (!row) return null;
    const label = o.label ?? 'Registro alterado (demostración)';
    const payload = JSON.parse(Buffer.from(row.payload_canonical).toString('utf8')) as Record<string, unknown>;
    payload.actor_label = label;
    await s.exec("SET LOCAL session_replication_role = 'replica'");          // the attack: triggers off
    await s.query('UPDATE audit_events SET actor_label = $1, payload_canonical = $2 WHERE seq = $3',
      [label, Buffer.from(canonicalize(payload), 'utf8'), row.seq]);
    return Number(row.seq);
  });
}
