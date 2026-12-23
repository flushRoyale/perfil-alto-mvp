// Borrower auth flows for tests: minimal stand-ins for the onboarding/selfservice/consent pages (JSON responses that
// carry the next CSRF token), plus helpers that drive signup, known-device login and new-device login end to end
// through HTTP, the real BorrowerAuthService and the mock messaging outbox. A4's `t.asBorrower` builds on these.
import type { Context } from 'hono';
import type { AppEnv } from '../../src/contracts/http.ts';
import type { BorrowerId } from '../../src/contracts/primitives.ts';
import { ROUTES } from '../../src/contracts/routes.ts';
import { requireStepUp } from '../../src/platform/auth/guards.ts';
import { botFormFields, useStepUp } from '../../src/platform/auth/borrower/index.ts';
import { DEV_PIN } from '../../src/contracts/personas.ts';
import { FoundationPage, renderPage } from '../../src/platform/http/views.tsx';
import type { TestBrowser, BrowserResponse } from './http.ts';
import type { TestEdge } from './edge.ts';

const json = (c: Context<AppEnv>, body: Record<string, unknown>, status = 200) => c.json({ ...body, csrf: c.var.csrfToken ?? null }, status as 200);
const field = async (c: Context<AppEnv>, k: string): Promise<string> => {
  const b = await c.req.parseBody();
  return typeof b[k] === 'string' ? (b[k] as string) : '';
};

/** Registers the test stand-ins once per edge (routes owned by onboarding / selfservice / consent). */
export function mountTestAuthRoutes(t: TestEdge): void {
  const auth = t.edge.borrowerAuth.service;
  const onb = t.edge.apps.web.routes('onboarding');
  onb.get(ROUTES.web.signup, { guard: 'pre_auth' }, async (c) => renderPage(c, (
    <FoundationPage title="Crear" nonce={c.var.nonce} synthetic>
      <form method="post"><input type="hidden" name="_csrf" value={c.var.csrfToken ?? ''} /><input type="hidden" name="_bt" value={botFormFields(c).token} /></form>
    </FoundationPage>)));
  onb.post(ROUTES.web.signup, { guard: 'pre_auth' }, async (c) => {
    const { flowId } = await auth.flows.start(c, 'signup', { phoneE164: await field(c, 'telefono') });
    return json(c, { flowId, sent: await auth.otp.send(c, { purpose: 'signup', flowId }) });
  });
  onb.post(ROUTES.web.signupCode, { guard: 'pre_auth' }, async (c) => {
    const f = await auth.currentFlow(c);
    if (!f?.otpChallengeId) return json(c, { ok: false }, 400);
    return json(c, { ...(await auth.otp.verify(c, f.otpChallengeId, await field(c, 'codigo'))) });
  });
  onb.post(ROUTES.web.signupPin, { guard: 'pre_auth' }, async (c) => {
    const f = await auth.currentFlow(c);
    if (!f) return json(c, { ok: false }, 400);
    return json(c, { ...(await auth.flows.completeSignup(c, f.flowId, await field(c, 'pin'))) });
  });
  onb.get(ROUTES.web.login, { guard: 'pre_auth' }, async (c) => json(c, {}));
  onb.post(ROUTES.web.login, { guard: 'pre_auth' }, async (c) => {
    const { flowId } = await auth.flows.start(c, 'login_new_device', { phoneE164: await field(c, 'telefono') });
    return json(c, { flowId, sent: await auth.otp.send(c, { purpose: 'login_new_device', flowId }) });
  });
  onb.post(ROUTES.web.loginCode, { guard: 'pre_auth' }, async (c) => {
    const f = await auth.currentFlow(c);
    if (!f?.otpChallengeId) return json(c, { ok: false }, 400);
    return json(c, { ...(await auth.otp.verify(c, f.otpChallengeId, await field(c, 'codigo'))) });
  });
  onb.post(ROUTES.web.loginPin, { guard: 'pre_auth' }, async (c) => {
    const f = await auth.currentFlow(c);
    if (f && f.kind === 'login_new_device' && f.state === 'otp_ok') return json(c, { ...(await auth.flows.completeNewDeviceLogin(c, f.flowId, await field(c, 'pin'))), ok: true });
    return json(c, { ...(await auth.loginKnownDevice(c, { borrowerId: (await field(c, 'borrower')) as BorrowerId, pin: await field(c, 'pin') })) });
  });
  const self = t.edge.apps.web.routes('selfservice');
  self.get(ROUTES.web.sHome, { guard: 'borrower' }, async (c) => {
    const b = c.var.borrower;
    return json(c, { borrowerId: b?.borrowerId, deviceStatus: b?.device.status, staffMarked: b?.device.staffMarked, authMethod: b?.authMethod, phoneHint: b?.phoneHint });
  });
  const consent = t.edge.apps.web.routes('consent');
  consent.get(ROUTES.web.share, { guard: 'borrower_consent_capable' }, async (c) => json(c, { ok: true }));
  consent.post(ROUTES.web.share, { guard: 'borrower_consent_capable' },
    requireStepUp('consent.grant', async (c) => ({ draft: await field(c, 'draft') }), async () => 'Compartir tus datos con Banco A por 30 días'),
    async (c) => {
      const b = c.var.borrower;
      const proof = c.var.stepUp;
      if (!b || !proof) return json(c, { ok: false }, 400);
      await t.plane.db.withRole('app_borrower', b.claims({ step_up_id: proof.id }), (tx) => useStepUp(tx, proof, t.clock.now()));
      return json(c, { ok: true, stepUpId: proof.id, actionHash: proof.actionHashHex });
    });
}

