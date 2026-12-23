import fs from 'node:fs';
const src = fs.readFileSync(new URL('./ceiling.mjs', import.meta.url), 'utf8');
// reuse compute by eval-ing the top part (up to personas)
const top = src.split('const juana')[0];
const mod = new Function(top + '; return { compute, P };')();
const { compute, P } = mod;
const mk = (rows, tier) => rows.map(([month, sales, shock]) => ({ month, sales, tier, shock: !!shock }));
const juana = { businessType: 'comida_preparada', reportedCosts: 6000, hh: 4,
  months: mk([['2026-02',12600],['2026-03',13200],['2026-04',13900],['2026-05',7100,1],['2026-06',6000,1],['2026-07',13100],['2026-08',13600],['2026-09',14400]], 'verified'),
  ess: { housingMode: 'rent', rent: 700, food: 1400, school: 150, transport: 250, utilities: 180, health: 80 },
  obligations: [{ kind: 'pasanaku', amount: 100, frequency: 'weekly', roundsLeft: 6, informal: true }, { kind: 'supplier', amount: 300, frequency: 'monthly', informal: true }],
  savings: [{ amount: 1500, tier: 'self_reported' }] };
const rosa = { businessType: 'ropa_textiles', reportedCosts: null, hh: 5,
  months: mk([['2026-02',19800],['2026-03',11400],['2026-04',15900],['2026-05',4300,1],['2026-06',3100,1],['2026-07',21700],['2026-08',12800],['2026-09',17600]], 'self_reported_doc'),
  ess: { housingMode: 'anticretico', rent: 0, food: 900, school: 200, transport: 350, utilities: 200, health: 100 },
  obligations: [{ kind: 'family', amount: 300, frequency: 'monthly', informal: true }, { kind: 'informal_lender', amount: 100, frequency: 'weekly', informal: true }],
  savings: [] };
const mario = { businessType: 'verduras_frutas', reportedCosts: 3000, hh: 3,
  months: mk([['2026-02',5000],['2026-03',5100],['2026-04',4900],['2026-05',2000,1],['2026-06',1500,1],['2026-07',5000],['2026-08',5200],['2026-09',4800]], 'verified'),
  ess: { housingMode: 'rent', rent: 500, food: 1100, school: 0, transport: 200, utilities: 120, health: 50 },
  obligations: [{ kind: 'bank_loan', amount: 450, frequency: 'monthly', informal: false }], savings: [] };
for (const [n, p] of Object.entries({ juana, rosa, mario })) console.log(n, JSON.stringify(compute(p)));
// sensitivity for juana
const save = { k: P.k, lambda: P.lambda, theta: P.theta };
for (const k of [1, 1.5, 2, 3]) { P.k = k; console.log('juana k=' + k, compute(juana).C, ' rosa', compute(rosa).C); }
P.k = save.k;
for (const l of [0, 0.5, 1]) { P.lambda = l; console.log('lambda=' + l, 'juana', compute(juana).C, 'rosa', compute(rosa).C); }
P.lambda = save.lambda;
// counterfactuals for rosa reasons
const rosaNoInformal = { ...rosa, obligations: [] };
const rosaRepFood = JSON.parse(JSON.stringify(rosa)); 
const rosaVerified = { ...rosa, months: rosa.months.map(m => ({ ...m, tier: 'verified' })) };
P.lambda = 0; const rosaNoVol = compute(rosa).C; P.lambda = save.lambda;
console.log('rosa base', compute(rosa).C, 'noInformal', compute(rosaNoInformal).C, 'allVerified', compute(rosaVerified).C, 'noVolatility', rosaNoVol);
const juanaNoSav = { ...juana, savings: [] };
console.log('juana base', compute(juana).C, 'noSavings', compute(juanaNoSav).C, 'noObligations', compute({ ...juana, obligations: [] }).C);
