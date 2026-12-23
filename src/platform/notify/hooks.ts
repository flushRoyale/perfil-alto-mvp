// POST /hooks/mensajes (§10.1, §17.6): provider-signed delivery receipts → notifications.delivered_at. No cookies,
// so CSRF does not apply (the provider signature authenticates the call); unsigned or malformed calls get 404.
import type { MessagingProvider } from '../../contracts/adapters.ts';
import { AppError } from '../../contracts/errors.ts';
import type { RouteBuilder } from '../../contracts/module.ts';
import type { Clock, PlaneHandle } from '../../contracts/platform.ts';
import { ROUTES } from '../../contracts/routes.ts';
import { applyReceipt } from './dispatcher.ts';

export const HOOK_BODY_LIMIT = 16_384;                              // §19.8 inbound webhook

export function registerReceiptsHook(r: RouteBuilder, d: { provider: MessagingProvider; plane: () => PlaneHandle; clock: Clock }): void {
  r.post(ROUTES.web.hookReceipts, { guard: 'public', bodyLimitBytes: HOOK_BODY_LIMIT }, async (c) => {
    const rawBody = new Uint8Array(await c.req.arrayBuffer());
    const headers: Record<string, string> = {};
    c.req.raw.headers.forEach((v, k) => { headers[k] = v; });
    const receipt = d.provider.parseReceipt({ headers, rawBody });
    if (!receipt) throw new AppError('not_found', 404, 'err.not_found');
    await d.plane().db.withRole('app_system', { request_id: c.var.requestId, job: 'notify.receipts' }, (tx) => applyReceipt(tx, receipt, d.clock.now()));
    return c.body(null, 204);
  });
}
