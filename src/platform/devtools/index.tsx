// Devtools (§22.6): 127.0.0.1:3900, LAUNCH_MODE=dev only (the edge never builds the app otherwise and the listener
// refuses any other mode). Pages: / (index), /outbox (the dev outbox JSONL with clickable short links + a simulated
// inbound WhatsApp message), /reloj (moves the app clock forward), /personas (personas, states, invite links written
// by `npm run seed`), /kyc (mock scenarios), /webhooks (webhook outbox + mock receiver log), /trabajos ("run now" for
// any job) and /m/<key>/… (module devtools, mounted by createPlatform). It never shows keys, PINs or OTPs except the
// dev outbox text itself. Forms are CSRF-protected with the devtools pre-auth flow cookie (`__Host-dt_flow`).
import fs from 'node:fs';
import path from 'node:path';
import type { Context } from 'hono';
import type { Child } from 'hono/jsx';
import type { MessagingProvider } from '../../contracts/adapters.ts';
import type { AppEnv } from '../../contracts/http.ts';
import { PERSONAS } from '../../contracts/personas.ts';
import type { PlaneHandle } from '../../contracts/platform.ts';
import { ROUTES, type RouteDef } from '../../contracts/routes.ts';
import { isAdjustableClock, OffsetClock, type PlatformClock } from '../clock/index.ts';
import { sql } from '../db/sql.ts';
import type { HttpApp, SessionLayer } from '../http/app.ts';
import { validated } from '../http/context.ts';
import { FLOW_COOKIES, ensureFlow, flowBinding } from '../http/flow.ts';
import { renderPage } from '../http/views.tsx';
import { formatDateTimeEs } from '../i18n/es.ts';
import type { RunReport, Scheduler } from '../jobs/scheduler.ts';
import type { OutboxEntry } from '../notify/outbox.ts';
import { Csrf } from '../ui/components.tsx';
import { Document } from '../ui/layouts.tsx';
import { v } from '../validation/index.ts';

const SPEC = FLOW_COOKIES.devtools as NonNullable<typeof FLOW_COOKIES.devtools>;

/** Devtools session layer: no accounts; GET pages get a flow cookie so their forms carry a bound CSRF token. */
export function devtoolsSession(hmac: (d: Buffer) => Buffer): SessionLayer {
  return {
    middleware: async (c, next) => {
      if (c.req.method === 'GET' || c.req.method === 'HEAD') ensureFlow(c, SPEC, hmac);
      await next();
    },
    csrfBinding: (c) => flowBinding(c, SPEC),
  };
}

export const DEVTOOLS_PAGES: readonly { route: RouteDef; label: string; hint: string }[] = [
  { route: ROUTES.devtools.outbox, label: 'Mensajes', hint: 'WhatsApp, SMS y correos enviados (outbox) y mensaje entrante simulado' },
  { route: ROUTES.devtools.clock, label: 'Reloj', hint: 'adelanta la hora de la aplicación' },
  { route: ROUTES.devtools.personas, label: 'Personas', hint: 'personas sintéticas, estados y enlaces de invitación' },
  { route: ROUTES.devtools.kyc, label: 'KYC', hint: 'escenarios del proveedor simulado' },
  { route: ROUTES.devtools.webhooks, label: 'Webhooks', hint: 'cola de webhooks y registro del receptor simulado' },
  { route: ROUTES.devtools.jobs, label: 'Trabajos', hint: 'ejecutar cualquier trabajo ahora' },
];

export function LayoutDevtools(p: { c: Context<AppEnv>; title: string; children?: Child }) {
  const header = (
    <header class="top">
      <a class="brand" href={ROUTES.devtools.home.path}>Perfil Alto · herramientas</a>
      <nav class="nav" aria-label="Herramientas">
        <ul>{DEVTOOLS_PAGES.map((x) => <li><a href={x.route.path} {...(p.c.req.path === x.route.path ? { 'aria-current': 'page' } : {})}>{x.label}</a></li>)}</ul>
      </nav>
    </header>
  );
  return <Document c={p.c} title={p.title} appClass="app-devtools" header={header}>{p.children}</Document>;
}

