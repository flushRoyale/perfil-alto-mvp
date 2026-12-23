// `npm run seed [--reset]` (§22.2, §24.1 item 16): platform-level synthetic data, then each manifest's seed hook in
// MODULE_KEYS order. Platform level: the persona orgs (Perfil Alto, Banco A + 2 branches, the demo gremio), every org
// user as `invited` with a 72 h invite (the e-mail lands in the dev outbox; links are printed and written to
// var/seed/invite-links.json for devtools /personas), the Banco A API client `bancoa-pilot` with the dev client
// certificate and fresh request/report signing keys (private keys in var/mock-bancoa/keys/, Banco A's own trust
// domain), and the BO-B reference copies (grantee, branches, gremio). Reference content and the launch gates are
// loaded by boot and the migrations. Everything goes through the real roles (ctl_system / app_system) so the CHECKs,
// triggers and audit apply. Synthetic data only: pilot refuses seeded rows (§3.6).
import fs from 'node:fs';
import path from 'node:path';
import { generateKeyPairSync, X509Certificate, type KeyObject } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { BorrowerCtx } from '../src/contracts/http.ts';
import type { SeedContext } from '../src/contracts/module.ts';
import { PERSONAS, type BorrowerPersonaKey, type OrgPersonaKey } from '../src/contracts/personas.ts';
import type { OrgId, Uuid } from '../src/contracts/primitives.ts';
import { SCOPES, type OrgKind, type OrgRole, type OutboundScope } from '../src/contracts/vocab.ts';
import type { Platform } from '../src/platform/assembly/createPlatform.tsx';
import { BOOT_REFUSAL_EXIT_CODE, BootRefusalError } from '../src/platform/config/index.ts';
import { sql } from '../src/platform/db/sql.ts';
import { inviteLinksFile, type InviteLink } from '../src/platform/devtools/index.tsx';
import { MemoryOutbox } from '../src/platform/notify/outbox.ts';
import { certThumbprintS256, readDevPki, type DevPki } from '../src/platform/security/pki.ts';

type OrgKey = keyof typeof PERSONAS.orgs;
const ORG_KIND: Readonly<Record<OrgKey, OrgKind>> = { platform: 'platform', bancoa: 'lender', gremio: 'gremio' };
export const BANCOA_API_CLIENT_ID = '0192e0c1-0000-7000-8000-000000000001';

/** Banco A's default request (§7.6) from the scope table: required (+ if available) and optional items. */
export function bancoaDefaultRequest(): { required: OutboundScope[]; optional: OutboundScope[] } {
  const out = { required: [] as OutboundScope[], optional: [] as OutboundScope[] };
  for (const [s, d] of Object.entries(SCOPES)) {
    if (!s.includes(':') || s.startsWith('repayments') || s.startsWith('referral') || s.startsWith('bancoa_pull')) continue;
    if (d.bancoaDefault === 'required' || d.bancoaDefault === 'required_if_available') out.required.push(s as OutboundScope);
    else if (d.bancoaDefault === 'optional_on' || d.bancoaDefault === 'optional_off') out.optional.push(s as OutboundScope);
  }
  return out;
}

/** Synthetic full name of an org persona (screens show the label). */
export const orgPersonaFullName = (k: OrgPersonaKey): string => `${PERSONAS.orgUsers[k].label.replace(/\.$/, '')} Persona`;

export interface SeededApiClientKeys { keyId: string; privateKey: KeyObject; reportKeyId: string; reportPrivateKey: KeyObject }

export interface SeedPlatformOptions {
  /** Captures the invite e-mails (also passed to createPlatform as its outbox). */
  outbox: MemoryOutbox;
  /** Dev PKI (the Banco A client certificate); null ⇒ no API client. */
  pki?: DevPki | null;
  /** Where Banco A's private signing keys are written (dev); null ⇒ kept in memory only (tests). */
  keysDir?: string | null;
  /** Run the module seed hooks (default true). */
  modules?: boolean;
}

export interface SeedPlatformResult { inviteLinks: InviteLink[]; apiClient: SeededApiClientKeys | null; created: Record<string, number> }

const req = (job: string): { request_id: string; job: string } => ({ request_id: `req_seed_${job.replace(/\W/g, '_')}`, job });

