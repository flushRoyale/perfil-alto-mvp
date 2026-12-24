// Dev/test PKI (§5.6, §5.10, §21.1): RSA-2048 keys from node:crypto, X.509 certificates built and signed with
// node-forge (SHA-256). Used by `npm run setup` (var/certs/) and by the test harness (var/test-cache/certs/).
// Never used in pilot: production certificates come from the platform CA / the lender (§5.9).
import { generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import forge from 'node-forge';
import { sha256 } from '../crypto/hash.ts';

export interface IssuedCert {
  cn: string;
  keyPem: string;
  certPem: string;
}

export interface CertSpec {
  cn: string;
  kind: 'ca' | 'server' | 'client';
  /** DNS names / IPs for server certificates. */
  hosts?: readonly string[];
  notBefore: Date;
  notAfter: Date;
  /** Issuing CA; omitted = self-signed (CAs only). */
  issuer?: IssuedCert;
  org?: string;
}

const isIp = (h: string): boolean => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':');

/** Issues one certificate (and its fresh RSA-2048 key). */
export function issueCert(spec: CertSpec): IssuedCert {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyPem = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }) as string;
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(pubPem);
  const serial = randomBytes(16);
  serial[0] = (serial[0] as number) & 0x7f;                       // positive INTEGER
  cert.serialNumber = serial.toString('hex');
  cert.validity.notBefore = spec.notBefore;
  cert.validity.notAfter = spec.notAfter;
  const subject = [{ name: 'commonName', value: spec.cn }, { name: 'organizationName', value: spec.org ?? 'Perfil Alto DEV' }];
  cert.setSubject(subject);
  const issuerCert = spec.issuer ? forge.pki.certificateFromPem(spec.issuer.certPem) : null;
  cert.setIssuer(issuerCert ? issuerCert.subject.attributes : subject);
  const ext: Record<string, unknown>[] = [];
  if (spec.kind === 'ca') {
    ext.push({ name: 'basicConstraints', cA: true, critical: true }, { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true });
  } else {
    ext.push({ name: 'basicConstraints', cA: false }, { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true });
    ext.push(spec.kind === 'server' ? { name: 'extKeyUsage', serverAuth: true } : { name: 'extKeyUsage', clientAuth: true });
    if (spec.kind === 'server') {
      ext.push({ name: 'subjectAltName', altNames: (spec.hosts ?? ['localhost']).map((h) => (isIp(h) ? { type: 7, ip: h } : { type: 2, value: h })) });
    }
  }
  ext.push({ name: 'subjectKeyIdentifier' });
  cert.setExtensions(ext);
  const signer = spec.issuer ? forge.pki.privateKeyFromPem(spec.issuer.keyPem) : forge.pki.privateKeyFromPem(keyPem);
  cert.sign(signer, forge.md.sha256.create());
  return { cn: spec.cn, keyPem, certPem: forge.pki.certificateToPem(cert) };
}

/** RFC 8705 thumbprint: base64url(SHA-256(DER)) of a PEM certificate. */
export function certThumbprintS256(certPem: string): string {
  return sha256(new X509Certificate(certPem).raw).toString('base64url');
}

/** base64url(SHA-256(DER)) of a raw DER certificate (the TLS peer certificate). */
export const derThumbprintS256 = (der: Uint8Array): string => sha256(der).toString('base64url');

/** The dev PKI of §5.6: one dev CA for the listeners, the lender clients, the webhook client and mock-bancoa. */
export interface DevPki {
  ca: IssuedCert;
  /** `server-localhost`: web/partner/console (dev:https) and api listeners. */
  server: IssuedCert;
  /** Banco A's API client certificate (`client-bancoa-pilot`). */
  bancoaClient: IssuedCert;
  /** Our webhook client certificate (`client-perfilalto-webhooks`). */
  webhookClient: IssuedCert;
  /** mock-bancoa's HTTPS server certificate (localhost). */
  mockBancoAServer: IssuedCert;
}

export const PKI_FILES = {
  ca: 'dev-ca', server: 'server-localhost', bancoaClient: 'client-bancoa-pilot', webhookClient: 'client-perfilalto-webhooks',
  mockBancoAServer: 'server-mock-bancoa',
} as const satisfies Record<keyof DevPki, string>;

const DAY = 86_400_000;

