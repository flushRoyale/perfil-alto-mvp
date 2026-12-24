// Shared UI components (§24.1 item 14). Every page uses them through the layouts. Rules: no inline <script> and no
// style= (CSP), every input has a <label>, errors are linked with aria-describedby and announced (role="alert"),
// numeric fields use inputmode="numeric", touch targets ≥ 48 px (app.css), icons always with text.
import type { Context } from 'hono';
import type { Child } from 'hono/jsx';
import type { AppEnv } from '../../contracts/http.ts';
import type { Evidence, IconName, ModuleKey, ScopeTier } from '../../contracts/vocab.ts';
import { REPO_ROOT } from '../config/load.ts';
import { staticPath } from '../http/routeBuilder.ts';
import { BUTTONS, errorCodeLabel, formatDate, formatDateTime, formatMoney, formatTime, pick, tierLabel } from '../i18n/index.ts';
import { assetPath } from '../pwa/static.ts';
import { maskValue, type MaskKind } from './mask.ts';
import { Sprite } from './Sprite.tsx';

const TIER_MARK: Readonly<Record<string, string>> = {
  verified: '✓', self_reported: '👤', self_reported_doc: '📎', third_party: '🌐', derived: '🧮', signed: '🔏',
};

/** "✓ Verificado · 01/10/2026" - on every value in the borrower app, the portal and the API pages (§2.3, §10.4). */
export function TierBadge(p: { tier: ScopeTier; evidence?: Evidence | null; at?: Date | null; source?: string }) {
  const key = p.tier === 'self_reported' && p.evidence === 'document_attached' ? 'self_reported_doc' : p.tier;
  const label = tierLabel(p.tier, p.evidence ?? null);
  return (
    <span class={`tier tier-${key.replace(/_/g, '-')}`}>
      <span aria-hidden="true">{TIER_MARK[key] ?? '•'}</span> {label}{p.source ? ` · ${p.source}` : ''}{p.at ? ` · ${formatDate(p.at)}` : ''}
    </span>
  );
}

/** Support view value (§15.3): masked unless explicitly unmasked for this response. */
export function Masked(p: { kind: MaskKind; value: string; unmasked?: boolean; label?: string }) {
  return <span class={p.unmasked ? 'masked unmasked' : 'masked'} {...(p.label ? { 'aria-label': p.label } : {})}>{p.unmasked ? p.value : maskValue(p.kind, p.value)}</span>;
}

/** "🔊 Escuchar" (speak.js reads data-speak with an es-* voice, or plays data-audio; hidden without JS, §10.12). */
export function AudioButton(p: { text: string; audioSrc?: string | null; label?: string; field?: string }) {
  return (
    <button type="button" class="speak js-only" hidden data-speak={p.text} {...(p.audioSrc ? { 'data-audio': p.audioSrc } : {})}
      {...(p.field ? { 'data-field': p.field } : {})}>
      {p.label ?? BUTTONS.listen}
    </button>
  );
}

/** The synchronizer token of this response's session or pre-auth flow (§6.5). Every form has it. */
export function Csrf(p: { c: Context<AppEnv> }) {
  return <input type="hidden" name="_csrf" value={p.c.var.csrfToken ?? ''} />;
}

/** <script src nonce defer> - the only way to load JS (CSP). Foundation files resolve to their hashed name. */
export function Script(p: { c: Context<AppEnv>; src: string; module?: ModuleKey }) {
  const src = p.module ? staticPath(p.module, p.src) : p.src.startsWith('/static/') ? assetPath(REPO_ROOT, p.src.slice('/static/'.length)) : p.src;
  return <script src={src} nonce={p.c.var.nonce} defer></script>;
}

export function Money(p: { centavos: number; class?: string }) {
  return <span class={p.class ?? 'money'}>{formatMoney(p.centavos)}</span>;
}

export function DateTime(p: { at: Date; mode?: 'date' | 'time' | 'datetime' }) {
  const text = p.mode === 'time' ? formatTime(p.at) : p.mode === 'datetime' ? formatDateTime(p.at) : formatDate(p.at);
  return <time datetime={p.at.toISOString()}>{text}</time>;
}

export const PIN_HINT_ES = 'Tapa la pantalla al escribirlo.';
const pinHint = (): string => pick(PIN_HINT_ES, 'Cover the screen while you type it.');

