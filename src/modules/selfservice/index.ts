// Module selfservice (MVP scope, DESIGN §27.2): the public home, the borrower home composed from every module's home
// cards, Mis datos and the access log with its near-real-time feed. Downloads, deletion, the rebuild track, complaints
// and the public information pages are postponed.
import type { ModuleManifest } from '../../contracts/module.ts';
import { SELFSERVICE_HOME_CARDS, selfserviceRoutes } from './routes.tsx';

export const manifest: ModuleManifest = {
  key: 'selfservice',
  title: 'Borrower home, Mis datos and the access log (MVP scope)',
  specRefs: ['F5', '§10.2', '§10.7', '§18.5'],
  routes: { web: selfserviceRoutes },
  homeCards: SELFSERVICE_HOME_CARDS,
};