/** Platform-level seed + the module hooks. Idempotent: existing rows are kept, live invites are not duplicated. */
export async function seedPlatform(p: Platform, o: SeedPlatformOptions): Promise<SeedPlatformResult> {
  const created: Record<string, number> = { orgs: 0, org_users: 0, invites: 0, api_clients: 0, grantees: 0 };
  const now = p.clock.now();
  const ctl = p.control.db;

  // 1. control plane: orgs, branches, org users (invited), invites
  await ctl.withRole('ctl_system', req('seed.orgs'), async (tx) => {
    for (const [key, org] of Object.entries(PERSONAS.orgs) as [OrgKey, (typeof PERSONAS.orgs)[OrgKey]][]) {
      const r = await tx.execute(sql`INSERT INTO orgs (id, kind, code, display_name, plane, created_at, updated_at)
        VALUES (${org.id}, ${ORG_KIND[key]}, ${org.code}, ${org.displayName}, ${ORG_KIND[key] === 'lender' ? 'BO-B' : null}, ${now}, ${now}) ON CONFLICT (id) DO NOTHING`);
      created.orgs = (created.orgs ?? 0) + r.rowCount;
    }
    for (const [code, b] of Object.entries(PERSONAS.orgs.bancoa.branches)) {
      await tx.execute(sql`INSERT INTO lender_branches (id, org_id, code, name, city, created_at)
        VALUES (${b.id}, ${PERSONAS.orgs.bancoa.id}, ${code}, ${b.name}, 'El Alto', ${now}) ON CONFLICT (id) DO NOTHING`);
    }
    for (const [key, u] of Object.entries(PERSONAS.orgUsers) as [OrgPersonaKey, (typeof PERSONAS.orgUsers)[OrgPersonaKey]][]) {
      const branch = 'branch' in u ? PERSONAS.orgs.bancoa.branches[u.branch].id : null;
      const r = await tx.execute(sql`INSERT INTO org_users (id, org_id, email, email_lower, full_name, roles, branch_id, status, security_owner, officer_code, created_at)
        VALUES (${u.id}, ${PERSONAS.orgs[u.org].id}, ${u.email}, ${u.email.toLowerCase()}, ${orgPersonaFullName(key)}, ${[...u.roles]}::text[], ${branch}, 'invited',
          ${'securityOwner' in u && u.securityOwner === true}, ${'officerCode' in u ? u.officerCode : null}, ${now}) ON CONFLICT (id) DO NOTHING`);
      created.org_users = (created.org_users ?? 0) + r.rowCount;
      const st = await tx.one<{ status: string; live: boolean }>(sql`SELECT u.status, EXISTS (SELECT 1 FROM org_invites i WHERE i.email = u.email_lower
          AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > ${now}) AS live FROM org_users u WHERE u.id = ${u.id}`);
      if (st.status === 'invited' && !st.live) {
        await p.edge.orgAuth.service.createInvite(tx, { orgId: PERSONAS.orgs[u.org].id as OrgId, email: u.email, roles: [...u.roles] as OrgRole[],
          branchId: branch as Uuid | null, createdBy: null });
        created.invites = (created.invites ?? 0) + 1;
      }
    }
  });

  // 2. the Banco A API client (dev client certificate) with fresh signing keys
  let apiClient: SeededApiClientKeys | null = null;
  if (o.pki) {
    const c = PERSONAS.apiClients.bancoaPilot;
    const x5t = certThumbprintS256(o.pki.bancoaClient.certPem);
    apiClient = await ctl.withRole('ctl_system', req('seed.api_client'), async (tx) => {
      const have = await tx.maybeOne<{ id: string }>(sql`SELECT id FROM api_clients WHERE client_id = ${c.clientId}`);
      if (have) return null;
      await tx.execute(sql`INSERT INTO api_clients (id, org_id, client_id, plane, status, allowed_cidrs, webhook_url, webhook_enabled)
        VALUES (${BANCOA_API_CLIENT_ID}, ${PERSONAS.orgs.bancoa.id}, ${c.clientId}, 'BO-B', 'active', ${[...c.allowedCidrs]}::text[], ${c.webhookUrl}, true)`);
      const x509 = new X509Certificate(o.pki?.bancoaClient.certPem as string);
      await tx.execute(sql`INSERT INTO api_client_certs (id, api_client_id, x5t_s256, subject_dn, issuer_dn, serial_hex, not_before, not_after, status)
        VALUES (${p.ids.uuid()}, ${BANCOA_API_CLIENT_ID}, ${x5t}, ${x509.subject}, ${x509.issuer}, ${x509.serialNumber}, ${new Date(x509.validFrom)},
          ${new Date(x509.validTo)}, 'active')`);
      const rq = generateKeyPairSync('ed25519');
      const rp = generateKeyPairSync('ed25519');
      await tx.execute(sql`INSERT INTO api_client_keys (id, api_client_id, kid, alg, public_key_pem, usage, status)
        VALUES (${p.ids.uuid()}, ${BANCOA_API_CLIENT_ID}, ${c.requestKeyId}, 'ed25519', ${rq.publicKey.export({ type: 'spki', format: 'pem' }) as string}, 'request_signing', 'active'),
               (${p.ids.uuid()}, ${BANCOA_API_CLIENT_ID}, ${c.reportKeyId}, 'ed25519', ${rp.publicKey.export({ type: 'spki', format: 'pem' }) as string}, 'report_signing', 'active')`);
      created.api_clients = 1;
      return { keyId: c.requestKeyId, privateKey: rq.privateKey, reportKeyId: c.reportKeyId, reportPrivateKey: rp.privateKey };
    });
    if (apiClient && o.keysDir) {
      fs.mkdirSync(o.keysDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(o.keysDir, `${apiClient.keyId}.pem`), apiClient.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, { mode: 0o600 });
      fs.writeFileSync(path.join(o.keysDir, `${apiClient.reportKeyId}.pem`), apiClient.reportPrivateKey.export({ type: 'pkcs8', format: 'pem' }) as string, { mode: 0o600 });
    }
  }

  // 3. BO-B reference copies of the control-plane orgs (grantee, branches, gremio)
  const web = p.planes.webPlane();
  await web.db.withRole('app_system', req('seed.reference'), async (tx) => {
    const B = PERSONAS.orgs.bancoa;
    const r = await tx.execute(sql`INSERT INTO grantees (lender_id, code, display_name, default_request, webhook_enabled, created_at, updated_at)
      VALUES (${B.id}, ${B.code}, ${B.displayName}, ${bancoaDefaultRequest()}::jsonb, true, ${now}, ${now}) ON CONFLICT (lender_id) DO NOTHING`);
    created.grantees = r.rowCount;
    for (const [code, b] of Object.entries(B.branches)) {
      await tx.execute(sql`INSERT INTO grantee_branches (id, lender_id, code, name, city) VALUES (${b.id}, ${B.id}, ${code}, ${b.name}, 'El Alto') ON CONFLICT (id) DO NOTHING`);
    }
    const G = PERSONAS.orgs.gremio;
    await tx.execute(sql`INSERT INTO gremios (id, code, name, market_name) VALUES (${G.id}, ${G.code}, ${G.displayName}, ${G.market}) ON CONFLICT (id) DO NOTHING`);
  });
  await p.reference.load();

  // 4. module seed hooks (registry order), each with its module-bound context
  if (o.modules ?? true) {
    for (const m of p.contexts.values()) {
      const manifest = p.manifests.find((x) => x.key === m.key);
      if (!manifest?.seed) continue;
      await manifest.seed(seedContext(p, m.key));
    }
  }

  // 5. deliver the invite e-mails (notify.dispatch on the web plane) and collect the links
  await p.edge.notifyDispatcher.runOnce(web);
  const inviteLinks: InviteLink[] = [];
  for (const [key, u] of Object.entries(PERSONAS.orgUsers) as [OrgPersonaKey, (typeof PERSONAS.orgUsers)[OrgPersonaKey]][]) {
    const mail = [...o.outbox.all()].reverse().find((e) => e.channel === 'email' && e.to === u.email && e.template === 'ORG_INVITE');
    const m = mail ? /(https?:\/\/[^\s]+\/invitacion\/[A-Za-z0-9_-]{43})/.exec(mail.text) : null;
    if (m) inviteLinks.push({ persona: key, email: u.email, url: m[1] as string, expires_at: new Date(Date.parse(mail?.at ?? now.toISOString()) + 72 * 3_600_000).toISOString() });
  }
  return { inviteLinks, apiClient, created };
}

