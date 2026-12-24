// Test certificates (§21.1): generated once per run by node-forge into var/test-cache/certs/ - the test CA, the
// server, the Banco A client, our webhook client, mock-bancoa's server, a rogue CA + client and an expired client.
// Reused across test processes; regenerated when missing, within 30 days of expiry, or not valid early enough.
// The validity window starts before every fake-clock date the tests use (TEST_PKI_FROM) and ends a year after the real
// date: the API gateway checks certificates against the FAKE clock (2026-10-12…), node:tls against the real one. A
// fresh clone generating certificates today used to fail 14 gateway tests (not yet valid in fake time).
import fs from 'node:fs';
import path from 'node:path';
import { certDaysLeft, createDevPki, issueCert, readCert, readDevPki, writeCerts, writeDevPki, type DevPki, type IssuedCert } from '../../src/platform/security/pki.ts';
import { X509Certificate } from 'node:crypto';
import { REPO_ROOT } from './db.ts';

const DAY_MS = 86_400_000;
/** Earliest fake-clock date the test PKI must cover (DEFAULT_TEST_START is 2026-10-12). */
export const TEST_PKI_FROM = new Date('2026-01-01T00:00:00.000Z');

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
  for (const c of [pki.ca, pki.server, pki.bancoaClient, pki.webhookClient, pki.mockBancoAServer]) {
    if (new Date(new X509Certificate(c.certPem).validFrom).getTime() > TEST_PKI_FROM.getTime()) return null;
  }
  return { ...pki, rogueCa, rogueClient, expiredClient };
}

/** The test PKI (cached on disk; atomic directory rename so parallel test processes never see a partial set). */
export function testCerts(): TestCerts {
  if (memo) return memo;
  const cached = load(DIR);
  if (cached) return (memo = cached);
  const now = new Date();
  const day = DAY_MS;
  const from = new Date(Math.min(now.getTime(), TEST_PKI_FROM.getTime()) + day);   // createDevPki starts one day before `now`
  const until = new Date(now.getTime() + 365 * day);
  const pki = createDevPki({ now: from, validityDays: Math.ceil((until.getTime() - from.getTime()) / day) });
  const rogueCa = issueCert({ cn: 'Rogue CA', kind: 'ca', notBefore: new Date(from.getTime() - day), notAfter: until, org: 'Rogue' });
  const rogueClient = issueCert({ cn: 'client-bancoa-pilot', kind: 'client', notBefore: new Date(from.getTime() - day), notAfter: until, issuer: rogueCa, org: 'Rogue' });
  // expired in real time AND in every fake-clock date (ends before TEST_PKI_FROM)
  const expiredClient = issueCert({ cn: 'client-bancoa-expired', kind: 'client', notBefore: new Date(from.getTime() - 400 * day), notAfter: new Date(from.getTime() - 30 * day), issuer: pki.ca, org: 'Banco A DEV' });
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
