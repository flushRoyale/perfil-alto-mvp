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
2. ~~Visibility~~ decided 2026-12-25: the owner chose a new repo. A history-clean copy (author e-mails rewritten to the
   GitHub noreply address, the old bank name removed from every commit and image, tree identical to `main`) is the
   **public** repo `flushRoyale/perfil-alto-mvp`, linked from the GitHub profile. This repo stays private. Before each
   sync: `npm run check` and the manual scan (synthetic names, phones +59170000xxx, `.example` e-mails, no keys).

## How to run the demo
```sh
export PATH=$PWD/.tools/node/bin:$PATH
npm run setup && npm run dev      # or VAR_DIR=var/agents/demo PORT_OFFSET=60 npm run dev (demo DB already used)
```