export const takeCsrf = (b: TestBrowser, r: BrowserResponse): BrowserResponse => {
  try {
    const j = JSON.parse(r.text) as { csrf?: string | null };
    if (j.csrf) b.csrf = j.csrf;
  } catch { /* html: TestBrowser already took the token */ }
  return r;
};

export const parsed = <T = Record<string, unknown>>(r: BrowserResponse): T => JSON.parse(r.text) as T;

/** Signs up a new borrower on this browser (bot token aged 4 s, OTP from the outbox). Returns its id. */
export async function signUp(t: TestEdge, b: TestBrowser, phone: string, pin = DEV_PIN): Promise<BorrowerId> {
  const page = await b.get('/crear');
  const bt = /name="_bt" value="([^"]+)"/.exec(page.text)?.[1] as string;
  t.clock.advance('4s');
  const start = takeCsrf(b, await b.post('/crear', { telefono: phone, _bt: bt, sitio_web: '' }));
  if (start.status !== 200) throw new Error(`signup start failed: ${start.status} ${start.text}`);
  await t.runNotify();
  await t.runNotify();                                               // SMS fallback for numbers without WhatsApp
  const code = t.outbox.otpFor(phone);
  takeCsrf(b, await b.post('/crear/codigo', { codigo: code as string }));
  const done = takeCsrf(b, await b.post('/crear/pin', { pin }));
  if (done.status !== 200) throw new Error(`signup pin failed: ${done.status} ${done.text}`);
  takeCsrf(b, await b.get('/s/inicio'));
  return parsed<{ borrowerId: BorrowerId }>(done).borrowerId;
}

/** Logs in on a device already bound to the borrower. */
export async function loginKnown(b: TestBrowser, borrowerId: string, pin = DEV_PIN): Promise<BrowserResponse> {
  takeCsrf(b, await b.get('/entrar'));
  const r = takeCsrf(b, await b.post('/entrar/pin', { borrower: borrowerId, pin }));
  if (parsed<{ ok?: boolean }>(r).ok) takeCsrf(b, await b.get('/s/inicio'));
  return r;
}

/** Logs in on a new device: phone → OTP → PIN (the device starts cooling off). */
export async function loginNewDevice(t: TestEdge, b: TestBrowser, phone: string, pin = DEV_PIN): Promise<BrowserResponse> {
  takeCsrf(b, await b.get('/entrar'));
  takeCsrf(b, await b.post('/entrar', { telefono: phone }));
  await t.runNotify();
  await t.runNotify();
  takeCsrf(b, await b.post('/entrar/codigo', { codigo: t.outbox.otpFor(phone) as string }));
  const r = takeCsrf(b, await b.post('/entrar/pin', { pin }));
  if (r.status === 200) takeCsrf(b, await b.get('/s/inicio'));
  return r;
}
