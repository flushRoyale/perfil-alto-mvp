// GeoIp for org-user logins only (§1.2, A05/A06): a static table. Private and loopback addresses are El Alto; the
// documentation ranges 198.51.100.0/24 (Lima) and 203.0.113.0/24 (Madrid) drive the impossible-travel tests.
// Never used for borrowers (no geolocation of borrowers, §1.4).
import type { GeoIp } from '../../contracts/adapters.ts';
import { canonicalIp, ipInAny, isNonPublicIp } from './net.ts';

const TABLE: readonly { cidrs: readonly string[]; country: string; city: string; coords: readonly [number, number] }[] = [
  { cidrs: ['198.51.100.0/24'], country: 'PE', city: 'Lima', coords: [-12.0464, -77.0428] },
  { cidrs: ['203.0.113.0/24'], country: 'ES', city: 'Madrid', coords: [40.4168, -3.7038] },
];
const EL_ALTO = { country: 'BO', city: 'El Alto', coords: [-16.5043, -68.1633] as const };

export const staticGeoIp: GeoIp = {
  lookup(raw) {
    const ip = canonicalIp(raw);
    if (!ip) return null;
    for (const row of TABLE) if (ipInAny(ip, row.cidrs)) return { country: row.country, city: row.city, coords: row.coords };
    if (isNonPublicIp(ip)) return { country: EL_ALTO.country, city: EL_ALTO.city, coords: EL_ALTO.coords };
    return null;
  },
};

/** Great-circle distance in km (impossible travel: > 900 km/h, A05). */
export function distanceKm(a: readonly [number, number], b: readonly [number, number]): number {
  const rad = (d: number): number => (d * Math.PI) / 180;
  const dLat = rad(b[0] - a[0]);
  const dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
