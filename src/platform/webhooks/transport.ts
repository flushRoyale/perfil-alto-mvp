// Webhook transport (§5.10, §19.9): HTTPS only, our client certificate (`client-perfilalto-webhooks`), the server
// verified against the configured lender CA, TLS ≥ 1.2, servername set, no redirects followed, 10 s timeout, the
// response body discarded after 4 KB. SSRF guard: the resolved address must be public (127.0.0.1 only for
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

export function httpsTransport(o: HttpsTransportOptions): WebhookTransport {
  return {
    async deliver(d) {
      const u = new URL(d.url);
      if (u.protocol !== 'https:') throw new WebhookTransportError('not_https');
      let address: string;
      try { address = (await dns.lookup(u.hostname)).address; } catch { throw new WebhookTransportError('dns'); }
      if (isNonPublicIp(address) && !(o.allowLoopback && isLoopbackIp(address))) throw new WebhookTransportError('ssrf_blocked');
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
        req.on('error', (e) => reject(e instanceof WebhookTransportError ? e : new WebhookTransportError(/certificate|TLS|SSL|self.signed|alert/i.test(String(e)) ? 'tls' : 'network')));
        req.end(d.body);
      });
    },
  };
}
