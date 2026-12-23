// Test certificates (§21.1): generated once per run by node-forge into var/test-cache/certs/ - the test CA, the
// server, the Banco A client, our webhook client, mock-bancoa's server, a rogue CA + client and an expired client.
// Reused across test processes; regenerated when missing or within 30 days of expiry.
import fs from 'node:fs';
import path from 'node:path';
import { certDaysLeft, createDevPki, issueCert, readCert, readDevPki, writeCerts, writeDevPki, type DevPki, type IssuedCert } from '../../src/platform/security/pki.ts';
import { REPO_ROOT } from './db.ts';

export interface TestCerts extends DevPki {
  rogueCa: IssuedCert;
  rogueClient: IssuedCert;
  expiredClient: IssuedCert;
}

const DIR = path.join(REPO_ROOT, 'var', 'test-cache', 'certs');
const EXTRA = { rogueCa: 'rogue-ca', rogueClient: 'client-rogue', expiredClient: 'client-expired' } as const;
let memo: TestCerts | null = null;

function load(dir: string): TestCerts | null {
  const pki = readDevPki(dir);
  if (!pki) return null;
  const rogueCa = readCert(dir, EXTRA.rogueCa);
  const rogueClient = readCert(dir, EXTRA.rogueClient);
  const expiredClient = readCert(dir, EXTRA.expiredClient);
  if (!rogueCa || !rogueClient || !expiredClient) return null;
  if (certDaysLeft(pki.server.certPem) < 30 || certDaysLeft(pki.ca.certPem) < 30) return null;
  return { ...pki, rogueCa, rogueClient, expiredClient };
}

/** The test PKI (cached on disk; atomic directory rename so parallel test processes never see a partial set). */
export function testCerts(): TestCerts {
  if (memo) return memo;
  const cached = load(DIR);
  if (cached) return (memo = cached);
  const now = new Date();
  const pki = createDevPki({ now });
  const day = 86_400_000;
  const rogueCa = issueCert({ cn: 'Rogue CA', kind: 'ca', notBefore: new Date(now.getTime() - day), notAfter: new Date(now.getTime() + 365 * day), org: 'Rogue' });
  const rogueClient = issueCert({ cn: 'client-bancoa-pilot', kind: 'client', notBefore: new Date(now.getTime() - day), notAfter: new Date(now.getTime() + 365 * day), issuer: rogueCa, org: 'Rogue' });
  const expiredClient = issueCert({ cn: 'client-bancoa-expired', kind: 'client', notBefore: new Date(now.getTime() - 400 * day), notAfter: new Date(now.getTime() - 30 * day), issuer: pki.ca, org: 'Banco A DEV' });
  const tmp = `${DIR}.${process.pid}.${Date.now()}.tmp`;
  writeDevPki(tmp, pki);
  writeCerts(tmp, { rogueCa, rogueClient, expiredClient }, EXTRA);
  fs.mkdirSync(path.dirname(DIR), { recursive: true });
  try {
    if (fs.existsSync(DIR)) fs.rmSync(DIR, { recursive: true, force: true });
    fs.renameSync(tmp, DIR);
  } catch {
    fs.rmSync(tmp, { recursive: true, force: true });              // another process won the race
  }
  const done = load(DIR);
  memo = done ?? { ...pki, rogueCa, rogueClient, expiredClient };
  return memo;
}
