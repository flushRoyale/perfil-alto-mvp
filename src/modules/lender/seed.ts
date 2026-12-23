// Lender seed (DESIGN §27.3): Banco A's own core-banking repayment history (synthetic extract) for two personas.
// Juana repaid a 12-month loan in 2025 on time; Mario has a current Banco A loan with two late payments (12 and 20 days);
// Pedro has no history with Banco A. Idempotent (UNIQUE lender + loan + period).
import type { SeedContext } from '../../contracts/module.ts';
import { PERSONAS } from '../../contracts/personas.ts';
import { sql } from '../../platform/db/sql.ts';

const B = PERSONAS.orgs.bancoa.id;
const periods = (from: string, n: number): string[] => {
  const [y, m] = from.split('-').map(Number) as [number, number];
  return Array.from({ length: n }, (_, i) => { const t = y * 12 + (m - 1) + i; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; });
};

export const CORE_HISTORY: readonly { persona: 'juana' | 'mario'; loanRef: string; rows: readonly { period: string; status: string; daysLate: number }[] }[] = [
  { persona: 'juana', loanRef: 'BCA-L-000514', rows: [...periods('2025-01', 12).map((p) => ({ period: p, status: 'on_time', daysLate: 0 })), { period: '2026-01', status: 'paid_off', daysLate: 0 }] },
  { persona: 'mario', loanRef: 'BCA-L-000733', rows: periods('2025-12', 10).map((p, i) => ({ period: p, status: i === 3 || i === 7 ? 'late' : 'on_time', daysLate: i === 3 ? 12 : i === 7 ? 20 : 0 })) },
];

export async function seedLender(ctx: SeedContext): Promise<void> {
  await ctx.system(async (tx) => {
    for (const h of CORE_HISTORY) {
      for (const r of h.rows) {
        await tx.execute(sql`INSERT INTO lender_core_history (id, lender_id, borrower_id, loan_ref, period, status, days_late, loaded_at)
          VALUES (${ctx.platform.ids.uuid()}, ${B}, ${PERSONAS.borrowers[h.persona].id}, ${h.loanRef}, ${r.period}, ${r.status}, ${r.daysLate}, ${ctx.clock.now()})
          ON CONFLICT (lender_id, loan_ref, period) DO NOTHING`);
      }
    }
  });
}
