// §6.1 borrower passkeys: registration needs a completed passkey.register step-up on a trusted device (platform
// authenticator, UV required); the passkey logs in only on its own device; revoking the device revokes it.
import type { Context } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppEnv } from '../../src/contracts/http.ts';
import { DEV_PIN } from '../../src/contracts/personas.ts';
import { ROUTES } from '../../src/contracts/routes.ts';
import { requireStepUp } from '../../src/platform/auth/guards.ts';
import { adminSql } from '../harness/index.ts';
import { mountTestAuthRoutes, parsed, signUp, takeCsrf } from '../harness/borrowerFlows.tsx';
import { openTestEdge, type TestEdge } from '../harness/edge.ts';
import { SoftwareAuthenticator, type CreationOptionsJSON, type RequestOptionsJSON } from '../harness/webauthn.ts';

let t: TestEdge;
beforeAll(async () => {
  t = await openTestEdge();
  mountTestAuthRoutes(t);
  const auth = t.edge.borrowerAuth.service;
  const self = t.edge.apps.web.routes('selfservice');
  self.post(ROUTES.web.devices, { guard: 'borrower' }, requireStepUp('passkey.register', async () => ({}), async () => 'Registrar tu huella en este teléfono'),
    async (c: Context<AppEnv>) => {
      const body = await c.req.parseBody();
      if (typeof body.credential === 'string') {
        await auth.passkeys.register(c, JSON.parse(body.credential));
        return c.json({ registered: true, csrf: c.var.csrfToken });
      }
      return c.json({ options: await auth.passkeys.registrationOptions(c), csrf: c.var.csrfToken });
    });
  const onb = t.edge.apps.web.routes('onboarding');
  onb.get(ROUTES.web.loginPasskey, { guard: 'pre_auth' }, async (c) => c.json({ options: await auth.passkeys.loginOptions(c), csrf: c.var.csrfToken }));
  onb.post(ROUTES.web.loginPasskey, { guard: 'pre_auth' }, async (c) => {
    const body = await c.req.parseBody();
    return c.json({ ...(await auth.loginKnownDevice(c, { passkeyResponse: JSON.parse(String(body.credential)) })), csrf: c.var.csrfToken });
  });
});
afterAll(() => t.close());

describe('borrower passkeys', () => {
  it('registers after a passkey.register step-up and logs in with it on the same device only', async () => {
    const b = t.browser('web');
    const id = await signUp(t, b, '+59170000301');
    const r = await b.post('/s/mis-datos/telefonos', {});
    expect(r.status).toBe(303);
    await b.post(r.location as string, { pin: DEV_PIN });
    await t.runNotify();
    await b.post(r.location as string, { codigo: t.outbox.otpFor('+59170000301') as string });
    takeCsrf(b, await b.get('/s/inicio'));
    const opts = parsed<{ options: CreationOptionsJSON & { authenticatorSelection: Record<string, string> } }>(takeCsrf(b, await b.post('/s/mis-datos/telefonos', {})));
    expect(opts.options.authenticatorSelection).toMatchObject({ authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' });
    const authn = new SoftwareAuthenticator();
    const cred = authn.createCredential(opts.options, 'http://localhost:3000');
    const reg = parsed(takeCsrf(b, await b.post('/s/mis-datos/telefonos', { credential: JSON.stringify(cred) })));
    expect(reg).toMatchObject({ registered: true });
    const pk = await adminSql<{ device_id: string }>(t.bob.db, 'SELECT device_id FROM borrower_passkeys WHERE borrower_id = $1 AND revoked_at IS NULL', [id]);
    expect(pk).toHaveLength(1);
    // log out, then "Entrar con huella" on this device
    takeCsrf(b, await b.post('/salir', {}));
    const lo = parsed<{ options: RequestOptionsJSON }>(takeCsrf(b, await b.get('/entrar/huella')));
    const assertion = authn.getAssertion(lo.options, 'http://localhost:3000');
    expect(parsed(takeCsrf(b, await b.post('/entrar/huella', { credential: JSON.stringify(assertion) })))).toMatchObject({ ok: true });
    expect(parsed(await b.get('/s/inicio'))).toMatchObject({ borrowerId: id, authMethod: 'passkey' });
    // another device cannot use it (no options, and a replayed assertion is refused)
    const other = t.browser('web');
    expect((await other.get('/entrar/huella')).status).toBe(400);
    takeCsrf(other, await other.get('/entrar'));
    expect(parsed(await other.post('/entrar/huella', { credential: JSON.stringify(assertion) }))).toMatchObject({ ok: false, reason: 'passkey_invalid' });
    // UV=false is refused
    takeCsrf(b, await b.post('/salir', {}));
    const lo2 = parsed<{ options: RequestOptionsJSON }>(takeCsrf(b, await b.get('/entrar/huella')));
    expect(parsed(await b.post('/entrar/huella', { credential: JSON.stringify(authn.getAssertion(lo2.options, 'http://localhost:3000', { uv: false })) })))
      .toMatchObject({ ok: false, reason: 'passkey_invalid' });
  });
});
