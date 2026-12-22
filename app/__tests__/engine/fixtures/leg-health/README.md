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
