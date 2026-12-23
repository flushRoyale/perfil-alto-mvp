// src/contracts/module.ts
import type { MiddlewareHandler, Context } from 'hono';
import type { Child } from 'hono/jsx';
import type { AppEnv, BorrowerCtx, OrgUserCtx, ApiRouteDef, PageRouteMeta } from './http.ts';
import type { PlatformServices, Tx, PlaneHandle, ControlPlaneHandle, Logger, Clock } from './platform.ts';
import type { Services, ServiceFactories } from './services.ts';
import type { DomainEventName, DomainEvent } from './events.ts';
import type { RouteDef } from './routes.ts';
import type {
  ReviewQueue, ScopeType, ScopeTier, OutboundScope, NotificationTemplateId, SafeParamKind, AuditCategory,
  AlertCode, AlertSeverity, GateId, ModuleKey,
} from './vocab.ts';
import type { BorrowerId, LenderId, ConsentId, ApplicantId, OrgUserId, Uuid, ReviewItemId } from './primitives.ts';
import type { PERSONAS, BorrowerPersonaKey } from './personas.ts';

export type View = Child;                                     // Hono JSX output

/** One per module: src/modules/<key>/index.ts → `export const manifest: ModuleManifest`. */
export interface ModuleManifest {
  key: ModuleKey;
  title: string;
  specRefs: readonly string[];                                // e.g. ['§1.4 F', 'F2', 'NN-9']
  /** Page routes per app kind. Every path must be a ROUTES constant owned by this module (boot check). */
  routes: Partial<Record<'web' | 'partner' | 'console', RouteRegistrar>>;
  /** Lender API v0 routes (deny-by-default declarations, §8.1). Only `lender` provides these. */
  apiRoutes?: readonly ApiRouteDef[];
  /** Implementations of the services this module owns (SERVICE_OWNERS, §20.4). */
  services?: Partial<ServiceFactories>;
  jobs?: readonly JobDef[];
  eventHandlers?: readonly EventHandlerDef[];
  reviewHandlers?: readonly ReviewHandler[];
  scopedDataProviders?: readonly ScopedDataProvider[];
  homeCards?: readonly HomeCardProvider[];
  supportPanels?: readonly SupportPanelProvider[];
  notificationTemplates?: readonly NotificationTemplate[];
  auditActions?: readonly AuditActionDef[];
  alertRules?: readonly AlertRule[];
  gateChecks?: readonly GateCheck[];
  dataRights?: DataRightsContributor;
  seed?: SeedHook;
  /** Dev-only routes on the devtools listener (127.0.0.1, LAUNCH_MODE=dev), mounted under /m/<key>. */
  devtools?: RouteRegistrar;
}

/** Registers routes through the foundation builder, which records metadata (route inventory, audit flags, guards). */
export type RouteRegistrar = (r: RouteBuilder, ctx: ModuleContext) => void;
export type Handler = MiddlewareHandler<AppEnv>;
export interface RouteBuilder {
  get(route: RouteDef, meta: PageRouteMeta, ...handlers: Handler[]): void;
  post(route: RouteDef, meta: PageRouteMeta, ...handlers: Handler[]): void;
  patch(route: RouteDef, meta: PageRouteMeta, ...handlers: Handler[]): void;
  head(route: RouteDef, meta: PageRouteMeta, ...handlers: Handler[]): void;
  /** Serves files from src/modules/<key>/static at /static/m/<key>/ (hashed names). */
  static(): void;
}
export interface ModuleContext {
  key: ModuleKey;
  platform: PlatformServices;
  services: Services;                                         // real or fake, resolved by the registry
  log: Logger;
  config: Readonly<Record<string, unknown>>;                  // the module's `modules.<key>.*` config subtree
}

// ── jobs ──────────────────────────────────────────────────────────────────────────────────────────
export type Every = `${number}s` | `${number}m` | `${number}h`;
export type JobSchedule =
  | { every: Every }
  | { cron: string }                                          // 5-field cron, America/La_Paz
  | { onEvent: readonly DomainEventName[]; debounce?: Every } // per-subject debounce
  | { queue: true; every: Every };                            // polls DB state (e.g. documents.process)
