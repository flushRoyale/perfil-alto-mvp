// Home cards (§10.2): slot 1 "Compartir con Banco A" when the profile is ready and nothing is shared yet; slot 2 the
// active permissions with "Cancelar" (tap 1 of the ≤ 3-tap revoke path).
import type { HomeCardProvider } from '../../contracts/module.ts';
import { ROUTES, href } from '../../contracts/routes.ts';
import { formatDateEs } from '../../platform/i18n/es.ts';
import { Card } from '../../platform/ui/index.ts';
import { COPY_ES } from './copy.es.ts';

const H = COPY_ES.home;

export const CONSENT_HOME_CARDS: readonly HomeCardProvider[] = [
  {
    id: 'consent.share', slot: 1, order: 20,
    async render(ctx) {
      if (ctx.borrower.kycStatus !== 'verified') return null;
      const list = await ctx.services.consent.listForBorrower(ctx.tx, ctx.borrower.borrowerId);
      if (list.some((x) => x.status === 'active')) return null;
      return <Card title={H.shareTitle} icon="shield" href={ROUTES.web.share.path} action={H.shareAction}><p>{H.shareBody}</p></Card>;
    },
  },
  {
    id: 'consent.active', slot: 2, order: 10,
    async render(ctx) {
      const list = (await ctx.services.consent.listForBorrower(ctx.tx, ctx.borrower.borrowerId)).filter((x) => x.status === 'active');
      if (list.length === 0) return null;
      return (
        <Card title={H.activeTitle} icon="lock">
          <ul class="list">{list.map((x) => (
            <li>{x.lenderDisplayName} {COPY_ES.consents.canSee} {formatDateEs(x.expiresAt)}{' '}
              <a class="button secondary" href={href(ROUTES.web.consentRevoke, { id: x.consentId })}>{COPY_ES.consents.cancel}</a></li>
          ))}</ul>
        </Card>
      );
    },
  },
];
