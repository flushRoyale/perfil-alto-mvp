<!-- GitHub profile README. To publish: create the public repository flushRoyale/flushRoyale and copy this file and
     the assets/ folder into it. Edit the lines marked EDIT. -->

# Hi, I'm Jhon 👋

<!-- EDIT: one or two lines about you -->
Former microfinance credit officer (vehicle loans, La Paz, Bolivia). I like turning messy cash-flow data from small businesses into decisions a credit committee can trust.

## 📌 Featured project: Perfil Alto, consent-based underwriting for micro-merchants

<p align="center"><img src="assets/demo.gif" width="760" alt="Perfil Alto demo: a merchant shares their profile with a PIN, the lender's underwriting dashboard and credit memo, and the merchant's access log"></p>

Market vendors in El Alto sell thousands of bolivianos a month by QR, but have no payslips or financial statements.
**Perfil Alto** lets a merchant share their verified sales, costs, debts and assets with **one lender, for one
application, for 30 days**, confirmed with their PIN. The lender gets what it needs to underwrite:

- a monthly **income statement, cash flow and simple balance sheet**, with every assumption written out;
- **DSCR, debt-to-income, revenue volatility, seasonality, a sales −20% stress test, collateral coverage and payment
  history**, each checked against the lender's policy;
- a five-page **PDF credit memo** (the 5 Cs, financial spread, terms, recommendation, consent record and access log);
- a **portfolio view** with internal risk tiers and expected loss (PD × LGD × EAD).

The merchant sees every access in real time and can revoke with their PIN. No credit score is computed or sold.

<p align="center">
  <img src="assets/memo-preview.png" width="420" alt="Credit memorandum, page 1">
  <img src="assets/lender-dashboard-ratios.jpg" width="420" alt="Ratios against policy">
</p>
<p align="center"><img src="assets/lender-portfolio-panel.jpg" width="640" alt="Simulated portfolio: risk tiers and expected loss"></p>

**Built with** TypeScript (Node 24), server-rendered pages (Hono JSX), PostgreSQL 18 (PGlite) with row-level security,
hash-chained audit and consent ledgers, AES-256-GCM field encryption, mTLS + signed requests for the lender API, and
pdf-lib for the memo. 552 automated tests, including the whole story end to end.

> MVP on **synthetic data only**; "Banco A" is a fictional lender. Not a launched product. The repository is private:
> walkthrough and code available on request.

<!-- EDIT: contact line, e.g. LinkedIn -->
📫 Reach me on LinkedIn: *your profile link*
