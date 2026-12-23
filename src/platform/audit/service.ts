// AuditService (§18, §20.2): append(tx) in the caller's transaction, appendDetached(plane) in its own short
// transaction (logins and denials must survive a rolled-back request), recordDataAccess(tx) = append + the
// access_event_id claim that RLS access_logged() requires before any lender/staff personal-data read (§18.2).
// The event is a flat JCS object whose keys are the audit_events columns (+ v); audit_append() checks that the
// jsonb and the bytes agree and chains it under the ledger_heads lock (§7.3).
import type { AuditActionDef } from '../../contracts/module.ts';
import type { AuditEventInput, AuditService, Clock, Db, Logger, Tx } from '../../contracts/platform.ts';
import type { Uuid } from '../../contracts/primitives.ts';
import type { PlatformFieldCrypto } from '../crypto/field.ts';
import { sha256Hex } from '../crypto/hash.ts';
import { jcs } from '../crypto/jcs.ts';
import { claimsOf, type PlaneName } from '../db/db.ts';
import { sql } from '../db/sql.ts';
import type { ActionRegistry } from './registry.ts';

export class AuditEventError extends Error {
  constructor(message: string) { super(message); this.name = 'AuditEventError'; }
}

/** The flat audit payload (§7.3). Control omits subject_borrower_id and reason_text_enc_sha256 (§3.3). */
export interface AuditPayload {
  v: 1;
  event_id: string; occurred_at: string; category: string; action: string; outcome: string;
  actor_type: string; actor_id: string | null; actor_org_id: string | null; actor_label: string | null;
  subject_borrower_id?: string | null;
  consent_id: string | null; purpose_code: string | null; data_scopes: string[];
  resource_type: string | null; resource_id: string | null; reason_code: string | null;
  reason_text_enc_sha256?: string | null;
  request_id: string | null; ip_hmac: string | null; ua_family: string | null;
  visible_to_borrower: boolean; visibility_hold_until: string | null;
  details: Record<string, string | number | boolean | null>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** details values: ids and codes only (§18.1, §20.0 payload hygiene). */
const ID_OR_CODE = /^[A-Za-z0-9][A-Za-z0-9_.:/#-]{0,79}$/;
const SCOPE = /^[a-z_]+:[a-z_]+$/;
const MAX_HOLD_MS = 90 * 86_400_000;

function checkDetailValue(action: string, key: string, v: unknown): void {
  if (v === null || typeof v === 'boolean') return;
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) throw new AuditEventError(`${action}: details.${key} must be an integer count`);
    return;
  }
  if (typeof v !== 'string') throw new AuditEventError(`${action}: details.${key} must be an id, code, count or boolean`);
  if (UUID.test(v)) return;
  // a free-text value, a phone/CI-like digit run, an e-mail or an amount is a programming error (§18.1)
  if (!ID_OR_CODE.test(v) || /\d{7,}/.test(v) || /@/.test(v) || /\b(bs|bob|usd)\.?\s*\d/i.test(v)) {
    throw new AuditEventError(`${action}: details.${key} is not an id or code`);
  }
}

/** Validates an event against its declaration. Throws AuditEventError (a programming error, never user input). */
export function validateAuditEvent(def: AuditActionDef | undefined, ev: AuditEventInput, plane: PlaneName, now: Date): AuditActionDef {
  if (!def) throw new AuditEventError(`undeclared audit action ${ev.action}`);
  const need = (ok: boolean, what: string): void => { if (!ok) throw new AuditEventError(`${ev.action}: ${what} is required`); };
  for (const r of def.requires) {
    switch (r) {
      case 'subject': need(Boolean(ev.subjectBorrowerId), 'subjectBorrowerId'); break;
      case 'consent_id': need(Boolean(ev.consentId), 'consentId'); break;
      case 'data_scopes': need((ev.dataScopes?.length ?? 0) > 0, 'dataScopes'); break;
      case 'purpose_code': need(Boolean(ev.purposeCode), 'purposeCode'); break;
      case 'reason_code': need(Boolean(ev.reasonCode), 'reasonCode'); break;
      case 'resource': need(Boolean(ev.resource), 'resource'); break;
    }
  }
  if (def.category === 'data_access' && (ev.actor.type === 'lender_user' || ev.actor.type === 'api_client')) need(Boolean(ev.consentId), 'consentId (lender data access)');
  if (plane === 'control' && (ev.subjectBorrowerId || ev.reasonText)) throw new AuditEventError(`${ev.action}: the control plane never records borrower data`);
  for (const s of ev.dataScopes ?? []) if (!SCOPE.test(s)) throw new AuditEventError(`${ev.action}: bad data scope ${s}`);
  for (const [k, v] of Object.entries(ev.details ?? {})) {
    if (!def.detailKeys.includes(k)) throw new AuditEventError(`${ev.action}: undeclared details key ${k}`);
    checkDetailValue(ev.action, k, v);
  }
  if (ev.actor.label !== undefined && (ev.actor.label.length > 120 || /\d{7,}/.test(ev.actor.label))) throw new AuditEventError(`${ev.action}: bad actor label`);
  if (ev.visibilityHoldUntil && ev.visibilityHoldUntil.getTime() > now.getTime() + MAX_HOLD_MS) {
    throw new AuditEventError(`${ev.action}: a visibility hold is at most 90 days`);
  }
  if (ev.reasonText !== undefined && (ev.reasonText.length < 1 || ev.reasonText.length > 1000)) throw new AuditEventError(`${ev.action}: bad reason text`);
  return def;
}