export interface JobDef {
  name: string;                                               // '<module key>.<name>' (boot check: prefix = owner), unique; §3.5 table
  schedule: JobSchedule;
  plane: 'data' | 'control';
  runKey(ctx: { now: Date; event?: DomainEvent }): string;    // job_runs(job, run_key) idempotency
  run(ctx: JobContext): Promise<JobResult>;
  timeoutMs?: number;                                         // default 60 000
}
export interface JobContext {
  runKey: string; now: Date; signal: AbortSignal; event?: DomainEvent;
  plane: PlaneHandle; control: ControlPlaneHandle;
  platform: PlatformServices; services: Services; log: Logger;
}
export interface JobResult { stats?: Readonly<Record<string, number>> }

// ── domain events ─────────────────────────────────────────────────────────────────────────────────
export interface EventHandlerDef<N extends DomainEventName = DomainEventName> {
  id: string;                                                 // '<key>.<handler>' → event_consumers.handler
  event: N;
  handle(ev: DomainEvent<N>, ctx: EventContext): Promise<void>;   // idempotent by ev.event_id
}
export interface EventContext { tx: Tx /* app_system */; platform: PlatformServices; services: Services; log: Logger; now: Date }

// ── review queues (§15.5) ─────────────────────────────────────────────────────────────────────────
export interface ReviewOutcomeDef { code: string; adverse: boolean; labelEs: string; reasonCodes?: readonly string[] }
export interface ReviewItemView {
  id: ReviewItemId; queue: ReviewQueue; subjectType: string; subjectId: Uuid; borrowerId: BorrowerId;
  priority: number; reasonCodes: readonly string[];
  status: 'open' | 'assigned' | 'awaiting_second' | 'resolved';
  firstDecision: { reviewerId: OrgUserId; outcome: string; at: Date } | null;
  slaDueAt: Date | null; createdAt: Date;
}
export interface ReviewRenderCtx {
  tx: Tx;                                                     // app_staff; claim review_item_id set; access already logged
  item: ReviewItemView; staff: OrgUserCtx; step: 'first' | 'second';
  platform: PlatformServices; services: Services; c: Context<AppEnv>;
}
export interface ReviewApplyCtx {
  tx: Tx;                                                     // app_system; called once, when the item resolves
  item: ReviewItemView; outcome: string; reasonCode: string | null;
  reviewers: readonly OrgUserId[];                            // 1 (non-adverse) or 2 equal decisions (adverse)
  platform: PlatformServices; services: Services;
}
export interface ReviewHandler {
  queue: ReviewQueue;
  outcomes: readonly ReviewOutcomeDef[];                      // adverse ⇒ two-person (trigger review_two_person)
  render(ctx: ReviewRenderCtx): Promise<View>;
  apply(ctx: ReviewApplyCtx): Promise<void>;                  // effects: e.g. write borrower_identity, emit events
  assets?: RouteRegistrar;                                    // e.g. ROUTES.console.reviewDocument / reviewImage
}

// ── lender reads (§7.10 E6) ───────────────────────────────────────────────────────────────────────
export interface LenderReadCtx {
  tx: Tx;                                                     // app_lender; claims consent_id + access_event_id set
  lenderId: LenderId; consentId: ConsentId; borrowerId: BorrowerId; applicantId: ApplicantId;
  scopes: readonly OutboundScope[];                           // consent ∩ route ∩ requested
  channel: 'api' | 'portal';
  query: { termMonths?: number; annualRatePpm?: number };     // ceiling only
  platform: PlatformServices; services: Services;
}
export interface ScopedSection {
  scopeType: ScopeType;
  json: Readonly<Record<string, unknown>>;                    // exact §8.3 shape for this key
  tiers: readonly ScopeTier[];
  flags: readonly string[];
}
export interface ScopedDataProvider {
  scopeType: ScopeType;                                       // identity→onboarding; income/obligations/essentials/business→profile; ceiling/certificate→outputs
  read(ctx: LenderReadCtx): Promise<ScopedSection | null>;    // null ⇒ "Todavía no tiene este dato"
  renderPortal(section: ScopedSection): View;                 // one row block of the §9.4 page; TierBadge on every value
}

