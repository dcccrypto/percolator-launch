# Lean beta documentation

User-facing guides for the Percolator Lean beta (devnet). Written 21 Dec 2026 against percolator-lean `beta/rc-option-b` at `00cc9e17` and this repo's `feat/v22-app` at `65785b458`.

| Page | For | What it covers |
|---|---|---|
| [trader-guide.md](trader-guide.md) | Traders | Open and close, fees and spread, leverage, funding, liquidation, wind-down, with worked numbers |
| [lp-guide.md](lp-guide.md) | Liquidity providers | Market liquidity and the option-B lock, BufferTranche, Earn vault, Stake, why LongTailVault is not offered |
| [creator-guide.md](creator-guide.md) | Market creators | Launching, enabling trading, fees, price relay, what you can and cannot do |
| [risk-disclosures.md](risk-disclosures.md) | Everyone | Every known limit, one line each, with a link to the spec |
| [in-app-copy.md](in-app-copy.md) | App owner | Short strings for panels, tooltips and refusals that match these pages |

Statements about money, protection or payouts were checked against a spec or source file by an independent review (see the PR). Where a source could not settle a point, the page says so or the point is left out; the risk page labels what is PROVEN, TESTED or ASSUMED.

## Status of option B

"Option B" is the RiskController rule that locks all LP principal while any position is open (percolator-lean PR #31, branch `beta/rc-option-b`). It is the design chosen for the beta, but the PR is a draft and not merged, and devnet still runs the earlier RiskController build (v8c). Two details are still open decisions: whether wind-down should release the lock for plain LPs (it does in the PR; LongTailVault keeps its lock there), and the new rule `2 × trade fee ≤ spread`, which is a product change for every creator. Statements marked **(option B)** apply only once that build is deployed.

## Not covered here

Mainnet operations, keeper and indexer running costs, and anything in a repo other than the two named above.
