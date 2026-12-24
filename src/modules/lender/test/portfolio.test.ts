// Portfolio view (DESIGN §27.5): the simulated book is deterministic, tiers follow the DSCR floors, EL = PD × LGD × EAD
// adds up, and /p/panel is for risk managers only (a loan officer gets the 404 page).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestPlatform, type TestPlatform } from '../../../../test/harness/createTestPlatform.ts';
import { LGD_BPS, PD_BPS, TIERS, buildBook, tierOf } from '../portfolio/book.ts';

describe('simulated book', () => {
  const book = buildBook();
  it('is deterministic and has 50 loans', () => {
    expect(book.loans).toHaveLength(50);
    expect(JSON.stringify(buildBook())).toBe(JSON.stringify(book));
    expect(buildBook(7).totals).not.toEqual(book.totals);
  });
  it('tiers follow the DSCR floors; every tier is populated', () => {
    expect([tierOf(2500), tierOf(2000), tierOf(1999), tierOf(1500), tierOf(1250), tierOf(1249), tierOf(null)])
      .toEqual(['bajo', 'bajo', 'moderado', 'moderado', 'elevado', 'alto', 'alto']);
    for (const l of book.loans) expect(l.tier).toBe(tierOf(l.dscrMilli));
    for (const t of TIERS) expect(book.tiers.find((x) => x.tier === t)?.loans).toBeGreaterThan(0);
  });
  it('EL = PD × LGD × EAD per loan, and the tiers and totals add up', () => {
    for (const l of book.loans) {
      expect(l.pdBps).toBe(PD_BPS[l.tier]);
      expect(l.lgdBps).toBe(l.secured ? LGD_BPS.secured : LGD_BPS.unsecured);
      expect(l.elCentavos).toBe(Math.round((l.eadCentavos * l.pdBps * l.lgdBps) / 100_000_000));
      expect(l.eadCentavos).toBeLessThanOrEqual(l.amountCentavos);
    }
    expect(book.tiers.reduce((s, t) => s + t.loans, 0)).toBe(50);
    expect(book.tiers.reduce((s, t) => s + t.elCentavos, 0)).toBe(book.totals.elCentavos);
    expect(book.totals.elBps).toBe(Math.round((book.totals.elCentavos * 10_000) / book.totals.eadCentavos));
    expect(book.totals.elBps).toBeGreaterThan(100);                    // a plausible microfinance book: 1–6 % expected loss
    expect(book.totals.elBps).toBeLessThan(600);
  });
});

describe('/p/panel', () => {
  let t: TestPlatform;
  beforeAll(async () => { t = await createTestPlatform({ modules: ['onboarding', 'lender'], fakes: 'others', listeners: [] }); });
  afterAll(() => t.close());

  it('a risk manager sees the tiers, the assumptions and the 50 synthetic loans', async () => {
    const raul = await t.asOrgUser('raul');
    const r = await raul.browser.get('/p/panel');
    expect(r.status).toBe(200);
    expect(r.text).toContain('Panel de cartera (simulación)');
    expect(r.text).toContain('No son clientes reales');
    expect(r.text).toContain('Pérdida esperada');
    expect((r.text.match(/BCA-L-\d{6}/g) ?? []).length).toBe(50);
    expect(r.text).not.toMatch(/Juana|Mario|Pedro/);
  });

  it('a loan officer (no portal.dashboard.view) gets the 404 page', async () => {
    const ana = await t.asOrgUser('ana');
    expect((await ana.browser.get('/p/panel')).status).toBe(404);
  });
});
