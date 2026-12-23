// §17.3 runtime guard (NN-10 foundation part) and §17.2 dispatch: every detector row with hits and near-misses, span
// cut-out, blocked_by_guard + audit + A15 (never sent), the DB CHECK backstop, WhatsApp → SMS fallback (rejection
// and 30 s timeout), transient retries, dedupe, short links created in the same transaction, receipts and org mail.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ObjectStore } from '../../src/contracts/adapters.ts';
import type { ControlPlaneHandle, PlaneHandle } from '../../src/contracts/platform.ts';
import { createActionRegistry, createAuditService } from '../../src/platform/audit/index.ts';
import { sql } from '../../src/platform/db/index.ts';
import { createApp } from '../../src/platform/http/app.ts';
import { createOutbound } from '../../src/platform/http/outbound.ts';
import { nullLogger } from '../../src/platform/logging/index.ts';
import {
  MemoryOutbox, createMockMessagingProvider, createNotifyDispatcher, createNotifyService, createTemplateRegistry, cutSpans, detect, guardMessage,
  notifyBackoffMs, outboxEmail, registerReceiptsHook, type MockMessagingProvider, type PlatformNotifyService,
} from '../../src/platform/notify/index.ts';
import { adminSql, claims, FakeClock, insertBorrower, insertGrantee, openTestPlane, planeCrypto, type TestPlane } from '../harness/index.ts';

const WEB = 'http://localhost:3000';
const G = { webOrigin: WEB, templateId: 'KYC_RESULT' };

describe('runtime detector (§17.3 table)', () => {
  const hits: [string, string][] = [
    ['money', 'Te depositamos Bs 1250 hoy'], ['money', 'pagaste bs.50'], ['money', 'total USD 20'], ['money', 'cuesta $ 300'], ['money', 'van 1.250,50'],
    ['digit_run', 'ref 123456789012'], ['ci_like', 'ref 1234567'], ['digit_run', 'llama al 7000 0001'], ['phone', 'escribe al +591 71234567'], ['ci_like', 'CI 99900 LP'],
    ['email', 'escribe a juana@correo.bo'], ['foreign_url', 'entra a https://evil.example/x'], ['foreign_url', 'visita www.evil.com'],
    ['secret_word', 'tu PIN es 1234'], ['secret_word', 'la clave: 99'], ['secret_word', 'código 12'],
  ];
  for (const [reason, text] of hits) it(`blocks ${reason}: "${text}"`, () => { expect(detect(text, G)).toBe(reason); });

  const nearMisses = ['Vence en 5 minutos.', 'Tienes 3 avisos nuevos', 'Perfil Alto nunca te pedirá tu PIN ni dinero.', 'Paso 2 de 4',
    `Entra aquí: ${WEB}/r/AB7CD9EF`, 'Bsas es una ciudad', 'pinta tu puesto'];
  for (const text of nearMisses) it(`lets through "${text}"`, () => { expect(detect(text, G)).toBeNull(); });

  it('OTP_CODE may carry the code and the word código next to digits', () => {
    const text = 'Tu código de Perfil Alto es 483920.';
    expect(guardMessage({ text, params: { otp: '483920' }, kinds: { otp: 'otp' } }, { webOrigin: WEB, templateId: 'OTP_CODE' })).toBeNull();
    expect(guardMessage({ text, params: { otp: '483920' }, kinds: { otp: 'otp' } }, { webOrigin: WEB, templateId: 'KYC_RESULT' })).toBe('param_invalid');
  });

  it('cuts validated date/time/tracking/short-link spans before scanning; values are validated by kind', () => {
    const kinds = { date: 'date', time: 'time', tracking_no: 'tracking_no', short_link: 'short_link' } as const;
    const params = { date: '12/10/2026', time: '10:32', tracking_no: 'RC-2026-000123', short_link: `${WEB}/r/AB7CD9EF` };
    const text = `Reclamo ${params.tracking_no} del ${params.date} a las ${params.time}: ${params.short_link}`;
    expect(cutSpans(text, Object.entries(kinds).map(([n, k]) => ({ kind: k, value: params[n as keyof typeof params] })))).not.toMatch(/\d/);
    const g = { ...G, shortLinkCodes: new Set(['AB7CD9EF']) };
    expect(guardMessage({ text, params, kinds }, g)).toBeNull();
    expect(guardMessage({ text, params: { ...params, date: '1.250,50' }, kinds }, g)).toBe('param_invalid');
    expect(guardMessage({ text, params: { ...params, short_link: `${WEB}/r/ZZZZZZZZ` }, kinds }, g)).toBe('param_invalid');   // not created in this tx
    expect(guardMessage({ text, params: { ...params, short_link: 'https://evil.example/r/AB7CD9EF' }, kinds }, g)).toBe('param_invalid');
    expect(guardMessage({ text, params: { ...params, extra: 'x' }, kinds }, g)).toBe('param_unknown');
    expect(notifyBackoffMs(1)).toBe(10_000);
    expect(notifyBackoffMs(20)).toBe(3_600_000);
  });
});