// ── borrower home (§10.2) and console support (§15.3) ─────────────────────────────────────────────
export interface BorrowerPageCtx { tx: Tx /* app_borrower */; borrower: BorrowerCtx; c: Context<AppEnv>; platform: PlatformServices; services: Services }
export interface HomeCardProvider {
  id: string;
  slot: 1 | 2 | 3 | 4 | 5;    // 1 pending action · 2 active permissions · 3 profile · 4 outputs/plan · 5 notices
  order: number;
  render(ctx: BorrowerPageCtx): Promise<View | null>;
}
export interface SupportField { key: string; labelEs: string; kind: 'name' | 'ci' | 'phone' | 'amount' | 'dob' | 'text' }
export interface SupportPanelCtx {
  tx: Tx;                                                     // app_staff; support_case_id or emergency_grant_id claim
  borrowerId: BorrowerId; staff: OrgUserCtx; mode: 'masked' | 'emergency';
  unmasked: ReadonlySet<string>;                              // field keys unmasked (and already audited) for this response
  platform: PlatformServices; services: Services;
}
export interface SupportPanelProvider {
  id: string; order: number;
  fields: readonly SupportField[];                            // only these can be unmasked
  render(ctx: SupportPanelCtx): Promise<View | null>;
}

// ── notifications (§17) ───────────────────────────────────────────────────────────────────────────
export interface NotificationTemplate {
  id: NotificationTemplateId;
  version: number;
  channels: readonly ('whatsapp' | 'sms')[];
  params: Readonly<Record<string, SafeParamKind>>;
  text: { whatsapp: string; sms: string; smsShort?: string }; // placeholders {name}; footer appended by foundation
  coalesce?: { windowMinutes: number; key: readonly string[] };   // e.g. DATA_ACCESSED: 30 min per consent
}

// ── audit (§18.1) ─────────────────────────────────────────────────────────────────────────────────
export type AuditAction = `${string}.${string}`;
export interface AuditActionDef {
  action: AuditAction;
  category: AuditCategory;
  visibleToBorrower: boolean;
  requires: readonly ('subject' | 'consent_id' | 'data_scopes' | 'purpose_code' | 'reason_code' | 'resource')[];
  detailKeys: readonly string[];                              // allowed `details` keys (ids/codes/counts)
  borrowerTextEs?: string;                                    // '{actor} vio {scopes} · {when} · Para: {purpose}'
}

// ── alerts (§16) ──────────────────────────────────────────────────────────────────────────────────
export interface AlertHit { dedupeKey: string; subject: Readonly<Record<string, string>>; severity?: AlertSeverity }
export interface AlertRuleContext {
  now: Date; thresholds: Readonly<Record<string, number>>;
  plane: PlaneHandle; control: ControlPlaneHandle;
  cursor: unknown; setCursor(c: unknown): void;               // alert_rule_state
  platform: PlatformServices;
}
export interface AlertRule {
  code: AlertCode;
  title: string;
  defaultSeverity: AlertSeverity;
  thresholds: Readonly<Record<string, number>>;               // defaults; runtime_settings alert.<code>.* override
  every: '1m' | '5m' | '1h' | '1d';
  evaluate(ctx: AlertRuleContext): Promise<readonly AlertHit[]>;
}

// ── launch gates (§21.5) ──────────────────────────────────────────────────────────────────────────
export interface GateCheckResult { pass: boolean; summary: Readonly<Record<string, string | number | boolean>> }
export interface GateCheck { gateId: GateId; title: string; run(ctx: { platform: PlatformServices; services: Services; now: Date }): Promise<GateCheckResult> }

// ── data rights: F5 download and delete (§10.7, §10.13.3) ─────────────────────────────────────────
export interface ExportSection { section: string; data: unknown /* JSON-safe, JCS-compatible */; pdfLinesEs?: readonly string[] }
export interface EraseReport { rowsDeleted: Readonly<Record<string, number>>; objectsDeleted: number; retained: readonly string[] }
export interface DataRightsContributor {
  section: string;                                            // key inside perfilalto.export.v1
  export(tx: Tx /* app_borrower */, borrowerId: BorrowerId): Promise<ExportSection>;
  eraseStep: 3 | 4 | 5 | 6;                                   // deletion-executor step it belongs to (§10.13.3)
  erase(tx: Tx /* app_system */, borrowerId: BorrowerId): Promise<EraseReport>;   // idempotent
}

// ── seeds (§22.2) ─────────────────────────────────────────────────────────────────────────────────
export interface SeedContext {
  personas: typeof PERSONAS;
  plane: PlaneHandle; control: ControlPlaneHandle; clock: Clock;
  platform: PlatformServices; services: Services;
  system<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;                                  // app_system
  asBorrower<T>(persona: BorrowerPersonaKey, fn: (tx: Tx, b: BorrowerCtx) => Promise<T>): Promise<T>;
}
export type SeedHook = (ctx: SeedContext) => Promise<void>;