/** GET / (registered by the edge, so the listener answers even before createPlatform mounts the rest). */
export function devtoolsHome(c: Context<AppEnv>): Promise<Response> {
  return renderPage(c, (
    <LayoutDevtools c={c} title="Herramientas de desarrollo">
      <h1>Herramientas de desarrollo</h1>
      <p>Solo en LAUNCH_MODE=dev, en 127.0.0.1. Datos sintéticos.</p>
      <ul class="list">{DEVTOOLS_PAGES.map((x) => <li><a href={x.route.path}>{x.label}</a> — {x.hint}</li>)}</ul>
    </LayoutDevtools>));
}

export interface DevtoolsDeps {
  clock: PlatformClock;
  scheduler: Scheduler;
  webPlane: () => PlaneHandle;
  /** The dev outbox file (var/<web plane>/outbox.jsonl). */
  outboxFile: string;
  varDir: string;
  webOrigin: () => string;
  provider: MessagingProvider;
  /** The web listener app (in-process delivery of the simulated inbound WhatsApp message). */
  webApp: HttpApp;
  launchMode: 'dev' | 'staging' | 'pilot';
}

/** Last `max` JSON lines of a file, newest first (missing file ⇒ []). Bad lines are skipped. */
export function readJsonlTail<T>(file: string, max = 200): T[] {
  if (!fs.existsSync(file)) return [];
  const out: T[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as T); } catch { /* skip */ }
  }
  return out.slice(-max).reverse();
}

const SHORT_LINK = /(https?:\/\/[A-Za-z0-9.:[\]-]+\/r\/[0-9A-Za-z]{8})/g;

/** Message text with the short links as anchors (Hono JSX escapes the rest). */
function LinkedText(p: { text: string }) {
  const parts = p.text.split(SHORT_LINK);
  return <span class="msg">{parts.map((x, i) => (i % 2 === 1 ? <a href={x}>{x}</a> : x))}</span>;
}

const KYC_SCENARIOS: readonly { code: string; result: string; outcome: string }[] = [
  { code: 'pass', result: 'documento 0,96 auténtico · prueba de vida 0,97 · rostro 0,95', outcome: 'verified' },
  { code: 'low_confidence', result: 'rostro 0,72', outcome: 'review (LOW_FACE_SCORE)' },
  { code: 'fail_liveness', result: 'prueba de vida 0,10 (suplantación)', outcome: 'retry con desafío activo; segundo fallo ⇒ review (LIVENESS_FAILED_TWICE)' },
  { code: 'fail_document', result: 'documento 0,41 sospechoso', outcome: 'review (DOC_SUSPICIOUS)' },
  { code: 'duplicate_ci', result: 'CI extraído = CI de otra persona', outcome: 'review (DUPLICATE_CI) + caso de duplicado' },
  { code: 'duplicate_face', result: 'grupo facial = el de otra persona', outcome: 'review (DUPLICATE_FACE) + caso de duplicado' },
  { code: 'high_risk', result: 'riesgo alto del proveedor', outcome: 'desafío activo, luego pass' },
  { code: 'vendor_timeout', result: '3 tiempos de espera (20 s)', outcome: 'review (VENDOR_TIMEOUT)' },
  { code: 'minor', result: 'fecha de nacimiento ⇒ 17 años', outcome: 'review (UNDERAGE)' },
];

/** Invite links written by `npm run seed` (dev only): var/seed/invite-links.json. */
export const inviteLinksFile = (varDir: string): string => path.join(varDir, 'seed', 'invite-links.json');
export interface InviteLink { persona: string; email: string; url: string; expires_at: string }

function readInviteLinks(varDir: string): InviteLink[] {
  try { return JSON.parse(fs.readFileSync(inviteLinksFile(varDir), 'utf8')) as InviteLink[]; } catch { return []; }
}

const ADVANCES = ['1h', '24h', '72h', '7d', '30d'] as const;

const form = (c: Context<AppEnv>, action: string, children: Child, label: string) => (
  <form method="post" action={action} class="inline">
    <Csrf c={c} />
    {children}
    <button type="submit">{label}</button>
  </form>
);

