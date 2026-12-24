# State at the end of the 2026-12-23/24 session

## Done (merged on `main`, PRs #1–#14)
- Phase B MVP: onboarding, profile, consent, lender (portal, underwriting engine + dashboard, PDF credit memo,
  simulated portfolio view), selfservice. DESIGN §27, `docs/progress/module-*.md`, `design-deviations.md`.
- Foundation bugs fixed: webhook IPv6 (be2856a), passkey audit reference (#5), CSRF `Origin: null` on real browser
  forms (#9); demo polish (#10).
- README portfolio summary, screenshots, memo pages and a demo GIF (#11, #13).
- `npm test`: 73 files / 565 tests green on `main` (after the ES / EN language mode, DESIGN §27.7).

## Waiting for the owner
1. ~~PR #12~~ merged 2026-12-24 (owner approved): `npm run check` passes fully on `main`. Still to do after
   2026-12-29 / 2027-01-05: upgrade hono / @hono/node-server (moderate advisories; fixes too new for the two-week rule).
2. **Visibility.** The owner chose to keep the repo private for now (2026-12-24). Before going public:
   - the 10 merge commits made with `gh pr merge` (PRs #1–#10) carry the owner's university e-mail as author; later
     merges use the GitHub noreply address. Options: accept, or rewrite those commits (force-push, owner's call), and
     turn on GitHub "Keep my email addresses private";
   - the pilot lender is now the fictional "Banco A" (renamed 2026-12-24); commits before the rename still mention the
     real bank's name in their diffs (only a history rewrite would remove that).
   - Manual scan done: no keys (secrets scan OK), only synthetic names, phones (+59170000xxx) and `.example` e-mails.

## How to run the demo
```sh
export PATH=$PWD/.tools/node/bin:$PATH
npm run setup && npm run dev      # or VAR_DIR=var/agents/demo PORT_OFFSET=60 npm run dev (demo DB already used)
```
