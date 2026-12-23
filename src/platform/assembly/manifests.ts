// Full manifest validation (§2.3 item 2, §3.6 step 6, §24.1 item 1): registry order, owners and uniqueness of every
// contribution. Route ownership and duplicates are checked again by the RouteBuilder while mounting; templates by the
// notification registry; audit actions by the action registry; API routes by the E2 registry. Any problem refuses boot.
import { EVENT_PRODUCERS } from '../../contracts/events.ts';
import type { ModuleManifest } from '../../contracts/module.ts';
import { SERVICE_OWNERS, type Services } from '../../contracts/services.ts';
import { MODULE_KEYS, type GateId, type ModuleKey } from '../../contracts/vocab.ts';
import { alertRuleProblems } from '../alerts/rules.ts';
import { dataRightsProblems } from '../dataRights/index.ts';
import { PROVIDER_OWNERS } from '../lender-access/service.ts';
import { ADVERSE_OUTCOMES, QUEUE_OWNERS } from '../reviews/service.ts';

const GATE_IDS = new Set<string>(['G01', 'G02', 'G03', 'G04', 'G05', 'G06', 'G07', 'G08', 'G09', 'G10', 'G11',
  'NN01', 'NN02', 'NN03', 'NN04', 'NN05', 'NN06', 'NN07', 'NN08', 'NN09', 'NN10', 'NN11', 'NN12'] satisfies GateId[]);
const nameOf = (key: ModuleKey, what: string): RegExp => new RegExp(`^${key}\\.[a-z][a-z0-9_]*$`);

export function manifestProblems(manifests: readonly ModuleManifest[]): string[] {
  const p: string[] = [];
  const keys = manifests.map((m) => m.key);
  if (keys.join(',') !== MODULE_KEYS.join(',')) p.push(`registry must list the 8 modules in MODULE_KEYS order (got ${keys.join(', ')})`);
  const seenJobs = new Set<string>();
  const seenHandlers = new Set<string>();
  const seenQueues = new Map<string, string>();
  const seenProviders = new Map<string, string>();
  const seenCards = new Set<string>();
  const seenPanels = new Set<string>();
  for (const m of manifests) {
    if (!m.title || m.specRefs.length === 0) p.push(`manifest ${m.key}: title and specRefs are required`);
    for (const k of Object.keys(m.services ?? {}) as (keyof Services)[]) {
      if (!(k in SERVICE_OWNERS)) p.push(`manifest ${m.key}: unknown service ${String(k)}`);
      else if (SERVICE_OWNERS[k] !== m.key) p.push(`manifest ${m.key} provides ${String(k)}, owned by ${SERVICE_OWNERS[k]}`);
    }
    for (const j of m.jobs ?? []) {
      if (!nameOf(m.key, 'job').test(j.name)) p.push(`job ${j.name}: the name must be '${m.key}.<name>'`);
      if (seenJobs.has(j.name)) p.push(`job ${j.name} declared twice`);
      seenJobs.add(j.name);
      if (j.plane !== 'data' && j.plane !== 'control') p.push(`job ${j.name}: plane must be 'data' or 'control'`);
    }
    for (const h of m.eventHandlers ?? []) {
      if (!nameOf(m.key, 'handler').test(h.id)) p.push(`event handler ${h.id}: the id must be '${m.key}.<handler>'`);
      if (seenHandlers.has(h.id)) p.push(`event handler ${h.id} declared twice`);
      seenHandlers.add(h.id);
      if (!(h.event in EVENT_PRODUCERS)) p.push(`event handler ${h.id}: unknown event ${String(h.event)}`);
    }
    for (const r of m.reviewHandlers ?? []) {
      if (QUEUE_OWNERS[r.queue] !== m.key) p.push(`review handler for queue ${r.queue} belongs to ${QUEUE_OWNERS[r.queue] ?? '?'}, not ${m.key}`);
      const prev = seenQueues.get(r.queue);
      if (prev) p.push(`review queue ${r.queue} has two handlers (${prev}, ${m.key})`);
      seenQueues.set(r.queue, m.key);
      for (const o of r.outcomes) {
        if (ADVERSE_OUTCOMES[r.queue]?.includes(o.code) && !o.adverse) p.push(`review queue ${r.queue}: outcome ${o.code} is adverse (two reviewers)`);
      }
    }
    for (const s of m.scopedDataProviders ?? []) {
      if (PROVIDER_OWNERS[s.scopeType] !== m.key) p.push(`scoped-data provider ${s.scopeType} belongs to ${PROVIDER_OWNERS[s.scopeType] ?? '?'}, not ${m.key}`);
      const prev = seenProviders.get(s.scopeType);
      if (prev) p.push(`scoped-data provider ${s.scopeType} declared by ${prev} and ${m.key}`);
      seenProviders.set(s.scopeType, m.key);
    }
    for (const c of m.homeCards ?? []) {
      if (!nameOf(m.key, 'card').test(c.id) || seenCards.has(c.id)) p.push(`home card ${c.id}: duplicate or not '${m.key}.<id>'`);
      seenCards.add(c.id);
      if (![1, 2, 3, 4, 5].includes(c.slot)) p.push(`home card ${c.id}: slot must be 1-5`);
    }
    for (const s of m.supportPanels ?? []) {
      if (!nameOf(m.key, 'panel').test(s.id) || seenPanels.has(s.id)) p.push(`support panel ${s.id}: duplicate or not '${m.key}.<id>'`);
      seenPanels.add(s.id);
    }
    for (const g of m.gateChecks ?? []) if (!GATE_IDS.has(g.gateId)) p.push(`gate check of ${m.key}: unknown gate ${String(g.gateId)}`);
  }
  p.push(...alertRuleProblems(manifests.flatMap((m) => (m.alertRules ?? []).map((rule) => ({ owner: m.key, rule })))));
  p.push(...dataRightsProblems(manifests));
  return p;
}
