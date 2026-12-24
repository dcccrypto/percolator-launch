# Lean beta documentation

Public devnet user docs for the Percolator Lean release planned for 27 Dec 2026. This runs on Solana devnet with test money only. Test funds have no real value, and devnet markets or balances can be reset without notice. Nothing here is deployed on mainnet.

Checked on 24 Dec 2026 against:
* `dcccrypto/percolator-launch` PR 4127 (`1c1fee9d`, base `feat/v22-app`)
* `dcccrypto/percolator-lean` PR 73 (`516acf04`, rewritten Core) and PR 74 (`a0edd641`, rewritten add-ons)
* `dcccrypto/percolator-lean` PR 64 (`7ad731cb`) and PR 66 (`84e3365f`, funding fixes)

| Page | For | What it covers |
|---|---|---|
| [try-in-5-minutes.md](try-in-5-minutes.md) | New testers | Wallet on devnet, faucet, first trade, close, withdraw |
| [trader-guide.md](trader-guide.md) | Traders | Opening, closing, unpaid gains, leverage, fees, funding, liquidation, wind-down |
| [lp-guide.md](lp-guide.md) | Liquidity providers | Market liquidity and the open-position lock, lagging-mark risk, BufferTranche, what is not offered |
| [creator-guide.md](creator-guide.md) | Market creators | One-press launch, defaults, fee split, price relay, what you can and cannot do |
| [troubleshooting.md](troubleshooting.md) | Everyone | Declined wallet, stale price, stuck launch, rate limits |
| [risk-disclosures.md](risk-disclosures.md) | Everyone | Known limits for Core, RiskController, funding, Launcher, BufferTranche, PositionCustody, and the app |
| [in-app-copy.md](in-app-copy.md) | App owner | Short in-app strings and copy notes aligned with these docs |

## What changes for the 27 Dec devnet launch

* **Fresh devnet deployment on the rewritten Core.** Layouts and program IDs are new, so devnet starts with fresh markets. Unpaid gains count 0 towards opening a new position and 0 towards withdrawal.
* **BTC, ETH, and SOL only.** User tokens on PushFeed are not open yet on this launch.
* **One-press market launch.** Creating a market, setting its price feed, setting up the risk controller, and depositing initial liquidity now run in one flow with 2 wallet approvals (3 if your wallet signs one transaction at a time).
* **Open-position LP lock is live in RiskController v9.** While any position is open on an active market, LP liquidity cannot be withdrawn.
* **Accepted devnet limit (RELEA-006).** On devnet with test money for BTC, ETH, and SOL only, pools can sell new positions at a mark price that is still catching up to its source. User tokens and mainnet require an open gate before shipping.
* **Removed with the old programs.** Settlement accounts, the shared LP vault and LP fee share, EarnTranche, and the separate Stake page are gone. Staking into market buffers lives on `/earn`. Position NFT selling is not in this build yet. LongTailVault is still not offered.

## What may still change before launch

* Program commit SHAs and deployed program IDs after council reviews of `percolator-launch` PR 4127 and `percolator-lean` PR 74 (with follow-ups PR 75 and PR 76) and keeper confirmation.
* Add-on security review labels in the app, which read `"security review not passed yet"` in PR 4127 until the new program reviews finish.
* On 26 Dec evening, if the new stack has not cleared its final checks, the launch falls back to the earlier devnet programs with the blocker fixes ported.
* Whether the deployed FeedRelay includes the uneven-bankruptcy funding fix (`75479c47`) or runs `74c50cd7`.
* Live devnet `LauncherCfg` fee-split percentages and `BetaGate` caps, which are read from chain at runtime.

## Feedback

Report bugs, confusing text, or ideas inside the app on `/try` under **Tell us what broke** (choose **Something broke**, **An idea**, or **Other**; messages must be 8 to 1,500 characters). The form sends your message to a private team channel without storing your network address.

For public questions or ideas, post to `@PercolatorTrade` on X.
