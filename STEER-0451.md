# STEER (8 Dec 04:51) for dev-app
Item 17 follow-up: do NOT put the keeper's Helius key (or any paid/keeper key) in the browser or in APP_DEVNET_RPC_URL. A separate seat `dev-rpc` now owns the keyless devnet RPC + multi-RPC failover in the app (app/api/rpc/route.ts, lib config). Don't duplicate; keep to items 18, 13, 14. If you touch RPC code, rebase on dev-rpc's PR and note it in the ledger.
