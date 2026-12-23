// Template registry and the static NN-10 rules (§17.3), checked at boot over the foundation templates and every
// manifest's `notificationTemplates`:
//  - closed param kinds; `otp` only in OTP_CODE; placeholders only of declared params (and every param used);
//  - no literal run of more than 3 digits in any template text; no other braces;
//  - channels non-empty; every template renders with the worst-case value of each kind (SMS ≤ 160 GSM-7 septets
//    through smsShort when needed) and passes the runtime detector.
import type { NotificationTemplate } from '../../contracts/module.ts';
import type { ModuleKey, NotificationTemplateId, SafeParamKind } from '../../contracts/vocab.ts';
import { backstopProblem, detect, cutSpans, type AnyParamKind } from './guard.ts';
import { placeholders, renderChannel } from './render.ts';
import { FOUNDATION_TEMPLATES, ORG_FOOTER_ES, ORG_TEMPLATES, type OrgTemplate } from './templates.ts';

export class TemplateRegistryError extends Error {
  constructor(readonly problems: readonly string[]) { super(`notification templates:\n  ${problems.join('\n  ')}`); this.name = 'TemplateRegistryError'; }
}

const KINDS: readonly SafeParamKind[] = ['short_link', 'lender_name', 'date', 'time', 'tracking_no', 'otp'];

/** The worst-case (longest, most digit-heavy) valid value of each kind. */
export function worstCaseValue(kind: AnyParamKind, o: { webOrigin: string; orgOrigin?: string }): string {
  switch (kind) {
    case 'short_link': return `${o.webOrigin}/r/99Z99Z99`;
    case 'lender_name': return 'Cooperativa de Ahorro y Crédito Abierta San Martín de Porres';
    case 'date': return '28/12/2026';
    case 'time': return '23:59';
    case 'tracking_no': return 'RC-2026-999999';
    case 'otp': return '999999';
    case 'org_link': return `${o.orgOrigin ?? 'https://localhost:3200'}/invitacion/${'Z'.repeat(43)}`;
    case 'alert_code': return 'A05-b';
    case 'severity': return 'critical';
  }
}

/** Problems of one borrower template (empty = valid). */
export function templateProblems(t: NotificationTemplate, o: { webOrigin: string }): string[] {
  const p: string[] = [];
  const where = `${t.id}@v${t.version}`;
  if (!Number.isInteger(t.version) || t.version < 1) p.push(`${where}: bad version`);
  if (t.channels.length === 0) p.push(`${where}: no channel`);
  for (const [name, kind] of Object.entries(t.params)) {
    if (!KINDS.includes(kind)) p.push(`${where}: param ${name} has a kind outside SafeParamKind`);
    if (kind === 'otp' && t.id !== 'OTP_CODE') p.push(`${where}: kind otp is allowed only in OTP_CODE`);
  }
  const texts = [t.text.whatsapp, t.text.sms, ...(t.text.smsShort ? [t.text.smsShort] : [])];
  for (const text of texts) {
    for (const name of placeholders(text)) if (!(name in t.params)) p.push(`${where}: placeholder {${name}} is not a declared param`);
    const bare = text.replace(/\{[a-z][a-z0-9_]*\}/g, '');
    if (/[{}]/.test(bare)) p.push(`${where}: stray brace in text`);
    if (/\d{4,}/.test(bare)) p.push(`${where}: literal run of more than 3 digits`);
  }
  for (const name of Object.keys(t.params)) if (!placeholders(t.text.whatsapp).includes(name)) p.push(`${where}: param ${name} is never used`);
  const worst = Object.fromEntries(Object.entries(t.params).map(([n, k]) => [n, worstCaseValue(k, o)]));
  const spans = Object.entries(t.params).map(([n, k]) => ({ kind: k as AnyParamKind, value: worst[n] as string }));
  for (const ch of t.channels) {
    const r = renderChannel(t, worst, ch);
    if (!r) { p.push(`${where}: SMS exceeds 160 GSM-7 characters with worst-case values (add or shorten smsShort)`); continue; }
    const hit = backstopProblem(r.text) ?? detect(cutSpans(r.text, spans), { webOrigin: o.webOrigin, templateId: t.id });
    if (hit) p.push(`${where}: ${ch} text with worst-case values trips the guard (${hit})`);
  }
  return p;
}

export function orgTemplateProblems(t: OrgTemplate, o: { webOrigin: string; orgOrigin: string }): string[] {
  const p: string[] = [];
  for (const name of placeholders(t.text)) if (!(name in t.params)) p.push(`${t.id}: placeholder {${name}} is not declared`);
  if (/\d{4,}/.test(t.text.replace(/\{[a-z][a-z0-9_]*\}/g, ''))) p.push(`${t.id}: literal run of more than 3 digits`);
  const worst = Object.fromEntries(Object.entries(t.params).map(([n, k]) => [n, worstCaseValue(k, o)]));
  const text = `${t.text.replace(/\{([a-z][a-z0-9_]*)\}/g, (m, k: string) => worst[k] ?? m)}${ORG_FOOTER_ES}`;
  const hit = detect(cutSpans(text, Object.entries(t.params).map(([n, k]) => ({ kind: k, value: worst[n] as string }))), { webOrigin: o.webOrigin, templateId: t.id });
  if (hit) p.push(`${t.id}: worst-case text trips the guard (${hit})`);
  return p;
}

export interface TemplateRegistry {
  get(id: NotificationTemplateId): NotificationTemplate | undefined;
  all(): readonly NotificationTemplate[];
  ownerOf(id: NotificationTemplateId): ModuleKey | 'foundation' | undefined;
  org(id: OrgTemplate['id']): OrgTemplate | undefined;
}

/** Foundation + module templates; throws TemplateRegistryError listing every problem (boot error). */
export function createTemplateRegistry(modules: readonly { key: ModuleKey; notificationTemplates?: readonly NotificationTemplate[] }[],
  o: { webOrigin: string; orgOrigin?: string }): TemplateRegistry {
  const problems: string[] = [];
  const byId = new Map<string, { t: NotificationTemplate; owner: ModuleKey | 'foundation' }>();
  const sets = [{ owner: 'foundation' as const, ts: FOUNDATION_TEMPLATES }, ...modules.map((m) => ({ owner: m.key, ts: m.notificationTemplates ?? [] }))];
  for (const s of sets) {
    for (const t of s.ts) {
      const prev = byId.get(t.id);
      if (prev) problems.push(`${t.id} declared by ${prev.owner} and ${s.owner}`);
      byId.set(t.id, { t, owner: s.owner });
      problems.push(...templateProblems(t, o));
    }
  }
  for (const t of ORG_TEMPLATES) problems.push(...orgTemplateProblems(t, { webOrigin: o.webOrigin, orgOrigin: o.orgOrigin ?? o.webOrigin }));
  if (problems.length) throw new TemplateRegistryError(problems);
  const orgById = new Map(ORG_TEMPLATES.map((t) => [t.id, t]));
  return {
    get: (id) => byId.get(id)?.t,
    all: () => [...byId.values()].map((x) => x.t),
    ownerOf: (id) => byId.get(id)?.owner,
    org: (id) => orgById.get(id),
  };
}
