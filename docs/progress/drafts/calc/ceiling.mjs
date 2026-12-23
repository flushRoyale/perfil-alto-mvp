// Reference implementation of ceiling v0.1.0 (centavos integer math for money, floats only for ratios)
const P = {
  baseWindowMonths: 6, minUsableMonths: 3, maxLookbackMonths: 12,
  tierWeights: { verified: 1.0, self_reported_doc: 0.85, self_reported: 0 },
  lambda: 0.5,
  refShock: { durationDays: 55, depth: 0.55 },
  daysPerMonth: 30.4,
  k: 2.0,
  stressMonthsCap: 6,
  inflationWorst: 0.06,
  costFloor: { abarrotes: 0.75, comida_preparada: 0.55, ropa_textiles: 0.60, verduras_frutas: 0.65, carne_pollo: 0.75, servicios: 0.40, artesania: 0.50, otro: 0.65 },
  theta: 0.75, savingsWeights: { verified: 1.0, self_reported: 0.5 }, H: 12, annualRate: 0.18,
  benchP10: { food: [600, 1000, 1300], transport: [100, 150, 200], utilities: [70, 100, 120] },
};
const freq = { daily: 26, weekly: 52 / 12, biweekly: 26 / 12, monthly: 1 };
const bucket = (hh) => (hh <= 2 ? 0 : hh <= 4 ? 1 : 2);
function median(a) { const s = [...a].sort((x, y) => x - y); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; }
function sd(a) { if (a.length < 2) return 0; const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); }
function compute(inp) {
  const months = [...inp.months].sort((a, b) => (a.month < b.month ? 1 : -1)); // newest first
  const base = months.filter((m) => !m.shock && P.tierWeights[m.tier] > 0).slice(0, P.baseWindowMonths);
  if (base.length < P.minUsableMonths) return { C: 0, reasons: ['DATOS_INSUFICIENTES'] };
  const x = base.map((m) => m.sales * P.tierWeights[m.tier]);
  const Ymed = median(x), sigma = sd(x), mean = x.reduce((a, b) => a + b, 0) / x.length, cv = sigma / mean;
  const Yadj = Math.max(Math.min(...x), Ymed - P.lambda * sigma);
  const BC = Math.max(inp.reportedCosts ?? 0, Yadj * P.costFloor[inp.businessType]);
  const Ynet = Yadj - BC;
  const b = bucket(inp.hh), e = inp.ess;
  const food = Math.max(e.food, P.benchP10.food[b]), transport = Math.max(e.transport, P.benchP10.transport[b]), utilities = Math.max(e.utilities, P.benchP10.utilities[b]);
  const housing = e.housingMode === 'rent' ? e.rent : 0;
  const E = housing + food + transport + utilities + e.school + e.health; const Esens = food + transport;
  const O = inp.obligations.reduce((s, o) => s + (o.roundsLeft === 0 ? 0 : o.amount * freq[o.frequency]), 0);
  const S = (inp.savings ?? []).reduce((s, v) => s + v.amount * P.savingsWeights[v.tier], 0);
  const mRef = P.refShock.depth * P.refShock.durationDays / P.daysPerMonth;
  const shockMonths = months.filter((m) => m.shock);
  const mObs = shockMonths.reduce((s, m) => s + Math.max(0, Ymed - m.sales * (P.tierWeights[m.tier] || 1)) / Ymed, 0);
  const mWorst = Math.max(mRef, mObs), mStress = Math.min(P.stressMonthsCap, P.k * mWorst), p = P.k * P.inflationWorst;
  const surplus = Ynet - E - O;
  const A = P.H * surplus - mStress * Ynet - P.H * p * Esens + S;
  let C = surplus <= 0 ? 0 : Math.max(0, (P.theta * A) / P.H);
  C = Math.floor(C / 10) * 10;
  const r = P.annualRate / 12, amt = (n) => Math.floor((C * (1 - (1 + r) ** -n)) / r / 100) * 100;
  return { base: base.map((m) => m.month), x, Ymed, sigma: +sigma.toFixed(2), cv: +cv.toFixed(4), Yadj: +Yadj.toFixed(2), BC: +BC.toFixed(2), Ynet: +Ynet.toFixed(2), E, Esens, O: +O.toFixed(2), S, mRef: +mRef.toFixed(4), mObs: +mObs.toFixed(4), mStress: +mStress.toFixed(4), p, surplus: +surplus.toFixed(2), A: +A.toFixed(2), C, amounts: { 6: amt(6), 12: amt(12), 18: amt(18), 24: amt(24) }, informalShare: +(inp.obligations.filter(o=>o.informal).reduce((s,o)=>s+(o.roundsLeft===0?0:o.amount*freq[o.frequency]),0)/Ynet).toFixed(3) };
}
const juana = { businessType: 'comida_preparada', reportedCosts: 4800, hh: 4,
  months: [['2026-02', 8900], ['2026-03', 9400], ['2026-04', 9900], ['2026-05', 5200, 1], ['2026-06', 4400, 1], ['2026-07', 9300], ['2026-08', 9700], ['2026-09', 10300]].map(([month, sales, shock]) => ({ month, sales, tier: 'verified', shock: !!shock })),
  ess: { housingMode: 'rent', rent: 700, food: 1400, school: 150, transport: 250, utilities: 180, health: 80 },
  obligations: [{ kind: 'pasanaku', amount: 100, frequency: 'weekly', roundsLeft: 6, informal: true }, { kind: 'supplier', amount: 300, frequency: 'monthly', informal: true }],
  savings: [{ amount: 1500, tier: 'self_reported' }] };
const rosa = { businessType: 'ropa_textiles', reportedCosts: null, hh: 5,
  months: [['2026-02', 11200], ['2026-03', 4900], ['2026-04', 7800], ['2026-05', 1900, 1], ['2026-06', 1200, 1], ['2026-07', 12600], ['2026-08', 6100], ['2026-09', 9800]].map(([month, sales, shock]) => ({ month, sales, tier: 'self_reported_doc', shock: !!shock })),
  ess: { housingMode: 'anticretico', rent: 0, food: 900, school: 300, transport: 350, utilities: 200, health: 100 },
  obligations: [{ kind: 'family', amount: 400, frequency: 'monthly', informal: true }, { kind: 'informal_lender', amount: 150, frequency: 'weekly', informal: true }],
  savings: [] };
const mario = { businessType: 'verduras_frutas', reportedCosts: 3000, hh: 3,
  months: [['2026-03', 5100], ['2026-04', 4900], ['2026-05', 2000, 1], ['2026-06', 1500, 1], ['2026-07', 5000], ['2026-08', 5200], ['2026-09', 4800], ['2026-02', 5000]].map(([month, sales, shock]) => ({ month, sales, tier: 'verified', shock: !!shock })),
  ess: { housingMode: 'rent', rent: 500, food: 1100, school: 0, transport: 200, utilities: 120, health: 50 },
  obligations: [{ kind: 'bank_loan', amount: 450, frequency: 'monthly', informal: false }],
  savings: [] };
for (const [n, p] of Object.entries({ juana, rosa, mario })) console.log(n, JSON.stringify(compute(p)));
