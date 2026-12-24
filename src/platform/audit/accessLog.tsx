// AccessLogService (§18.5, §20.2): what borrowers see at /s/mis-datos/accesos (page owned by selfservice). Reads the
// view borrower_access_log as app_borrower (RLS + the view's own filter: visible events about the caller, after any
// legal visibility hold) and renders each entry with its action's declared Spanish text, scope phrases and purpose.
import type { AccessLogEntry, AccessLogService, Tx } from '../../contracts/platform.ts';
import type { View } from '../../contracts/module.ts';
import type { ActorType, PurposeCode, ScopeType } from '../../contracts/vocab.ts';
import { sql } from '../db/sql.ts';
import { formatDate, formatDateTime, formatTime, joinList, pick, registerStoredText, storedText } from '../i18n/index.ts';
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

// English display (DESIGN §27.7). The audit rows store no text; lines are built at read time in the request language.
const SCOPE_PHRASE_EN: { readonly [S in ScopeType]: string } = {
  identity: 'your identity', income: 'your income', obligations: 'your debts', essentials: 'your household expenses',
  business: 'your business', ceiling: 'your safe maximum payment', certificate: 'your income letter',
};
const PURPOSE_PHRASE_EN: { readonly [P in PurposeCode]: string } = {
  loan_evaluation: 'to assess your loan application', repayment_reporting: 'to report how you repay your loan',
  rebuild_referral: 'the "Improve my profile" plan', bancoa_data_pull: 'to build your verified profile',
};
const ACTOR_DEFAULT_EN: { readonly [A in ActorType]: string } = {
  borrower: 'You', lender_user: 'The lender', api_client: 'The lender (system)', staff: 'Perfil Alto staff',
  promoter: 'Your promoter', public: 'Someone', system: 'Perfil Alto',
};
for (const [es, en] of [
  [DEFAULT_DATA_ACCESS_ES, '{actor} viewed {scopes} · {when} · Purpose: {purpose}'],
  ['Tu cuenta se bloqueó por varios intentos con un PIN equivocado · {when}', 'Your account was locked after several wrong PIN attempts · {when}'],
  ['Se agregó un teléfono nuevo a tu cuenta · {when}. ¿No fuiste tú? Avísanos.', 'A new phone was added to your account · {when}. Not you? Tell us.'],
  ['Cambiaste tu PIN · {when}', 'You changed your PIN · {when}'],
  ['Cambiaste el número de tu cuenta · {when}', 'You changed your account phone number · {when}'],
  ['Recuperaste tu cuenta · {when}', 'You recovered your account · {when}'],
  ['Registraste tu huella para entrar desde este teléfono · {when}', 'You registered your fingerprint to sign in from this phone · {when}'],
  ['{actor} vio {scopes} · {when} · motivo: revisión de verificación', '{actor} viewed {scopes} · {when} · reason: verification review'],
  ['{actor} intentó ver tus datos, pero tu permiso ya no estaba activo · {when}', '{actor} tried to view your data, but your permission was no longer active · {when}'],
] as const) registerStoredText(es, en);

/** "a", "a y b", "a, b y c". */
export function joinEs(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} y ${items[items.length - 1] as string}`;
}

function scopesText(tokens: readonly string[]): string {
  const types = [...new Set(tokens.map((t) => t.split(':')[0] as ScopeType))];
  const phrases = pick(SCOPE_PHRASE_ES, SCOPE_PHRASE_EN);
  return joinList(types.map((t) => phrases[t]).filter(Boolean));
}

export function createAccessLogService(o: { registry: ActionRegistry }): AccessLogService {
  function lineOf(e: AccessLogEntry): string {
    const def = o.registry.get(e.action);
    let text = storedText(def?.borrowerTextEs ?? (def?.category === 'data_access' ? DEFAULT_DATA_ACCESS_ES : DEFAULT_ES));
    if (!e.purposeCode) text = text.replace(/ · (Para|Purpose): \{purpose\}/, '');
    const vars: Record<string, string> = {
      actor: e.actorLabel || pick(ACTOR_DEFAULT_ES, ACTOR_DEFAULT_EN)[e.actorType],
      scopes: scopesText(e.dataScopes) || pick('tus datos', 'your data'),
      when: formatDateTime(e.occurredAt), date: formatDate(e.occurredAt), time: formatTime(e.occurredAt),
      purpose: e.purposeCode ? pick(PURPOSE_PHRASE_ES, PURPOSE_PHRASE_EN)[e.purposeCode] : '',
    };
    return text.replace(/\{(actor|scopes|when|date|time|purpose)\}/g, (_m, k: string) => vars[k] ?? '');
  }

  const toLines: AccessLogService['toLines'] = (entries) =>
    entries.map((e) => ({ seq: e.seq, dayEs: formatDate(e.occurredAt), lineEs: lineOf(e) }));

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
      if (entries.length === 0) return <p class="access-log-empty">{pick(EMPTY_ACCESS_LOG_ES, 'Nobody has viewed your data yet.')}</p>;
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
