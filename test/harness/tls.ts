// TLS client helpers for tests: one HTTPS request with explicit protocol bounds and an optional client certificate.
import https from 'node:https';
import type { TLSSocket } from 'node:tls';

export interface TlsRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  ca: readonly string[];
  cert?: { keyPem: string; certPem: string };
  minVersion?: 'TLSv1' | 'TLSv1.1' | 'TLSv1.2' | 'TLSv1.3';
  maxVersion?: 'TLSv1' | 'TLSv1.1' | 'TLSv1.2' | 'TLSv1.3';
  /** Override the remote certificate check (never in production code). */
  rejectUnauthorized?: boolean;
}

export interface TlsResponse { status: number; headers: Record<string, string | string[] | undefined>; body: string; protocol: string | null; cipher: string | null }

/** Performs the request; rejects on any TLS or socket error (handshake refusal, certificate rejected). */
export function tlsRequest(r: TlsRequest): Promise<TlsResponse> {
  return new Promise((resolve, reject) => {
    const u = new URL(r.url);
    const req = https.request({
      method: r.method ?? 'GET', hostname: u.hostname, port: u.port, path: `${u.pathname}${u.search}`, servername: 'localhost',
      headers: r.headers ?? {}, ca: [...r.ca], agent: false,
      ...(r.cert ? { key: r.cert.keyPem, cert: r.cert.certPem } : {}),
      ...(r.minVersion ? { minVersion: r.minVersion } : {}), ...(r.maxVersion ? { maxVersion: r.maxVersion } : {}),
      rejectUnauthorized: r.rejectUnauthorized ?? true,
    }, (res) => {
      const sock = res.socket as TLSSocket;
      const protocol = sock.getProtocol?.() ?? null;
      const cipher = sock.getCipher?.()?.name ?? null;
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), protocol, cipher }));
      res.on('error', reject);
    });
    req.setTimeout(5_000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(r.body);
  });
}