export function registerDevtools(h: HttpApp, d: DevtoolsDeps): void {
  const r = h.routes('foundation');

  // /outbox
  r.get(ROUTES.devtools.outbox, { guard: 'public' }, async (c) => {
    const entries = readJsonlTail<OutboxEntry>(d.outboxFile, 300);
    return renderPage(c, (
      <LayoutDevtools c={c} title="Mensajes">
        <h1>Mensajes enviados</h1>
        <p class="hint">Archivo: var/…/outbox.jsonl (destinatario enmascarado). Los enlaces cortos se abren en el teléfono de prueba.</p>
        {entries.length === 0 ? <p>Todavía no hay mensajes.</p> : (
          <table class="table">
            <thead><tr><th>Hora</th><th>Canal</th><th>Para</th><th>Plantilla</th><th>Estado</th><th>Texto</th></tr></thead>
            <tbody>{entries.map((e) => (
              <tr><td>{formatDateTimeEs(new Date(e.at))}</td><td>{e.channel}</td><td>{e.to_masked}</td><td>{e.template} v{e.version}</td>
                <td>{e.status}</td><td><LinkedText text={e.text} /></td></tr>))}</tbody>
          </table>)}
        <h2>Simular mensaje de WhatsApp entrante</h2>
        <form method="post" action={ROUTES.devtools.outbox.path}>
          <Csrf c={c} />
          <div class="field"><label for="from">Desde (teléfono)</label><input id="from" name="from" inputmode="tel" required value="+59170000001" /></div>
          <div class="field"><label for="text">Texto</label><textarea id="text" name="text" required maxlength={1000}>RECLAMO</textarea></div>
          <button type="submit">Enviar a /hooks/whatsapp</button>
        </form>
      </LayoutDevtools>));
  });
  r.post(ROUTES.devtools.outbox, { guard: 'public', schema: { body: v.object({ from: v.phoneBo(), text: v.longText({ max: 1000 }) }) } }, async (c) => {
    const { from, text } = validated<{ from: string; text: string }>(c).body;
    const signer = (d.provider as Partial<{ sign(b: string): string }>).sign;
    let status: number | null = null;
    if (typeof signer === 'function') {
      const body = JSON.stringify({ from, text, id: `devtools_${Date.now().toString(36)}`, at: d.clock.now().toISOString() });
      const res = await d.webApp.app.request(`${d.webOrigin()}${ROUTES.web.hookWhatsapp.path}`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-mock-signature': signer.call(d.provider, body) }, body,
      }, { incoming: { socket: { remoteAddress: '127.0.0.1' } } });
      status = res.status;
    }
    return renderPage(c, (
      <LayoutDevtools c={c} title="Mensaje entrante">
        <h1>Mensaje entrante simulado</h1>
        <p>{status === null ? 'El proveedor configurado no es el simulado: no se puede firmar.' : `Respuesta de /hooks/whatsapp: ${status}${status === 404 ? ' (la ruta es del módulo selfservice y aún no existe)' : ''}.`}</p>
        <p><a href={ROUTES.devtools.outbox.path}>Volver a mensajes</a></p>
      </LayoutDevtools>));
  });

  // /reloj
  r.get(ROUTES.devtools.clock, { guard: 'public' }, async (c) => {
    const now = d.clock.now();
    const adjustable = isAdjustableClock(d.clock) && d.launchMode !== 'pilot';
    const offset = d.clock instanceof OffsetClock ? d.clock.offsetMs() : null;
    return renderPage(c, (
      <LayoutDevtools c={c} title="Reloj">
        <h1>Reloj de la aplicación</h1>
        <p>Ahora (La Paz): <strong>{formatDateTimeEs(now)}</strong> · {now.toISOString()}</p>
        {offset !== null ? <p>Adelanto acumulado: {Math.round(offset / 60_000)} min (se guarda en var/devtools/clock.json).</p> : null}
        {adjustable ? (
          <div class="actions">{ADVANCES.map((a) => form(c, ROUTES.devtools.clock.path, <input type="hidden" name="advance" value={a} />, `Adelantar ${a}`))}</div>
        ) : <p>Este reloj no se puede mover.</p>}
        <p class="hint">El reloj solo avanza. Cada transacción recibe la hora como claim `now`, así app_now() la sigue. Luego ejecuta los trabajos en <a href={ROUTES.devtools.jobs.path}>Trabajos</a>.</p>
      </LayoutDevtools>));
  });
  r.post(ROUTES.devtools.clock, { guard: 'public', schema: { body: v.object({ advance: v.enumOf(ADVANCES) }) } }, async (c) => {
    if (d.launchMode === 'pilot' || !isAdjustableClock(d.clock)) return c.text('refused', 403);
    d.clock.advance(validated<{ advance: (typeof ADVANCES)[number] }>(c).body.advance);
    return c.redirect(ROUTES.devtools.clock.path, 303);
  });

  // /personas
  r.get(ROUTES.devtools.personas, { guard: 'public' }, async (c) => {
    const invites = readInviteLinks(d.varDir);
    return renderPage(c, (
      <LayoutDevtools c={c} title="Personas">
        <h1>Personas sintéticas</h1>
        <h2>Clientes</h2>
        <table class="table">
          <thead><tr><th>Persona</th><th>Teléfono</th><th>Escenario KYC</th><th>Estado sembrado</th></tr></thead>
          <tbody>{Object.entries(PERSONAS.borrowers).map(([k, b]) => <tr><td>{k} · {b.fullName}</td><td>{b.phone}</td><td>{b.kycScenario}</td><td>{b.state}</td></tr>)}</tbody>
        </table>
        <p class="hint">El PIN de desarrollo está en src/contracts/personas.ts; esta página no lo muestra.</p>
        <h2>Usuarios de organizaciones</h2>
        <table class="table">
          <thead><tr><th>Persona</th><th>Correo</th><th>Roles</th><th>Organización</th><th>Invitación</th></tr></thead>
          <tbody>{Object.entries(PERSONAS.orgUsers).map(([k, u]) => {
            const inv = invites.find((i) => i.persona === k);
            return <tr><td>{k} · {u.label}</td><td>{u.email}</td><td>{u.roles.join(', ')}</td><td>{u.org}</td>
              <td>{inv ? <a href={inv.url}>enrolar llave</a> : '—'}</td></tr>;
          })}</tbody>
        </table>
        {invites.length === 0 ? <p class="hint">Sin enlaces: ejecuta npm run seed (o npm run setup).</p> : null}
      </LayoutDevtools>));
  });

  // /kyc
  r.get(ROUTES.devtools.kyc, { guard: 'public' }, async (c) => renderPage(c, (
    <LayoutDevtools c={c} title="KYC">
      <h1>Proveedor KYC simulado</h1>
      <p>El escenario sale de la persona (kycScenario) o del campo mock_scenario del módulo onboarding (solo dev y pruebas). El simulador no mira los píxeles.</p>
      <table class="table">
        <thead><tr><th>mock_scenario</th><th>Resultado del proveedor</th><th>Decisión automática</th></tr></thead>
        <tbody>{KYC_SCENARIOS.map((s) => <tr><td><code>{s.code}</code></td><td>{s.result}</td><td>{s.outcome}</td></tr>)}</tbody>
      </table>
    </LayoutDevtools>)));

  // /webhooks
  r.get(ROUTES.devtools.webhooks, { guard: 'public' }, async (c) => {
    const rows = await d.webPlane().db.withRole('app_system', { request_id: c.var.requestId, job: 'devtools.webhooks' }, (tx) =>
      tx.query<{ id: string; event_type: string; consent_seq: number; status: string; attempts: number; last_status_code: number | null; created_at: Date; delivered_at: Date | null }>(sql`
        SELECT id, event_type, consent_seq, status, attempts, last_status_code, created_at, delivered_at
          FROM webhook_outbox ORDER BY created_at DESC LIMIT 100`));
    const received = readJsonlTail<Record<string, unknown>>(path.join(d.varDir, 'mock-bancoa', 'events.jsonl'), 100);
    return renderPage(c, (
      <LayoutDevtools c={c} title="Webhooks">
        <h1>Webhooks</h1>
        <h2>Cola (webhook_outbox)</h2>
        {rows.length === 0 ? <p>Sin webhooks.</p> : (
          <table class="table">
            <thead><tr><th>Creado</th><th>Tipo</th><th>Orden</th><th>Estado</th><th>Intentos</th><th>Último código</th><th>Entregado</th></tr></thead>
            <tbody>{rows.map((w) => <tr><td>{formatDateTimeEs(w.created_at)}</td><td>{w.event_type}</td><td>{w.consent_seq}</td><td>{w.status}</td>
              <td>{w.attempts}</td><td>{w.last_status_code ?? '—'}</td><td>{w.delivered_at ? formatDateTimeEs(w.delivered_at) : '—'}</td></tr>)}</tbody>
          </table>)}
        <h2>Receptor simulado (var/mock-bancoa/events.jsonl)</h2>
        {received.length === 0 ? <p>Sin eventos recibidos (npm run mock:bancoa).</p> : (
          <ul class="list">{received.map((e) => <li><code>{String(e['id'] ?? '')}</code> {String(e['type'] ?? '')} {String(e['received_at'] ?? e['created_at'] ?? '')}</li>)}</ul>)}
      </LayoutDevtools>));
  });

  // /trabajos
  r.get(ROUTES.devtools.jobs, { guard: 'public' }, async (c) => {
    const jobs = [...d.scheduler.jobs()].sort((a, b) => (a.name < b.name ? -1 : 1));
    return renderPage(c, (
      <LayoutDevtools c={c} title="Trabajos">
        <h1>Trabajos</h1>
        <table class="table">
          <thead><tr><th>Trabajo</th><th>Plano</th><th>Calendario</th><th></th></tr></thead>
          <tbody>{jobs.map((j) => <tr><td><code>{j.name}</code></td><td>{j.plane}</td><td><code>{JSON.stringify(j.schedule)}</code></td>
            <td>{form(c, ROUTES.devtools.jobs.path, <input type="hidden" name="job" value={j.name} />, 'Ejecutar ahora')}</td></tr>)}</tbody>
        </table>
      </LayoutDevtools>));
  });
  r.post(ROUTES.devtools.jobs, { guard: 'public', schema: { body: v.object({ job: v.string({ max: 80, pattern: /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/ }) }) } }, async (c) => {
    const { job } = validated<{ job: string }>(c).body;
    let reports: RunReport[] = [];
    let error: string | null = null;
    if (!d.scheduler.jobs().some((j) => j.name === job)) error = 'Trabajo desconocido.';
    else {
      try { reports = await d.scheduler.runNow(job, { runKey: `devtools:${d.clock.now().toISOString()}` }); }
      catch (e) { error = e instanceof Error ? e.name : 'error'; }
    }
    return renderPage(c, (
      <LayoutDevtools c={c} title="Trabajo ejecutado">
        <h1><code>{job}</code></h1>
        {error ? <p class="error" role="alert">{error}</p> : (
          <table class="table">
            <thead><tr><th>Plano</th><th>Clave</th><th>Resultado</th><th>Estadísticas</th></tr></thead>
            <tbody>{reports.map((x) => <tr><td>{x.plane}</td><td><code>{x.runKey}</code></td><td>{x.status}{x.error ? ` (${x.error})` : ''}</td>
              <td><code>{JSON.stringify(x.stats ?? {})}</code></td></tr>)}</tbody>
          </table>)}
        <p><a href={ROUTES.devtools.jobs.path}>Volver a trabajos</a></p>
      </LayoutDevtools>));
  });
}

/** Persisted clock offset of the dev server (var/devtools/clock.json). */
export const clockOffsetFile = (varDir: string): string => path.join(varDir, 'devtools', 'clock.json');

export function readClockOffset(varDir: string): number {
  try {
    const j = JSON.parse(fs.readFileSync(clockOffsetFile(varDir), 'utf8')) as { offset_ms?: unknown };
    return typeof j.offset_ms === 'number' && Number.isSafeInteger(j.offset_ms) && j.offset_ms >= 0 ? j.offset_ms : 0;
  } catch { return 0; }
}

export function writeClockOffset(varDir: string, offsetMs: number): void {
  const f = clockOffsetFile(varDir);
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  fs.writeFileSync(f, JSON.stringify({ offset_ms: offsetMs }), { mode: 0o600 });
}
