# Perfil Alto MVP: instructions for Claude sessions

Read this first, then `README.md`, `docs/CONVENTIONS.md` (coding and agent conventions, binding), `docs/DESIGN.md` (technical source of truth) and `docs/workplan.json` + `docs/progress/` (what's done).

## Context (handoff 2026-12-23)
- Built Oct 12–20, 2026 in VS Code. Phase A (foundation) is complete; the Phase B modules are not built yet (progress notes exist in `docs/progress/module-*.md`).
- The folder moved from `~/Desktop/vibeapptest` to `~/Code/vibeapptest`. Old absolute paths in docs and `docs/progress/workflows/*.js` still say `~/Desktop/...`: fix them to relative paths or the new location when you touch them.
- Backed up 2026-12-23 to the **private** GitHub repo `flushRoyale/perfil-alto` (branch `main`, first commit 3b88331).
- **Synthetic data only.** Never add real names, IDs, phone numbers or bank data.

## Goal of this session
Finish the project to a state that's worth showing on GitHub: a working, demo-able MVP, not every line of the 6,000-line design.
1. Check that Phase A still installs and passes: `export PATH=$PWD/.tools/node/bin:$PATH && npm ci && npm test`. Report the real output.
2. Propose a **scoped Phase B**: the smallest set of modules that gives a demo of the core story (borrower builds a profile → gives consent with a PIN → lender reads it → borrower sees the access log). Estimate effort; wait for the owner's OK before building.
3. Build module by module with tests (`npm run test:module -- <key>`), committing and pushing after each green module.
4. Make the repo presentable: a short English portfolio summary at the top of `README.md` (problem, what it does, architecture, security choices, how to run the demo), screenshots or a short GIF of the demo, and a "status / what's next" section. Keep claims honest: it's an MVP on synthetic data, not a launched product.

## Banking pivot (decided by the owner 2026-12-23): build Phase B around this
The owner was a microfinance credit officer (vehicle loans in La Paz). Phase B centers on a **lender underwriting flow that ends in a PDF credit memo**:
1. **Merchant profile + consent** (existing design: PIN consent, access log). Keep it minimal.
2. **Financial statement generator**: from a merchant's synthetic data (QR sales, expenses, existing debts) build a 6–12 month income statement, a cash-flow statement (most important for informal businesses) and a simple balance sheet (inventory, equipment/vehicle, debts). Assumptions written in the output.
3. **Underwriting dashboard** in the lender portal: DSCR, debt-to-income, revenue volatility (coefficient of variation), seasonality, payment history, each shown against configurable lender policy thresholds.
4. **PDF credit memo** ("Download credit memo"): borrower profile, the 5 Cs, financial spread, ratio table, proposed terms (amount, tenor, monthly payment), stress test (sales −20%), collateral, recommendation, and a last page with the consent record and access log. This is the centerpiece: its screenshots go at the top of the README.
5. Optional, only if time allows: a portfolio view of ~50 synthetic merchants with risk tiers and expected loss.
- **Regulatory framing:** the spec says no credit score is shown or sold (credit-bureau activity in Bolivia). Keep that: the memo is the **lender's own internal assessment** of its own applicant, not a score sold to third parties. Mark it "pending counsel" in the docs.
- PDF library: follow `docs/CONVENTIONS.md` (pinned versions, install scripts off). Prefer a pure-JS option or HTML rendered to PDF; justify the choice in `docs/progress/`.
- Update `docs/DESIGN.md` / `docs/workplan.json` with the pivot before building, and propose effort estimates first.

## Rules
- **Visibility:** this working repo (`perfil-alto`) stays private. The public showcase is `flushRoyale/perfil-alto-mvp` (see the status log). Making it public is the owner's decision: ask for an explicit yes first. Before asking, run `npm run check` (includes the secrets scan) and a manual scan for personal data and keys in tracked files.
- `var/`, `node_modules/`, `.tools/` stay git-ignored and local (vault, certs, data).
- Commits: plain messages in English. **Never add Co-Authored-By, "Generated with Claude" or any AI attribution line.**
- Push only to `origin` (`flushRoyale/perfil-alto`) and, for the public copy, `flushRoyale/perfil-alto-mvp`. Don't create other repos, deploy a running server, or contact any bank, ASFI or anyone else. The owner approved (2026-12-25) a static demo site on GitHub Pages built with `npm run site` (branch `gh-pages` of perfil-alto-mvp).
- Regulatory and legal points in the spec are marked "pending counsel": don't present them as settled.
- Report outcomes faithfully: failing tests are reported with their output.

## Status log
- 2026-12-23: CLAUDE.md added; new session opened to scope and finish Phase B.
- 2026-12-24: Phase B MVP (banking pivot) built and merged (PRs #1–#11, #13): consent, underwriting dashboard, PDF credit memo, portfolio view, README. Waiting for the owner: PR #12 (dependency security update) and the visibility decision. See docs/progress/next-session.md.
- 2026-12-25: ES / EN display mode (#21) and English screenshots with a Spanish README (#22). With the owner's yes, a history-clean copy (no university e-mail, no old bank name) was pushed to `flushRoyale/perfil-alto-mvp` and made **public**; the GitHub profile links to it. `perfil-alto` stays private: sync new work to perfil-alto-mvp by cherry-picking its commits onto the clean history (check the tree matches, scan, plain push).
- 2026-12-25: public name **Perfil Credit Bolivia** (owner decision; chosen over "Credit Score" to keep the no-score framing). Titles only: READMEs, demo site, profile, repo description. The app's screens and identifiers keep the working name Perfil Alto; repo and demo URLs are unchanged.
