# State at the end of the 2026-12-23/24 session

## Done (merged on `main`, PRs #1–#11 and #13)
- Phase B MVP: onboarding, profile, consent, lender (portal, underwriting engine + dashboard, PDF credit memo,
  simulated portfolio view), selfservice. DESIGN §27, `docs/progress/module-*.md`, `design-deviations.md`.
- Foundation bugs fixed: webhook IPv6 (be2856a), passkey audit reference (#5), CSRF `Origin: null` on real browser
  forms (#9); demo polish (#10).
- README portfolio summary, screenshots, memo pages and a demo GIF (#11, #13).
- `npm test`: 71 files / 552 tests green on `main`.

## Waiting for the owner
1. **PR #12 (not merged): dependency security update** (node-forge 1.4.4, vitest 5.1.2, overrides vite 8.3.8 and
   source-map-js 1.2.2). On `main`, `npm run check` fails only at the audit step; with #12 it passes fully. Review:
   `docs/security/audit-review-2026-12-23.md`. After 2026-12-29 / 2027-01-05, also upgrade hono / @hono/node-server
   (moderate advisories; fixes too new for the two-week rule today).
2. **Visibility.** The repo stays private until the owner says yes. Before going public:
   - the 10 merge commits made with `gh pr merge` (PRs #1–#10) carry the owner's university e-mail as author; later
     merges use the GitHub noreply address. Options: accept, or rewrite those commits (force-push, owner's call), and
     turn on GitHub "Keep my email addresses private";
   - Banco A is a real bank used as the simulated pilot lender; the README states no relationship is implied, but
     consider permission or a fictional name before publishing.
   - Manual scan done: no keys (secrets scan OK), only synthetic names, phones (+59170000xxx) and `.example` e-mails.

## How to run the demo
```sh
export PATH=$PWD/.tools/node/bin:$PATH
npm run setup && npm run dev      # or VAR_DIR=var/agents/demo PORT_OFFSET=60 npm run dev (demo DB already used)
```
