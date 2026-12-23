import fs from 'node:fs';
const src = fs.readFileSync(new URL('./ceiling.mjs', import.meta.url), 'utf8');
const { compute, P } = new Function(src.split('const juana')[0] + '; return { compute, P };')();
const mk = (rows, tier) => rows.map(([month, sales, shock]) => ({ month, sales, tier, shock: !!shock }));
const rosa = { businessType: 'ropa_textiles', reportedCosts: null, hh: 5,
  months: mk([['2026-02',19800],['2026-03',11400],['2026-04',15900],['2026-05',4300,1],['2026-06',3100,1],['2026-07',21700],['2026-08',12800],['2026-09',17600]], 'self_reported_doc'),
  ess: { housingMode: 'anticretico', rent: 0, food: 900, school: 200, transport: 350, utilities: 200, health: 100 },
  obligations: [{ kind: 'family', amount: 300, frequency: 'monthly', informal: true }, { kind: 'informal_lender', amount: 100, frequency: 'weekly', informal: true }], savings: [] };
// food floor counterfactual: disable floor by lowering benchmark
const saveB = JSON.parse(JSON.stringify(P.benchP10));
P.benchP10.food = [0,0,0]; console.log('rosa with reported food (no floor):', compute(rosa).C); P.benchP10 = saveB;
// personal shock counterfactual: cap mObs to mRef by removing shock months
console.log('rosa without personal shock data:', compute({ ...rosa, months: rosa.months.filter(m => !m.shock) }).C);
const r = compute(rosa); console.log('rosa detail', JSON.stringify(r));
const mario = { businessType: 'verduras_frutas', reportedCosts: 3000, hh: 3,
  months: mk([['2026-02',5000],['2026-03',5100],['2026-04',4900],['2026-05',2000,1],['2026-06',1500,1],['2026-07',5000],['2026-08',5200],['2026-09',4800]], 'verified'),
  ess: { housingMode: 'rent', rent: 500, food: 1100, school: 0, transport: 200, utilities: 120, health: 50 },
  obligations: [{ kind: 'bank_loan', amount: 450, frequency: 'monthly', informal: false }], savings: [] };
console.log('mario no bank loan:', JSON.stringify(compute({ ...mario, obligations: [] })));
// what Mario needs: sales level for positive C
for (const s of [6000, 7000, 8000, 9000]) { const m2 = { ...mario, reportedCosts: null, months: mario.months.map(m => ({ ...m, sales: m.shock ? m.sales : Math.round(m.sales * s / 5000) })) }; console.log('mario sales~' + s, compute(m2).C); }