export function createDevPki(o: { now?: Date; validityDays?: number } = {}): DevPki {
  const now = o.now ?? new Date();
  const notBefore = new Date(now.getTime() - DAY);
  const notAfter = new Date(now.getTime() + (o.validityDays ?? 365) * DAY);
  // the CA always outlives the certificates it issues (validityDays may exceed a year, e.g. for the test PKI)
  const ca = issueCert({ cn: 'Perfil Alto DEV CA', kind: 'ca', notBefore, notAfter: new Date(Math.max(now.getTime() + 2 * 365 * DAY, notAfter.getTime() + DAY)) });
  const hosts = ['localhost', '127.0.0.1', '::1'];
  return {
    ca,
    server: issueCert({ cn: 'server-localhost', kind: 'server', hosts, notBefore, notAfter, issuer: ca }),
    bancoaClient: issueCert({ cn: 'client-bancoa-pilot', kind: 'client', notBefore, notAfter, issuer: ca, org: 'Banco A DEV' }),
    webhookClient: issueCert({ cn: 'client-perfilalto-webhooks', kind: 'client', notBefore, notAfter, issuer: ca }),
    mockBancoAServer: issueCert({ cn: 'server-mock-bancoa', kind: 'server', hosts, notBefore, notAfter, issuer: ca, org: 'Banco A DEV' }),
  };
}

/** Writes <name>.key (0600) and <name>.crt for every certificate of a PKI-like record. */
export function writeCerts(dir: string, certs: Readonly<Record<string, IssuedCert>>, names: Readonly<Record<string, string>>): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [k, c] of Object.entries(certs)) {
    const name = names[k] ?? k;
    fs.writeFileSync(path.join(dir, `${name}.key`), c.keyPem, { mode: 0o600 });
    fs.writeFileSync(path.join(dir, `${name}.crt`), c.certPem, { mode: 0o644 });
  }
}

/** Reads <name>.key + <name>.crt, or null when missing. */
export function readCert(dir: string, name: string): IssuedCert | null {
  const k = path.join(dir, `${name}.key`);
  const c = path.join(dir, `${name}.crt`);
  if (!fs.existsSync(k) || !fs.existsSync(c)) return null;
  return { cn: name, keyPem: fs.readFileSync(k, 'utf8'), certPem: fs.readFileSync(c, 'utf8') };
}

export function writeDevPki(dir: string, pki: DevPki): void {
  writeCerts(dir, pki as unknown as Record<string, IssuedCert>, PKI_FILES);
}

export function readDevPki(dir: string): DevPki | null {
  const out: Partial<Record<keyof DevPki, IssuedCert>> = {};
  for (const [k, name] of Object.entries(PKI_FILES) as [keyof DevPki, string][]) {
    const c = readCert(dir, name);
    if (!c) return null;
    out[k] = c;
  }
  return out as DevPki;
}

/** Days until the certificate expires (negative when expired). */
export function certDaysLeft(certPem: string, now: Date = new Date()): number {
  return (new Date(new X509Certificate(certPem).validTo).getTime() - now.getTime()) / DAY;
}

/**
 * The dev PDF signer (§5.6, §13.4): a self-signed RSA-2048 certificate "Perfil Alto DEV - firma NO certificada" in a
 * PKCS#12 (3DES) with a random passphrase. Written to the vault by `npm run setup`; pilot refuses SIGNER=dev_p12.
 */
export function createDevPdfSignerP12(o: { now?: Date; validityDays?: number } = {}): { p12: Buffer; passphrase: string; certPem: string } {
  const now = o.now ?? new Date();
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: 'spki', format: 'pem' }) as string);
  const serial = randomBytes(16);
  serial[0] = (serial[0] as number) & 0x7f;
  cert.serialNumber = serial.toString('hex');
  cert.validity.notBefore = new Date(now.getTime() - DAY);
  cert.validity.notAfter = new Date(now.getTime() + (o.validityDays ?? 365) * DAY);
  const subject = [{ name: 'commonName', value: 'Perfil Alto DEV - firma NO certificada' }, { name: 'organizationName', value: 'Perfil Alto DEV' },
    { name: 'countryName', value: 'BO' }];
  cert.setSubject(subject);
  cert.setIssuer(subject);
  cert.setExtensions([{ name: 'basicConstraints', cA: false }, { name: 'keyUsage', digitalSignature: true, nonRepudiation: true, critical: true },
    { name: 'subjectKeyIdentifier' }]);
  const key = forge.pki.privateKeyFromPem(privateKey.export({ type: 'pkcs1', format: 'pem' }) as string);
  cert.sign(key, forge.md.sha256.create());
  const passphrase = randomBytes(24).toString('base64url');
  const asn1 = forge.pkcs12.toPkcs12Asn1(key, [cert], passphrase, { algorithm: '3des', friendlyName: 'perfilalto-dev-signer' });
  const der = forge.asn1.toDer(asn1).getBytes();
  return { p12: Buffer.from(der, 'binary'), passphrase, certPem: forge.pki.certificateToPem(cert) };
}
