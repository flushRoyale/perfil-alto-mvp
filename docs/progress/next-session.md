# Resume here (paused 2026-12-23 by the owner)

## Done and merged on `main` (PRs #1–#9, plus the demo-polish PR)
- Phase B MVP built: onboarding, profile, consent, lender (portal, underwriting engine + dashboard, PDF credit memo),
  selfservice. See `docs/progress/module-*.md`, DESIGN §27, `docs/progress/design-deviations.md`.
- Foundation bugs found and fixed on the way: webhook IPv6 (be2856a), passkey audit reference (#5), CSRF `Origin: null`
  on real browser forms (#9). Demo polish: consent screen layout, dev sign-in uses a refresh page (CSP form-action).
- `npm test`: 70 files / ~547 tests green; `npm run static-checks` OK.

## Demo assets already captured (in `docs/images/`)
Live run on `VAR_DIR=var/agents/demo PORT_OFFSET=60` (git-ignored): borrower profile, consent screen, consent done,
lender inbox, dashboard (recommendation + ratios), borrower access log, the 5 memo pages as PNG
(`memo-page-1..5.png`, rendered with pdf.js) and the live memo PDF (`credit-memo-sample.pdf`).

## Still to do (step 4 of CLAUDE.md)
1. README: English portfolio summary at the top (problem, what it does, architecture, security choices, the credit
   analysis with the persona results table, how to run the demo incl. devtools clock +24 h and `/m/lender/entrar`,
   testing, "Status / what's next" with honest limits: synthetic data, pending counsel, decision recording and the
   postponed modules). Put `memo-page-1.png` (+ page 3) and the dashboard screenshot at the top. Keep the existing
   technical README below. Update the README "Status" line (Phase A only → Phase B MVP).
2. Demo GIF: the GIF recording was not exported before the pause; re-record (Chrome automation) or skip and keep the
   screenshots. A browser download needs the owner's OK (exported GIFs download through the browser).
3. `npm run check` + manual scan for personal data / keys in tracked files, then ASK the owner before making the repo
   public (CLAUDE.md rule). Repo stays private until then.
4. Optional: portfolio view (~50 synthetic merchants, risk tiers, expected loss), DESIGN §27.5.

## How to restart the demo
```sh
export PATH=$PWD/.tools/node/bin:$PATH
VAR_DIR=var/agents/demo PORT_OFFSET=60 npm run dev     # web :3060, portal :3160, devtools :3960
```
Juana (+59170000001, PIN in src/contracts/personas.ts) already shared with Banco A in that demo database
(application PA-2026-000003). The dev clock there is +24 h (devtools /reloj).