/** 6-digit PIN input (numeric keyboard, never autofilled). */
export function PinPad(p: { name?: string; label: string; error?: string | null; hint?: string; autofocus?: boolean }) {
  const name = p.name ?? 'pin';
  const hint = `${name}-hint`;
  const err = `${name}-error`;
  return (
    <div class="field pinpad">
      <label for={name}>{p.label}</label>
      <input id={name} name={name} type="password" inputmode="numeric" pattern="[0-9]{6}" minlength={6} maxlength={6} autocomplete="off" required
        aria-describedby={p.error ? `${hint} ${err}` : hint} {...(p.autofocus ? { autofocus: true } : {})} />
      <p class="hint" id={hint}>{p.hint ?? pinHint()}</p>
      {p.error ? <p class="error" id={err} role="alert">{p.error}</p> : null}
    </div>
  );
}

/** "Paso 2 de 5" (resumable multi-step flows). */
export function Stepper(p: { current: number; total: number; label?: string }) {
  const label = p.label ?? pick(`Paso ${p.current} de ${p.total}`, `Step ${p.current} of ${p.total}`);
  return (
    <div class="stepper">
      <progress value={p.current} max={p.total} aria-label={label}>{label}</progress>
      <span>{label}</span>
    </div>
  );
}

export function Card(p: { title: string; icon?: IconName; href?: string; action?: string; children?: Child; class?: string }) {
  return (
    <section class={p.class ? `card ${p.class}` : 'card'}>
      <h2>{p.icon ? <Sprite name={p.icon} /> : null}{p.title}</h2>
      {p.children}
      {p.href ? <p><a class="button" href={p.href}>{p.action ?? BUTTONS.continue}</a></p> : null}
    </section>
  );
}

/** Labeled input with hint and error (aria-describedby; errors announced). */
export function Field(p: {
  name: string; label: string; type?: string; value?: string; hint?: string; error?: string | null; required?: boolean;
  inputmode?: 'numeric' | 'tel' | 'text' | 'email' | 'decimal'; autocomplete?: string; maxlength?: number; pattern?: string; placeholder?: string;
}) {
  const ids = [p.hint ? `${p.name}-hint` : '', p.error ? `${p.name}-error` : ''].filter(Boolean).join(' ');
  return (
    <div class={p.error ? 'field invalid' : 'field'}>
      <label for={p.name}>{p.label}</label>
      <input id={p.name} name={p.name} type={p.type ?? 'text'} {...(p.value !== undefined ? { value: p.value } : {})}
        {...(p.inputmode ? { inputmode: p.inputmode } : {})} {...(p.autocomplete ? { autocomplete: p.autocomplete } : {})}
        {...(p.maxlength ? { maxlength: p.maxlength } : {})} {...(p.pattern ? { pattern: p.pattern } : {})}
        {...(p.placeholder ? { placeholder: p.placeholder } : {})} {...(p.required ? { required: true } : {})}
        {...(ids ? { 'aria-describedby': ids } : {})} {...(p.error ? { 'aria-invalid': 'true' } : {})} />
      {p.hint ? <p class="hint" id={`${p.name}-hint`}>{p.hint}</p> : null}
      {p.error ? <p class="error" id={`${p.name}-error`} role="alert">{p.error}</p> : null}
    </div>
  );
}

/** Body of a status page: what happened + what to do next (§10.11). */
export function StatusPage(p: { title: string; message?: string; actionHref?: string; actionLabel?: string; icon?: IconName; children?: Child }) {
  return (
    <section class="status-page">
      <h1>{p.icon ? <Sprite name={p.icon} /> : null}{p.title}</h1>
      {p.message ? <p>{p.message}</p> : null}
      {p.children}
      {p.actionHref ? <p><a class="button" href={p.actionHref}>{p.actionLabel ?? BUTTONS.home}</a></p> : null}
    </section>
  );
}

/** Error page body: only the Spanish message (+ the request code on 500), never error details (§19.7). */
export function ErrorPage(p: { message: string; requestId?: string; homeHref?: string; homeLabel?: string }) {
  return (
    <section class="status-page error-page">
      <h1>{p.message}</h1>
      {p.requestId ? <p class="request-code">{errorCodeLabel()} {p.requestId}</p> : null}
      {p.homeHref ? <p><a class="button" href={p.homeHref}>{p.homeLabel ?? pick('Volver al inicio', 'Back to home')}</a></p> : null}
    </section>
  );
}
