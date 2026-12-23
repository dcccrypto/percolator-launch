# leg-health golden cases

`golden.json` = bytes of the Market and Portfolio accounts dumped from REAL runs of the release core ELF (`percolator.so`, Core a653dcf,
sha256 a79323f143268571169ff496118d9e8149e0eb942297a40779e5280d0d947e26) in Toly's LiteSVM harness, plus what the program did next
(Liquidate mode 1 landed, or refused with Custom(116)) and the exact integer price boundaries found by running the program at each probed price:

- `liqPriceBoundary`: only the target market's oracle moves (others stay).
- `liqPriceBoundaryTogether`: every market the victim holds moves by the same ratio, and nobody settles the counterparties first (pools as they are).
- `open-hedge-preview`: portfolio before and after a real opening trade.

Harness source: `golden_leg_health.rs.txt` (a module in Toly's svm-runner `boring_tests`, with deterministic keys). Reproduce: copy `tm/svm-runner` of
toly-sync-1222, put the release ELFs in `build/`, add the module via `#[path]`, run `cargo test --release golden_leg_health`; two runs give the same bytes
(sha256 of golden.json: see the lane's RESULT.md). Test: `__tests__/engine/leg-health.test.ts`.

## golden_rounding.json (sub-atom rounding)

Same ELF, same harness file, test `golden_leg_health_rounding` (`cargo test --release golden_leg_health_rounding`). Two runs on 22 Dec 2026 gave identical bytes, sha256 `20d0112bf1a59f08c53f1f224c5b942538f353d092d8a441b2e8483856801773`.
The liquidation boundaries above are whole atoms and cannot show rounding, so this file pins it directly:

- `kSteps`: market bytes before/after each single oracle update (one program update per step, asserted) on markets whose long or short side was
  ADL-reduced (oi 4000007 < rawBasis 6000010), up and down, chained. `moveMarketTo` must add exactly the program's K (winner floor, loser ceil).
- `trades`: victim portfolio + market bytes before and after a real trade with trade fee 7 bps and exec price != mark, on plain markets and on
  both ADL-reduced sides (the taker's side and the other side of the pool, an increase and a fresh open). `projectOpen` must equal the program's
  after-state (capital, locks, margins, rawBasis, oi/rawBasis of the pool). `plain-long-inner-ceil-fee` is chosen so the inner ceil of the fee matters.
- A move larger than the market's maxMoveBps is split by the program into several updates, each rounded; the app models ONE move to the target price.

## Portfolio-v1 (upgraded Core)
`golden_portfolio.json` + `golden_portfolio.rs.txt`: the same harness on the upgraded Core ELF (sha256 41ffc0b7…f56a, 134688 B); "accepted" = Liquidate mode 0 or 1.
Read by `__tests__/engine/leg-health-portfolio.test.ts`.

`fuzz_multi_leg.json`: 24 random multi-position runs on the same ELF (`accepted` / `refused` = markets on which it let a keeper liquidate, or not).
Read by `__tests__/engine/leg-health-first-price.test.ts`.
