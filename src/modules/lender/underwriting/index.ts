// The underwriting analysis of one application, inside withApplicationConsent's transaction (after recordAccess):
// consented sections + the lender's own history → engine input → Analysis. Shared by the dashboard and the credit memo.
import type { ModuleContext, ScopedSection } from '../../../contracts/module.ts';
import type { ApplicationAccessCtx } from '../../../contracts/platform.ts';
import { analyze, type Analysis, type UwInput } from './engine.ts';
import { inputFrom, readHistory, termsFrom } from './input.ts';
import { DEFAULT_TERMS, policyFrom, type CreditPolicy } from './policy.ts';

export async function analysisFor(ctx: ModuleContext, a: ApplicationAccessCtx, sections: readonly ScopedSection[], query: Readonly<Record<string, unknown>>):
  Promise<{ analysis: Analysis; policy: CreditPolicy; input: UwInput }> {
  const policy = policyFrom(ctx.config);
  const history = await readHistory(a.tx, a.borrowerId);
  const input = inputFrom({ sections, history, terms: termsFrom(query, DEFAULT_TERMS), policy, reference: ctx.platform.reference });
  return { analysis: analyze(input), policy, input };
}