/** Builds the flat payload of an event (pure; the hash covers exactly these bytes). */
export function buildAuditPayload(o: {
  plane: PlaneName; def: AuditActionDef; ev: AuditEventInput; eventId: string; occurredAt: Date; requestId: string | null;
  reasonTextEnc: Buffer | null;
}): AuditPayload {
  const { ev } = o;
  const visible = (ev.visibleToBorrower ?? o.def.visibleToBorrower) && Boolean(ev.subjectBorrowerId);
  const p: AuditPayload = {
    v: 1,
    event_id: o.eventId, occurred_at: o.occurredAt.toISOString(), category: o.def.category, action: ev.action, outcome: ev.outcome,
    actor_type: ev.actor.type, actor_id: ev.actor.id ?? null, actor_org_id: ev.actor.orgId ?? null, actor_label: ev.actor.label ?? null,
    consent_id: ev.consentId ?? null, purpose_code: ev.purposeCode ?? null, data_scopes: [...new Set(ev.dataScopes ?? [])].sort(),
    resource_type: ev.resource?.type ?? null, resource_id: ev.resource?.id ?? null, reason_code: ev.reasonCode ?? null,
    request_id: o.requestId, ip_hmac: ev.ipHmac ? Buffer.from(ev.ipHmac).toString('base64url') : null, ua_family: ev.uaFamily ?? null,
    visible_to_borrower: visible, visibility_hold_until: ev.visibilityHoldUntil ? ev.visibilityHoldUntil.toISOString() : null,
    details: { ...(ev.details ?? {}) },
  };
  if (o.plane !== 'control') {
    p.subject_borrower_id = ev.subjectBorrowerId ?? null;
    p.reason_text_enc_sha256 = o.reasonTextEnc ? sha256Hex(o.reasonTextEnc) : null;
  }
  return p;
}

export interface AuditServiceDeps {
  registry: ActionRegistry;
  crypto: PlatformFieldCrypto;
  clock: Clock;
  ids: { uuid(): Uuid };
  /** Db of each plane (appendDetached opens its own app_system / ctl_system transaction there). */
  dbFor: (plane: PlaneName) => Db;
  log?: Logger;
}

export interface PlatformAuditService extends AuditService {
  /** appendDetached with the failed request's id (optional third argument). */
  appendDetached(plane: PlaneName, ev: AuditEventInput, opts?: { requestId?: string }): Promise<{ eventId: Uuid; seq: number }>;
  readonly registry: ActionRegistry;
}

export function createAuditService(d: AuditServiceDeps): PlatformAuditService {
  async function appendIn(tx: Tx, ev: AuditEventInput, requestId: string | null): Promise<{ eventId: Uuid; seq: number }> {
    const now = d.clock.now();
    const def = validateAuditEvent(d.registry.get(ev.action), ev, tx.plane, now);
    const eventId = d.ids.uuid();
    const reasonTextEnc = ev.reasonText
      ? await d.crypto.seal(tx, { table: 'audit_events', column: 'reason_text_enc', rowId: eventId, owner: { system: 'audit' } }, ev.reasonText)
      : null;
    const payload = buildAuditPayload({ plane: tx.plane, def, ev, eventId, occurredAt: now, requestId, reasonTextEnc });
    const bytes = jcs(payload);
    const row = await tx.one<{ o_seq: number }>(tx.plane === 'control'
      ? sql`SELECT o_seq FROM audit_append(${payload}::jsonb, ${bytes})`
      : sql`SELECT o_seq FROM audit_append(${payload}::jsonb, ${bytes}, ${reasonTextEnc})`);
    return { eventId, seq: Number(row.o_seq) };
  }

  const requestIdOf = (tx: Tx): string | null => {
    try { return claimsOf(tx).request_id ?? null; } catch { return null; }
  };

  return {
    registry: d.registry,

    append: (tx, ev) => appendIn(tx, ev, requestIdOf(tx)),

    async appendDetached(plane, ev, opts = {}) {
      // Its own short transaction, so a denial never disappears with a rolled-back request. Call it after the request
      // transaction has ended: inside an open transaction on the same plane withRole throws NestedTransactionError.
      return d.dbFor(plane).withRole(plane === 'control' ? 'ctl_system' : 'app_system',
        { request_id: opts.requestId ?? `req_detached_${d.ids.uuid()}`, job: 'audit.detached' },
        (tx) => appendIn(tx, ev, opts.requestId ?? null));
    },

    async recordDataAccess(tx, ev) {
      const def = d.registry.get(ev.action);
      if (!def || def.category !== 'data_access') throw new AuditEventError(`${ev.action} is not a data_access action`);
      if (!ev.subjectBorrowerId) throw new AuditEventError(`${ev.action}: recordDataAccess needs the borrower`);
      const { eventId } = await appendIn(tx, ev, requestIdOf(tx));
      await tx.setClaim('access_event_id', eventId);           // RLS access_logged() now passes for this borrower only
      return eventId;
    },
  };
}
