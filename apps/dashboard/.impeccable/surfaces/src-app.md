---
version: 1
slug: "src-app"
primary_target: "src/app"
related_targets: []
---

# Surface brief: NoCap dashboard (/, /agents/[name], /governance)

Scope: the whole public dashboard. Visitor mode: Operate. Audience: agent buyers and hackathon judges, equally. Job: understand claimed vs real revenue in 10 seconds, then drill to evidence; check governance state.
Constraints: light, high contrast (user); every figure live from chain/ENS/IPFS; unknown stays unknown; demo actors labelled.

## Direction contract

THESIS: Revenue is a receipt. Each seller's statement prints as a till receipt: claimed sales are lines, self-paid/swapped print VOID with the reason, refunds print as returns, and the bottom line is REAL. It refuses the KPI-tile fintech dashboard.

OWN-WORLD: Thermal-paper white (#ffffff) slips on a cool grey counter (#eceef0); ink #0b0b0c; secondary ink #55585e; one stamp red #c8102e reserved for VOID, refund, rejected, and attempts that reverted; one ink-blue #1d4ed8 for links. Perforated tear edges (CSS mask) top/bottom of slips. Workhorse sans for UI; tabular monospace only for figures, hashes and addresses. Hairline dotted leaders between label and amount. No cards-as-layout, no shadows except a soft offset under slips.

STORY: Visitor sees each agent as a receipt stub (claimed → real), opens a seller and reads the full receipt top to bottom ending on REAL, expands any VOID line to its evidence path of tx hashes; governance reads like a register journal of requests ranked by unlock time.

FIRST VIEWPORT: Directory: wordmark NoCap + one sentence; a row of receipt stubs, each: ENS name, CLAIMED amount, REAL amount large, buyers count, two same-scale bars. Seller page: receipt column (max ~34rem) left, evidence/jobs panel right on desktop; REAL total is the largest type on the page.

FORM: Till Receipt, position 7 of grounded list, seed key ea968b95. Raises: strict figure grid (Crouwel), changed governance rows hold highlight (gate board), same-scale claimed/real bars (folio).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
