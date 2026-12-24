// Request language (DESIGN §27.7): Spanish is the product language and the default; English is a display twin for
// visitors who choose it. The language lives in an AsyncLocalStorage set by languageMiddleware, so copy objects made
// with localized() resolve per request without threading a parameter through every component.
// Stored or sent text never depends on it: consent ledger texts, step-up summaries, audit rows and WhatsApp/SMS
// messages keep using the Spanish sources (copy.es.ts, i18n/es.ts) directly.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context, MiddlewareHandler } from 'hono';
import type { AppEnv } from '../../contracts/http.ts';
import { COOKIES, readCookie, writeCookie } from '../http/cookies.ts';

export type Lang = 'es' | 'en';
export const LANGS: readonly Lang[] = ['es', 'en'];
export const LANG_COOKIE_MAX_AGE_S = 34_560_000; // 400 days, like the device cookie

const als = new AsyncLocalStorage<Lang>();

/** The language of the current request ('es' outside a request). */
export function currentLang(): Lang {
  return als.getStore() ?? 'es';
}

/** Runs fn with a fixed language (tests, and Spanish-only work started from an English request). */
export function withLang<T>(lang: Lang, fn: () => T): T {
  return als.run(lang, fn);
}

/** es or en by the current request. */
export function pick<T>(es: T, en: T): T {
  return currentLang() === 'en' ? en : es;
}

/** Same keys as T, any string values: the shape an English twin must have. */
export type Twin<T> =
  T extends string ? string
  : T extends number | boolean | null | undefined ? T
  : T extends (...a: infer A) => infer R ? (...a: A) => Twin<R>
  : T extends readonly (infer U)[] ? readonly Twin<U>[]
  : T extends object ? { readonly [K in keyof T]: Twin<T[K]> }
  : T;

type Tree = Record<PropertyKey, unknown>;
const isBranch = (v: unknown): v is Tree => typeof v === 'object' && v !== null;

/**
 * A copy object that reads from `es` or `en` at each property access, by the current request language. Nested
 * objects are proxies too, so `const T = COPY.share` at module level still resolves per request.
 */
export function localized<T extends object>(es: T, en: Twin<T>): T {
  const cache = new Map<string, unknown>();
  const at = (root: unknown, path: readonly PropertyKey[]): unknown => path.reduce<unknown>((o, k) => (isBranch(o) ? o[k] : undefined), root);
  const node = (path: readonly PropertyKey[]): unknown => {
    const key = path.map(String).join('\u0000');
    const hit = cache.get(key);
    if (hit) return hit;
    const target = at(es, path) as Tree;
    const side = (): Tree => {
      const v = at(currentLang() === 'en' ? en : es, path);
      return (isBranch(v) ? v : target);
    };
    const p = new Proxy(target, {
      get(_t, k) {
        const v = side()[k];
        return isBranch(v) && typeof k !== 'symbol' ? node([...path, k]) : v;
      },
      has: (_t, k) => k in side(),
      ownKeys: () => Reflect.ownKeys(side()),
      getOwnPropertyDescriptor: (_t, k) => {
        const d = Reflect.getOwnPropertyDescriptor(side(), k);
        return d ? { ...d, configurable: true } : undefined;
      },
    });
    cache.set(key, p);
    return p;
  };
  return node([]) as T;
}

// ── stored Spanish text shown in English ──────────────────────────────────────────────────────────────────────
const storedEn = new Map<string, string>();
/** Registers the English display of a Spanish text that is stored as-is (for example a step-up summary). */
export function registerStoredText(es: string, en: string): void {
  storedEn.set(es, en);
}
/** A stored Spanish text in the request language (unknown texts are shown as stored). */
export function storedText(es: string): string {
  return currentLang() === 'en' ? storedEn.get(es) ?? es : es;
}

// ── resolution and the toggle ─────────────────────────────────────────────────────────────────────────────────
const isLang = (v: string | undefined | null): v is Lang => v === 'es' || v === 'en';

/** cookie > Accept-Language (first supported tag wins) > es. */
export function resolveLang(cookie: string | undefined, acceptLanguage: string | undefined): Lang {
  if (isLang(cookie)) return cookie;
  if (acceptLanguage) {
    const tags = acceptLanguage.split(',').map((part, i) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = params.map((s) => s.trim()).find((s) => s.startsWith('q='));
      return { base: tag.toLowerCase().split('-')[0] ?? '', q: q ? Number(q.slice(2)) || 0 : 1, i };
    }).filter((t) => t.q > 0).sort((a, b) => b.q - a.q || a.i - b.i);
    for (const t of tags) if (isLang(t.base)) return t.base;
  }
  return 'es';
}

/**
 * The toggle link: this request's query with ?lang= set, relative to the current path. Without the path, a 403 and a
 * 404 page stay byte-identical (no existence leak, §19.7).
 */
export function langSwitchHref(c: Context<AppEnv>, lang: Lang): string {
  const q = new URL(c.req.url).searchParams;
  q.set('lang', lang);
  return `?${q.toString()}`;
}

/**
 * GET ?lang=es|en stores the choice in a cookie and redirects (303) to the same URL without the parameter, so route
 * query schemas stay strict. Every other request runs inside the resolved language.
 */
export function languageMiddleware(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const asked = c.req.method === 'GET' ? c.req.query('lang') : undefined;
    if (asked !== undefined) {
      const u = new URL(c.req.url);
      u.searchParams.delete('lang');
      if (isLang(asked)) writeCookie(c, COOKIES.lang, asked, { sameSite: 'Lax', maxAgeS: LANG_COOKIE_MAX_AGE_S });
      const qs = u.searchParams.toString();
      return c.redirect(`${u.pathname}${qs ? `?${qs}` : ''}`, 303);
    }
    const lang = resolveLang(readCookie(c, COOKIES.lang), c.req.header('accept-language'));
    c.header('content-language', lang === 'en' ? 'en' : 'es-BO');
    c.header('vary', 'Accept-Language, Cookie', { append: true });
    await als.run(lang, next);
  };
}