describe('NotifyService + notify.dispatch', () => {
  const clock = new FakeClock();
  let t: TestPlane;
  let ctl: TestPlane;
  let notify: PlatformNotifyService;
  let provider: MockMessagingProvider;
  let outbox: MemoryOutbox;
  let plane: PlaneHandle;
  let control: ControlPlaneHandle;
  let dispatcher: ReturnType<typeof createNotifyDispatcher>;
  const kicks: string[] = [];
  const alerts: { rule: string; subject: Record<string, string> }[] = [];
  let receiptsOff = false;

  beforeAll(async () => {
    t = await openTestPlane({ clock });
    ctl = await openTestPlane({ plane: 'control', clock });
    await insertGrantee(t);
    const crypto = planeCrypto([t, ctl]);
    const audit = createAuditService({ registry: createActionRegistry(), crypto, clock, ids: t.ids, dbFor: (p) => (p === 'control' ? ctl.db : t.db) });
    outbox = new MemoryOutbox();
    const mock = createMockMessagingProvider({ secret: Buffer.alloc(32, 9), clock, outbox });
    provider = { ...mock, drainReceipts: () => (receiptsOff ? [] : mock.drainReceipts()) };
    plane = { id: 'BO-B', db: t.db, kms: t.kms, objects: {} as ObjectStore };
    control = { id: 'control', db: ctl.db, kms: ctl.kms, objects: {} as ObjectStore };
    const registry = createTemplateRegistry([], { webOrigin: WEB });
    const raise = async (a: { rule: string; subject: Readonly<Record<string, string>> }) => { alerts.push({ rule: a.rule, subject: { ...a.subject } }); };
    notify = createNotifyService({ registry, crypto, ids: t.ids, clock, audit, jobs: { kick: (n) => kicks.push(n) }, provider, control,
      origins: { web: WEB, partner: 'http://localhost:3100', console: 'http://localhost:3200' }, alerts: { raise }, outbox });
    dispatcher = createNotifyDispatcher({ registry, crypto, clock, ids: t.ids, provider, outbound: createOutbound({ clock }), origins: { web: WEB }, control,
      email: outboxEmail(outbox, clock) });
  });
  afterAll(async () => { await t.close(); await ctl.close(); });
  beforeEach(() => { outbox.clear(); alerts.length = 0; kicks.length = 0; receiptsOff = false; });

  const status = async (id: string) => (await adminSql<{ status: string; channel: string; delivered_at: Date | null; guard_reason: string | null; rendered_text: string }>(t.db,
    'SELECT status, channel, delivered_at, guard_reason, rendered_text FROM notifications WHERE id = $1', [id]))[0];

  it('queues in the caller tx, kicks the dispatcher after commit, sends by WhatsApp and records the delivery receipt', async () => {
    const b = await insertBorrower(t, { phone: '+59170000001' });
    const r = await t.db.withRole('app_system', claims.system('test'), async (tx) => {
      const link = await notify.shortLink(tx, b.borrowerId, '/s/mis-datos/telefonos');
      return notify.enqueue(tx, { templateId: 'NEW_DEVICE_ALERT', params: { date: '12/10/2026', time: '10:32', short_link: link }, to: { borrowerId: b.borrowerId }, dedupeKey: `nda:${b.deviceId}` });
    });
    expect(r.status).toBe('queued');
    expect(kicks).toEqual(['notify.dispatch']);
    const link = await adminSql<{ code: string; target_path: string; borrower_id: string }>(t.db, 'SELECT code, target_path, borrower_id FROM short_links WHERE borrower_id = $1', [b.borrowerId]);
    expect(link[0]?.target_path).toBe('/s/mis-datos/telefonos');
    const stats = await dispatcher.runOnce(plane);
    expect(stats).toMatchObject({ sent: 1, delivered: 1 });
    expect(await status(r.notificationId)).toMatchObject({ status: 'delivered', channel: 'whatsapp' });
    const e = outbox.last('+59170000001');
    expect(e).toMatchObject({ channel: 'whatsapp', to_masked: '+591 7••• ••01', template: 'NEW_DEVICE_ALERT', status: 'sent' });
    expect(e?.text).toContain(`${WEB}/r/${link[0]?.code}`);
    expect(e?.text.endsWith('\n\nPerfil Alto nunca te pedirá tu PIN ni dinero.')).toBe(true);
    // the plaintext phone never reaches the DB
    const raw = await adminSql<{ to_phone_enc: Buffer }>(t.db, 'SELECT to_phone_enc FROM notifications WHERE id = $1', [r.notificationId]);
    expect(raw[0]?.to_phone_enc.toString('latin1')).not.toContain('70000001');
  });

  it('same dedupe key ⇒ same row, one message', async () => {
    const send = () => t.db.withRole('app_auth', claims.auth(), (tx) =>
      notify.enqueue(tx, { templateId: 'OTP_CODE', params: { otp: '483920' }, to: { phoneE164: '+59170000002' }, dedupeKey: 'otp:dedupe-1' }));
    const a = await send();
    const b = await send();
    expect(b.notificationId).toBe(a.notificationId);
    await dispatcher.runOnce(plane);
    expect(outbox.all().filter((x) => x.to === '+59170000002')).toHaveLength(1);
    expect(outbox.otpFor('+59170000002')).toBe('483920');
  });

  it('no WhatsApp (number ending in 9) ⇒ rejected, then the SMS fallback (GSM-7, footer) is sent', async () => {
    const r = await t.db.withRole('app_auth', claims.auth(), (tx) =>
      notify.enqueue(tx, { templateId: 'OTP_CODE', params: { otp: '111222' }, to: { phoneE164: '+59170000019' }, dedupeKey: 'otp:fallback-9' }));
    const s1 = await dispatcher.runOnce(plane);
    expect(s1).toMatchObject({ failed: 1, fallbacks: 1 });
    expect((await status(r.notificationId))?.status).toBe('failed');
    await dispatcher.runOnce(plane);
    const sms = outbox.all().filter((x) => x.to === '+59170000019' && x.channel === 'sms');
    expect(sms).toHaveLength(1);
    expect(sms[0]?.text).toBe('Tu codigo de Perfil Alto es 111222. Vence en 5 minutos. No lo compartas con nadie. Nunca te pediremos PIN ni dinero.');
    const rows = await adminSql<{ fallback_of: string | null; dedupe_key: string }>(t.db, 'SELECT fallback_of, dedupe_key FROM notifications WHERE dedupe_key LIKE $1 ORDER BY created_at', ['otp:fallback-9%']);
    expect(rows.map((x) => x.dedupe_key)).toEqual(['otp:fallback-9', 'otp:fallback-9:sms']);
    expect(rows[1]?.fallback_of).toBe(r.notificationId);
  });

  it('a transient failure (number ending in 8) retries after the backoff', async () => {
    const r = await t.db.withRole('app_auth', claims.auth(), (tx) =>
      notify.enqueue(tx, { templateId: 'OTP_CODE', params: { otp: '333444' }, to: { phoneE164: '+59170000028' }, dedupeKey: 'otp:transient-8' }));
    expect((await dispatcher.runOnce(plane)).retried).toBe(1);
    expect((await dispatcher.runOnce(plane)).sent).toBe(0);             // not due yet
    clock.advance('10s');
    expect((await dispatcher.runOnce(plane)).sent).toBe(1);
    expect((await status(r.notificationId))?.status).toBe('delivered');
  });

  it('an OTP not delivered after 30 s falls back to SMS', async () => {
    receiptsOff = true;
    const r = await t.db.withRole('app_auth', claims.auth(), (tx) =>
      notify.enqueue(tx, { templateId: 'OTP_CODE', params: { otp: '555666' }, to: { phoneE164: '+59170000003' }, dedupeKey: 'otp:slow-3' }));
    await dispatcher.runOnce(plane);
    expect((await status(r.notificationId))?.status).toBe('sent');
    clock.advance('31s');
    expect((await dispatcher.runOnce(plane)).fallbacks).toBe(1);
    await dispatcher.runOnce(plane);
    expect(outbox.all().filter((x) => x.to === '+59170000003').map((x) => x.channel)).toEqual(['whatsapp', 'sms']);
  });

  it('adversarial params are blocked_by_guard: stored as [bloqueado] with the reason, audited, A15 after commit, never sent', async () => {
    const b = await insertBorrower(t, { phone: '+59170000004' });
    const adversarial: Record<string, string>[] = [
      { date: 'Bs 1.250', time: '10:32' }, { date: '12/10/2026', time: '7000-0001' }, { date: 'juana@correo.bo', time: '10:32' },
      { date: 'Juana Mamani', time: '10:32' }, { date: '9990012 LP', time: '10:32' },
    ];
    for (const [i, p] of adversarial.entries()) {
      const r = await t.db.withRole('app_system', claims.system('test'), async (tx) => {
        const link = await notify.shortLink(tx, b.borrowerId, '/s/mis-datos/telefonos');
        return notify.enqueue(tx, { templateId: 'NEW_DEVICE_ALERT', params: { ...p, short_link: link }, to: { borrowerId: b.borrowerId }, dedupeKey: `adv:${i}` });
      });
      expect(r.status).toBe('blocked_by_guard');
      const row = await status(r.notificationId);
      expect(row?.status).toBe('blocked_by_guard');
      expect(row?.rendered_text).toBe('[bloqueado]');
      expect(row?.guard_reason).toBe('param_invalid');
    }
    const lender = await t.db.withRole('app_system', claims.system('test'), async (tx) => {
      const link = await notify.shortLink(tx, b.borrowerId, '/s/mis-datos/consentimientos');
      return notify.enqueue(tx, { templateId: 'NEW_DEVICE_ALERT', params: { date: '12/10/2026', time: '10:32', short_link: link, lender_name: 'Banco A' }, to: { borrowerId: b.borrowerId }, dedupeKey: 'adv:extra' });
    });
    expect((await status(lender.notificationId))?.guard_reason).toBe('param_unknown');
    expect(alerts.filter((a) => a.rule === 'A15')).toHaveLength(6);
    const audits = await adminSql<{ n: number }>(t.db, "SELECT count(*)::int AS n FROM audit_events WHERE action = 'notification.blocked_by_guard'");
    expect(audits[0]?.n).toBe(6);
    expect((await dispatcher.runOnce(plane)).sent).toBe(0);
    expect(outbox.all().every((x) => x.status === 'blocked_by_guard')).toBe(true);
  });

  it('the DB CHECK refuses an amount or a 7-digit run even from app_system', async () => {
    const ins = (text: string) => t.db.withRole('app_system', claims.system('test'), (tx) => tx.execute(sql`INSERT INTO notifications
      (id, to_phone_enc, channel, template_id, template_version, params, rendered_text, status) VALUES (${t.ids.uuid()}, '\\x00'::bytea, 'sms', 'X', 1, '{}'::jsonb, ${text}, 'queued')`));
    await expect(ins('Recibiste Bs 1250')).rejects.toThrow(/check/i);
    await expect(ins('ref 1234567')).rejects.toThrow(/check/i);
  });

  it('short links point only to logged-in pages', async () => {
    await expect(t.db.withRole('app_system', claims.system('test'), (tx) => notify.shortLink(tx, null, 'https://evil.example/'))).rejects.toThrow(/short links/);
  });

  it('/hooks/mensajes applies a provider-signed receipt; unsigned calls get 404', async () => {
    receiptsOff = true;
    const r = await t.db.withRole('app_auth', claims.auth(), (tx) =>
      notify.enqueue(tx, { templateId: 'OTP_CODE', params: { otp: '777888' }, to: { phoneE164: '+59170000005' }, dedupeKey: 'otp:hook-5' }));
    await dispatcher.runOnce(plane);
    const ref = (await adminSql<{ provider_ref: string }>(t.db, 'SELECT provider_ref FROM notifications WHERE id = $1', [r.notificationId]))[0]?.provider_ref as string;
    const h = createApp({ kind: 'web', launchMode: 'dev', https: false, origin: () => WEB, plane: 'BO-B', clock, log: nullLogger, requestId: () => 'req_T' as never,
      trustProxyCidrs: [], rootDir: process.cwd(), csrfHmac: (x) => x, csrfExempt: (p) => p.startsWith('/hooks/') });
    registerReceiptsHook(h.routes('foundation'), { provider, plane: () => plane, clock });
    const body = JSON.stringify({ provider_ref: ref, status: 'delivered' });
    const bad = await h.app.request(`${WEB}/hooks/mensajes`, { method: 'POST', headers: { host: 'localhost:3000', 'content-type': 'application/json', 'x-mock-signature': '0'.repeat(64) }, body });
    expect(bad.status).toBe(404);
    const ok = await h.app.request(`${WEB}/hooks/mensajes`, { method: 'POST', headers: { host: 'localhost:3000', 'content-type': 'application/json', 'x-mock-signature': provider.sign(body) }, body });
    expect(ok.status).toBe(204);
    expect((await status(r.notificationId))?.status).toBe('delivered');
  });

  it('org e-mails are queued in the control plane and delivered by the dispatcher pass', async () => {
    await adminSql(ctl.db, `INSERT INTO orgs (id, kind, code, display_name) VALUES ('0192e000-0000-7000-8000-000000000001', 'platform', 'PERFILALTO', 'Perfil Alto') ON CONFLICT DO NOTHING`);
    const r = await ctl.db.withRole('ctl_system', claims.system('test'), (tx) =>
      notify.enqueueOrgIn(tx, { templateId: 'ORG_INVITE', toEmail: 'Nuevo@Perfilalto.example', params: { link: 'http://localhost:3200/invitacion/abc' } }));
    expect(r.status).toBe('queued');
    const bad = await ctl.db.withRole('ctl_system', claims.system('test'), (tx) =>
      notify.enqueueOrgIn(tx, { templateId: 'ORG_INVITE', toEmail: 'x@perfilalto.example', params: { link: 'https://evil.example/invitacion/abc' } }));
    expect(bad.status).toBe('blocked_by_guard');
    const s = await dispatcher.runOnce(plane);
    expect(s.orgSent).toBe(1);
    const mail = outbox.all().find((x) => x.channel === 'email');
    expect(mail).toMatchObject({ to: 'nuevo@perfilalto.example', to_masked: 'n•••@perfilalto.example', template: 'ORG_INVITE' });
  });
});

describe('org e-mails: validated links never trip the backstop (random tokens, UUID paths)', () => {
  it('an invite token containing "bS7" or a UUID with 7+ digits in its link is still sent; text digit runs are caught', async () => {
    const { guardMessage: guard } = await import('../../src/platform/notify/guard.ts');
    const g = { webOrigin: 'http://localhost:3000', orgOrigins: ['http://localhost:3100', 'http://localhost:3200'], templateId: 'ORG_INVITE', orgMail: true };
    const text = (link: string) => `Te invitaron a Perfil Alto. Activa tu cuenta con tu llave de acceso: ${link} (vence en 72 h)`;
    for (const link of ['http://localhost:3100/invitacion/abcbS7defghijklmnopqrstuvwxyz0123456789_-AB',
      'http://localhost:3200/c/cambios/0192f0aa-0000-7000-8000-000000000001']) {
      expect(guard({ text: text(link), params: { link }, kinds: { link: 'org_link' } }, g)).toBeNull();
    }
    const link = 'http://localhost:3100/x';
    expect(guard({ text: `Llama al 70000001 ${link}`, params: { link }, kinds: { link: 'org_link' } }, g)).not.toBeNull();
  });
});
