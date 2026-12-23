// Webhook transport (§5.10, §19.9): HTTPS only, our client certificate (`client-perfilalto-webhooks`), the server
// verified against the configured lender CA, TLS ≥ 1.2, servername set, no redirects followed, 10 s timeout, the
// response body discarded after 4 KB. SSRF guard: every resolved address must be public (127.0.0.1 only for
// mock-bancoa in dev).
import dns from 'node:dns/promises';
import https from 'node:https';
import { isLoopbackIp, isNonPublicIp } from '../security/net.ts';

export interface WebhookDelivery { url: string; headers: Record<string, string>; body: Buffer; timeoutMs: number; signal?: AbortSignal }
export interface WebhookTransport { deliver(d: WebhookDelivery): Promise<{ status: number }> }

export class WebhookTransportError extends Error {
  constructor(readonly code: 'not_https' | 'ssrf_blocked' | 'dns' | 'tls' | 'timeout' | 'network') { super(code); this.name = 'WebhookTransportError'; }
}

export interface HttpsTransportOptions {
  clientCert: { keyPem: string; certPem: string };
  /** CA bundle the lender's webhook server certificate must chain to. */
  ca: readonly string[];
  /** Dev only: allow 127.0.0.1 / ::1 (mock-bancoa). */
  allowLoopback: boolean;
}

/** Connection-level errors after which the next resolved address is tried (nothing was sent to the server). */
const RETRY_NEXT_ADDRESS = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL']);

export function httpsTransport(o: HttpsTransportOptions): WebhookTransport {
  return {
    async deliver(d) {
      const u = new URL(d.url);
      if (u.protocol !== 'https:') throw new WebhookTransportError('not_https');
      let addresses: string[];
      try { addresses = (await dns.lookup(u.hostname, { all: true })).map((a) => a.address); } catch { throw new WebhookTransportError('dns'); }
      if (addresses.length === 0) throw new WebhookTransportError('dns');
      // Every resolved address must pass the guard (a host with one private address is refused), then the pinned
      // addresses are tried in order: `localhost` resolves to ::1 first on current macOS / Node 24.
      if (addresses.some((a) => isNonPublicIp(a) && !(o.allowLoopback && isLoopbackIp(a)))) throw new WebhookTransportError('ssrf_blocked');
      let last: unknown = new WebhookTransportError('network');
      for (const address of addresses) {
        try { return await post(o, d, u, address); } catch (e) {
          last = e;
          if (!(e instanceof ConnectError)) break;
        }
      }
      throw last instanceof ConnectError ? new WebhookTransportError('network') : last;
    },
  };
}

class ConnectError extends Error {}

function post(o: HttpsTransportOptions, d: WebhookDelivery, u: URL, address: string): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const req = https.request({
      method: 'POST', host: address, port: u.port || 443, path: `${u.pathname}${u.search}`, servername: u.hostname, headers: { ...d.headers, host: u.host,
        'content-length': String(d.body.length) },
      key: o.clientCert.keyPem, cert: o.clientCert.certPem, ca: [...o.ca], minVersion: 'TLSv1.2', rejectUnauthorized: true, agent: false,
      ...(d.signal ? { signal: d.signal } : {}),
    }, (res) => {
      let seen = 0;
      res.on('data', (chunk: Buffer) => { seen += chunk.length; if (seen > 4096) res.destroy(); });   // body discarded after 4 KB
      res.on('end', () => resolve({ status: res.statusCode ?? 0 }));
      res.on('close', () => resolve({ status: res.statusCode ?? 0 }));
      res.on('error', () => resolve({ status: res.statusCode ?? 0 }));
    });
    req.setTimeout(d.timeoutMs, () => req.destroy(new WebhookTransportError('timeout')));
    req.on('error', (e: NodeJS.ErrnoException) => {
      if (e instanceof WebhookTransportError) return reject(e);
      if (e.code && RETRY_NEXT_ADDRESS.has(e.code)) return reject(new ConnectError(e.code));
      reject(new WebhookTransportError(/certificate|TLS|SSL|self.signed|alert/i.test(String(e)) ? 'tls' : 'network'));
    });
    req.end(d.body);
  });
}
