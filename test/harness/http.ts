// HTTP test clients (§21.1): a cookie-jar "browser" over app.request() (in-process, no network) or over real
// listeners, sending the headers a modern browser sends (Origin, Sec-Fetch-Site, User-Agent) and extracting the
// CSRF token from rendered forms.
import type { Hono } from 'hono';
import type { AppEnv } from '../../src/contracts/http.ts';

export interface FakeSocket { remoteAddress?: string; encrypted?: boolean; getPeerCertificate?: () => { raw?: Buffer } | null; authorized?: boolean; getProtocol?: () => string | null }

/** Env for app.request() that looks like @hono/node-server's ({ incoming: { socket } }). */
export const socketEnv = (s: FakeSocket = { remoteAddress: '127.0.0.1' }): { incoming: { socket: FakeSocket } } => ({ incoming: { socket: s } });

export interface BrowserOptions {
  /** Listener origin, e.g. http://localhost:3000 (Host + Origin headers). */
  origin: string;
  userAgent?: string;
  remoteAddress?: string;
  /** Do not send Origin / Sec-Fetch-Site (an old browser or a script). */
  bare?: boolean;
}

type ReqBody = NonNullable<RequestInit['body']>;
const FORM_CSRF = /name="_csrf"\s+value="([^"]+)"|value="([^"]+)"\s+name="_csrf"/;

export interface BrowserResponse { status: number; headers: Headers; text: string; location: string | null; setCookies: string[] }

/** A cookie-jar client for one listener app (in-process). */
export class TestBrowser {
  readonly cookies = new Map<string, string>();
  csrf: string | null = null;
  constructor(private readonly app: Pick<Hono<AppEnv>, 'request'>, readonly o: BrowserOptions) {}

  get userAgent(): string { return this.o.userAgent ?? 'Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36'; }

  cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async request(method: string, path: string, o: { headers?: Record<string, string>; body?: ReqBody; form?: Record<string, string>; json?: unknown; csrf?: boolean } = {}): Promise<BrowserResponse> {
    const url = new URL(path, this.o.origin);
    const headers: Record<string, string> = { 'user-agent': this.userAgent, accept: 'text/html', host: url.host };
    const cookie = this.cookieHeader();
    if (cookie) headers.cookie = cookie;
    let body: ReqBody | undefined = o.body;
    if (o.form) {
      const f = { ...o.form };
      if ((o.csrf ?? true) && this.csrf && f._csrf === undefined) f._csrf = this.csrf;
      body = new URLSearchParams(f).toString();
      headers['content-type'] = 'application/x-www-form-urlencoded';
    } else if (o.json !== undefined) {
      body = JSON.stringify(o.json);
      headers['content-type'] = 'application/json';
    }
    if (method !== 'GET' && method !== 'HEAD' && !this.o.bare) {
      headers.origin = this.o.origin;
      headers['sec-fetch-site'] = 'same-origin';
    }
    Object.assign(headers, o.headers ?? {});
    const res = await this.app.request(url.toString(), { method, headers, ...(body !== undefined ? { body } : {}) },
      socketEnv({ remoteAddress: this.o.remoteAddress ?? '127.0.0.1' }));
    const setCookies = res.headers.getSetCookie();
    for (const sc of setCookies) {
      const [pair = '', ...attrs] = sc.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const maxAge = attrs.map((a) => a.trim().toLowerCase()).find((a) => a.startsWith('max-age='));
      if (value === '' || maxAge === 'max-age=0') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await res.text();
    const m = FORM_CSRF.exec(text);
    if (m) this.csrf = (m[1] ?? m[2]) as string;
    return { status: res.status, headers: res.headers, text, location: res.headers.get('location'), setCookies };
  }

  get(path: string, headers?: Record<string, string>): Promise<BrowserResponse> { return this.request('GET', path, headers ? { headers } : {}); }
  /** GET a binary response (PDF, images) with this browser's cookies; cookies set by the response are ignored. */
  async bytes(path: string): Promise<{ status: number; body: Buffer; contentType: string | null }> {
    const url = new URL(path, this.o.origin);
    const cookie = this.cookieHeader();
    const res = await this.app.request(url.toString(), { method: 'GET', headers: { 'user-agent': this.userAgent, host: url.host, ...(cookie ? { cookie } : {}) } },
      socketEnv({ remoteAddress: this.o.remoteAddress ?? '127.0.0.1' }));
    return { status: res.status, body: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') };
  }
  post(path: string, form: Record<string, string> = {}, o: { headers?: Record<string, string>; csrf?: boolean } = {}): Promise<BrowserResponse> {
    return this.request('POST', path, { form, ...o });
  }
}