/** The SeedContext of one module (§20.1): module-bound platform, app_system transactions and borrower transactions. */
export function seedContext(p: Platform, key: Parameters<Platform['contexts']['get']>[0]): SeedContext {
  const ctx = p.contexts.get(key);
  if (!ctx) throw new Error(`no context for ${key}`);
  const plane = p.planes.webPlane();
  return {
    personas: PERSONAS, plane, control: p.control, clock: p.clock, platform: ctx.platform, services: ctx.services,
    system: (fn) => plane.db.withRole('app_system', req(`seed.${key}`), fn),
    async asBorrower(persona: BorrowerPersonaKey, fn) {
      const b = PERSONAS.borrowers[persona];
      const ids = await plane.db.withRole('app_system', req(`seed.${key}.as_borrower`), async (tx) => ({
        d: await tx.maybeOne<{ id: Uuid }>(sql`SELECT id FROM borrower_devices WHERE borrower_id = ${b.id} AND revoked_at IS NULL ORDER BY bound_at LIMIT 1`),
        s: await tx.maybeOne<{ id: Uuid }>(sql`SELECT id FROM borrower_sessions WHERE borrower_id = ${b.id} AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`),
        r: await tx.maybeOne<{ status: string; onboarding_step: string; kyc_status: string }>(sql`SELECT status, onboarding_step, kyc_status FROM borrowers WHERE id = ${b.id}`),
      }));
      if (!ids.r || !ids.d) throw new Error(`seed: persona ${persona} has no account yet (onboarding seeds it first)`);
      const deviceId = ids.d.id;
      const sessionId = ids.s?.id ?? deviceId;
      const bc: BorrowerCtx = {
        borrowerId: b.id as BorrowerCtx['borrowerId'], sessionId, deviceId, status: ids.r.status as BorrowerCtx['status'],
        onboardingStep: ids.r.onboarding_step as BorrowerCtx['onboardingStep'], kycStatus: ids.r.kyc_status as BorrowerCtx['kycStatus'],
        device: { status: 'trusted', firstDevice: true, consentCapableAt: new Date(p.clock.now().getTime() - 86_400_000), staffMarked: false },
        consentHoldUntil: null, authMethod: 'pin', phoneHint: `***${b.phone.slice(-2)}`, isSynthetic: true,
        claims: (extra = {}) => ({ request_id: req(`seed.${key}`).request_id, borrower_id: b.id, session_id: sessionId, device_id: deviceId, actor_type: 'borrower', ...extra }),
      };
      return plane.db.withRole('app_borrower', bc.claims(), (tx) => fn(tx, bc));
    },
  };
}

