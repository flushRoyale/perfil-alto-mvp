// Synthetic profile data of the personas (DESIGN §22.2, §14.10; the same figures as src/contracts/fakes/profile.fake.ts).
// The Banco A pull is dated 2026-10-02 and covers Oct 2025 – Sep 2026; May–June 2026 fall in the registered blockade.
import type { BorrowerPersonaKey } from '../../contracts/personas.ts';
import type { YearMonth } from '../../contracts/primitives.ts';
import type { Frequency, HousingMode, ObligationKind } from '../../contracts/vocab.ts';

export const PULL_AT = '2026-10-02T03:00:00.000Z';
export const LOOKBACK: readonly YearMonth[] = ['2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06',
  '2026-07', '2026-08', '2026-09'] as YearMonth[];

const bs = (n: number): number => n * 100;

export interface ObligationSeed {
  kind: ObligationKind; frequency: Frequency; details: Record<string, string | number | boolean | null>;
  monthlyEquivCentavos: number; verified: boolean;
}
export interface AssetSeed { kind: 'inventory' | 'equipment' | 'vehicle' | 'other'; description: string; valueCentavos: number; acquiredYear: number | null }
export interface ProfileSeed {
  qrMonthlyBs: readonly number[] | null;                     // 12 values, LOOKBACK order (verified, Banco A pull)
  costsCentavos: number | null;                              // declared monthly business costs
  essentials: { householdSize: number; students: number; housingMode: HousingMode;
    amounts: { rent: number; food: number; school: number; transport: number; utilities: number; health: number } } | null;
  obligations: readonly ObligationSeed[];
  savingsCentavos: number | null;
  assets: readonly AssetSeed[];
}

export const PROFILE_SEED: Partial<Record<BorrowerPersonaKey, ProfileSeed>> = {
  juana: {
    qrMonthlyBs: [12_900, 13_300, 14_100, 12_800, 12_600, 13_200, 13_900, 6_300, 6_805, 13_100, 13_600, 14_400],
    costsCentavos: bs(6_000),
    essentials: { householdSize: 4, students: 2, housingMode: 'own',
      amounts: { rent: 0, food: bs(1_400), school: bs(600), transport: bs(250), utilities: bs(160), health: bs(350) } },
    obligations: [
      { kind: 'pasanaku', frequency: 'weekly', details: { group_size: 10, contribution_centavos: bs(100), turn_received: false, rounds_left: 6 },
        monthlyEquivCentavos: 43_333, verified: false },
      { kind: 'supplier_credit', frequency: 'monthly', details: { balance_centavos: bs(2_400), payment_centavos: bs(300) },
        monthlyEquivCentavos: bs(300), verified: false },
    ],
    savingsCentavos: bs(1_500),
    assets: [
      { kind: 'equipment', description: 'Cocina industrial, refrigerador y mesas del puesto', valueCentavos: bs(9_000), acquiredYear: 2021 },
      { kind: 'inventory', description: 'Insumos y mercadería del puesto', valueCentavos: bs(3_500), acquiredYear: null },
    ],
  },
  mario: {
    qrMonthlyBs: [4_900, 5_000, 5_100, 4_950, 5_000, 5_100, 4_900, 1_700, 1_800, 5_000, 5_200, 4_800],
    costsCentavos: bs(3_000),
    essentials: { householdSize: 3, students: 1, housingMode: 'rent',
      amounts: { rent: bs(450), food: bs(1_100), school: bs(120), transport: bs(200), utilities: bs(100), health: 0 } },
    obligations: [
      { kind: 'bank_loan', frequency: 'monthly', details: { institution: 'Banco A', payment_centavos: bs(450), installments_left: 14 },
        monthlyEquivCentavos: bs(450), verified: true },
    ],
    savingsCentavos: null,
    assets: [
      { kind: 'vehicle', description: 'Camioneta usada para llevar verduras (2009)', valueCentavos: bs(38_000), acquiredYear: 2019 },
      { kind: 'inventory', description: 'Verduras y frutas en el puesto', valueCentavos: bs(2_000), acquiredYear: null },
    ],
  },
  pedro: {
    qrMonthlyBs: [10_200, 10_600, 11_000, 10_400, 10_100, 10_800, 11_200, 5_400, 5_900, 10_900, 11_300, 11_600],
    costsCentavos: null,
    essentials: null,
    obligations: [],
    savingsCentavos: null,
    assets: [
      { kind: 'inventory', description: 'Abarrotes en la tienda', valueCentavos: bs(15_000), acquiredYear: null },
      { kind: 'equipment', description: 'Vitrinas y congeladora', valueCentavos: bs(4_000), acquiredYear: 2020 },
    ],
  },
  rosa: {
    qrMonthlyBs: null,                                       // her income comes from statements (documents module, postponed)
    costsCentavos: null,
    essentials: { householdSize: 5, students: 1, housingMode: 'family',
      amounts: { rent: 0, food: bs(900), school: bs(250), transport: bs(350), utilities: bs(150), health: bs(100) } },
    obligations: [
      { kind: 'family_loan', frequency: 'monthly', details: { balance_centavos: bs(3_000), payment_centavos: bs(300) }, monthlyEquivCentavos: bs(300), verified: false },
      { kind: 'informal_lender', frequency: 'weekly', details: { balance_centavos: bs(2_000), payment_centavos: bs(100) }, monthlyEquivCentavos: 43_333, verified: false },
    ],
    savingsCentavos: null,
    assets: [],
  },
};
