// AccessLogService (§18.5, §20.2): what borrowers see at /s/mis-datos/accesos (page owned by selfservice). Reads the
// view borrower_access_log as app_borrower (RLS + the view's own filter: visible events about the caller, after any
// legal visibility hold) and renders each entry with its action's declared Spanish text, scope phrases and purpose.
import type { AccessLogEntry, AccessLogService, Tx } from '../../contracts/platform.ts';
import type { View } from '../../contracts/module.ts';
import type { ActorType, PurposeCode, ScopeType } from '../../contracts/vocab.ts';
import { sql } from '../db/sql.ts';
import { formatDateEs, formatDateTimeEs, formatTimeEs } from '../i18n/es.ts';
import type { ActionRegistry } from './registry.ts';

export const SCOPE_PHRASE_ES: { readonly [S in ScopeType]: string } = {
  identity: 'tu identidad', income: 'tus ingresos', obligations: 'tus deudas', essentials: 'tus gastos de la casa',
  business: 'tu negocio', ceiling: 'tu cuota máxima segura', certificate: 'tu constancia',
};
export const PURPOSE_PHRASE_ES: { readonly [P in PurposeCode]: string } = {
  loan_evaluation: 'evaluar tu solicitud de crédito', repayment_reporting: 'informar cómo pagas tu crédito',
  rebuild_referral: 'el plan «Mejorar mi perfil»', bancoa_data_pull: 'armar tu perfil verificado',
};
const ACTOR_DEFAULT_ES: { readonly [A in ActorType]: string } = {
  borrower: 'Tú', lender_user: 'La entidad', api_client: 'La entidad (sistema)', staff: 'Personal de Perfil Alto',
  promoter: 'Tu promotor', public: 'Alguien', system: 'Perfil Alto',
};
const DEFAULT_DATA_ACCESS_ES = '{actor} vio {scopes} · {when} · Para: {purpose}';
const DEFAULT_ES = '{actor} · {when}';
export const EMPTY_ACCESS_LOG_ES = 'Todavía nadie vio tus datos.';

/** "a", "a y b", "a, b y c". */
export function joinEs(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} y ${items[items.length - 1] as string}`;
}

function scopesEs(tokens: readonly string[]): string {
  const types = [...new Set(tokens.map((t) => t.split(':')[0] as ScopeType))];
  return joinEs(types.map((t) => SCOPE_PHRASE_ES[t]).filter(Boolean));
}

export function createAccessLogService(o: { registry: ActionRegistry }): AccessLogService {
  function lineOf(e: AccessLogEntry): string {
    const def = o.registry.get(e.action);
    let text = def?.borrowerTextEs ?? (def?.category === 'data_access' ? DEFAULT_DATA_ACCESS_ES : DEFAULT_ES);
    if (!e.purposeCode) text = text.replace(/ · Para: \{purpose\}/, '');
    const vars: Record<string, string> = {
      actor: e.actorLabel || ACTOR_DEFAULT_ES[e.actorType],
      scopes: scopesEs(e.dataScopes) || 'tus datos',
      when: formatDateTimeEs(e.occurredAt), date: formatDateEs(e.occurredAt), time: formatTimeEs(e.occurredAt),
      purpose: e.purposeCode ? PURPOSE_PHRASE_ES[e.purposeCode] : '',
    };
    return text.replace(/\{(actor|scopes|when|date|time|purpose)\}/g, (_m, k: string) => vars[k] ?? '');
  }

  const toLines: AccessLogService['toLines'] = (entries) =>
    entries.map((e) => ({ seq: e.seq, dayEs: formatDateEs(e.occurredAt), lineEs: lineOf(e) }));

  return {
    async list(tx: Tx, opts) {
      const limit = Math.min(Math.max(1, Math.trunc(opts.limit)), 200);
      const rows = await tx.query<{ seq: number; occurred_at: Date; actor_type: ActorType; actor_label: string | null; action: string;
        data_scopes: string[]; purpose_code: PurposeCode | null; consent_id: string | null; resource_type: string | null }>(
        sql`SELECT seq, occurred_at, actor_type, actor_label, action, data_scopes, purpose_code, consent_id, resource_type
            FROM borrower_access_log WHERE seq > ${opts.afterSeq ?? 0} ORDER BY seq DESC LIMIT ${limit}`);
      return rows.map((r): AccessLogEntry => ({
        seq: Number(r.seq), occurredAt: r.occurred_at, actorType: r.actor_type, actorLabel: r.actor_label ?? '',
        action: r.action as AccessLogEntry['action'], dataScopes: r.data_scopes, purposeCode: r.purpose_code,
        consentId: r.consent_id as AccessLogEntry['consentId'], resourceType: r.resource_type,
      }));
    },

    toLines,

    render(entries): View {
      if (entries.length === 0) return <p class="access-log-empty">{EMPTY_ACCESS_LOG_ES}</p>;
      const groups: { dayEs: string; lines: { seq: number; lineEs: string }[] }[] = [];
      for (const l of toLines(entries)) {
        const last = groups[groups.length - 1];
        if (last && last.dayEs === l.dayEs) last.lines.push(l);
        else groups.push({ dayEs: l.dayEs, lines: [l] });
      }
      return (
        <div class="access-log">
          {groups.map((g) => (
            <section>
              <h3>{g.dayEs}</h3>
              <ul>{g.lines.map((l) => <li data-seq={String(l.seq)}>{l.lineEs}</li>)}</ul>
            </section>
          ))}
        </div>
      );
    },
  };
}
