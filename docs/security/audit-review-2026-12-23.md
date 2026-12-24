# Dependency audit review, 2026-12-23 (for the owner's decision)

`npm run check` failed at `tools/audit-check.ts`: 11 high/critical advisories, published after the Phase A dependency
freeze (2026-09-28), were neither excepted nor fixed (and the two existing exceptions had expired on 2026-11-13/14).

| Advisory | Package (where) | Reachable in this app? | Fix used here |
|---|---|---|---|
| GHSA-p4f5-76q4-ffq7 (critical, network-exposed dev server RCE) | vite 8.3.1 (dev: vitest) | No: vitest runs vite in-process, no dev server is started or exposed | override `vite` → 8.3.8 |
| GHSA-587h-7wmj-h5pm (high, launch-editor on Windows) | vite (dev) | No | same |
| GHSA-68fv-2mgg-jv7q (high, source-map DoS) | source-map-js 1.2.1 (dev: vite > postcss) | No (not loaded at runtime) | override `source-map-js` → 1.2.2 |
| 8 × node-forge (PEM/ASN.1 parsing DoS, PKCS#12 MAC, RSA signature forgery, chain-validation bypass, TLS records) | node-forge 1.4.0 (runtime: dev PKI in `src/platform/security/pki.ts`, `@signpdf/signer-p12`) | Low: forge only generates dev/test certificates and would sign PDFs; it never verifies signatures or chains (static check `forge_verify`), and TLS is node:tls | `node-forge` → 1.4.4 (outside the vulnerable range ≤ 1.4.3) |

**Age rule respected** (§22.1, ≥ 2 weeks): resolved with `npm install --save-exact --before=2026-12-09`; node-forge 1.4.4
(2026-11-23), vitest 5.1.2 (2026-11-25), vite 8.3.8 (2026-11-11), source-map-js 1.2.2 (2026-09-30). Install scripts stay
off (`.npmrc ignore-scripts=true`).

**Result:** `npm run check` passes: typecheck, 547 tests + 8 tool tests, static checks, secrets scan,
`audit-check: OK (0 excepted high/critical)`. The two expired entries in `audit-exceptions.json` are no longer used.

**Still open (moderate, not blocking):** hono ≤ 4.13.24 and @hono/node-server ≤ 2.1.5. Their fixes (4.13.28 published
2026-12-22, 2.1.13 published 2026-12-15) are younger than two weeks; upgrade on or after 2026-12-29 / 2027-01-05.

**Why this is a PR and not merged:** CONVENTIONS §1 says dependency changes are escalated, not done by an agent. The owner
decides.