/** Removes the data planes, objects and seed files of VAR_DIR (dev only; the vault and certificates stay). */
export function resetData(varDir: string): void {
  for (const d of ['data', 'seed', 'devtools', 'siem', 'bo-b', 'backups']) fs.rmSync(path.join(varDir, d), { recursive: true, force: true });
}

export interface RunSeedResult extends SeedPlatformResult { inviteLinksPath: string }

/** The `npm run seed` work (also called by `npm run setup`): boot without listeners, seed, write the invite links. */
export async function runSeed(o: { reset?: boolean; env?: Record<string, string | undefined>; print?: (s: string) => void } = {}): Promise<RunSeedResult> {
  const print = o.print ?? ((x: string) => process.stdout.write(x));
  const { boot } = await import('../src/main.ts');
  const { loadConfig } = await import('../src/platform/config/index.ts');
  const { createLogger } = await import('../src/platform/logging/index.ts');
  const env = o.env ?? process.env;
  const cfg = loadConfig({ argv: [], env });
  if (cfg.launchMode !== 'dev') throw new BootRefusalError(['seed: only with LAUNCH_MODE=dev (synthetic data)']);
  if (o.reset) resetData(cfg.varDir);
  const outbox = new MemoryOutbox();
  const b = await boot({ outbox, argv: [], env, log: createLogger({ level: 'error' }) });
  try {
    const pki = readDevPki(path.join(b.config.varDir, 'certs'));
    if (!pki) print('seed: sin certificados de desarrollo (npm run setup): no se crea el cliente API de Banco A\n');
    const r = await seedPlatform(b.platform, { outbox, pki, keysDir: path.join(b.config.varDir, 'mock-bancoa', 'keys') });
    const file = inviteLinksFile(b.config.varDir);
    // keep links of earlier runs for users still invited (a re-seed does not re-invite while an invite is live)
    let previous: InviteLink[] = [];
    try { previous = JSON.parse(fs.readFileSync(file, 'utf8')) as InviteLink[]; } catch { /* first run */ }
    const merged = [...r.inviteLinks, ...previous.filter((p) => !r.inviteLinks.some((n) => n.persona === p.persona) && Date.parse(p.expires_at) > b.clock.now().getTime())];
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(merged, null, 2), { mode: 0o600 });
    print(`Semilla lista (datos sintéticos): ${JSON.stringify(r.created)}\n`);
    if (merged.length) {
      print('Enlaces de invitación (72 h; enrola una llave de acceso en el navegador):\n');
      for (const l of merged) print(`  ${l.persona.padEnd(7)} ${l.email.padEnd(32)} ${l.url}\n`);
    }
    return { ...r, inviteLinks: merged, inviteLinksPath: file };
  } finally {
    await b.close();
  }
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry === fileURLToPath(import.meta.url)) {
  runSeed({ reset: process.argv.includes('--reset') }).then(() => process.exit(0), (e: unknown) => {
    if (e instanceof BootRefusalError) { process.stderr.write(`${e.message}\n`); process.exit(BOOT_REFUSAL_EXIT_CODE); }
    process.stderr.write(`seed failed: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}\n`);
    process.exit(1);
  });
}
