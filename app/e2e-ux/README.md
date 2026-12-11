# e2e-ux: first-run golden path on devnet (ux-1209)

Real browser (Playwright Chromium) + the v2.2 live harness wallet (`../e2e-v22-live/harness.mts`: Wallet Standard,
signs in Node with a throwaway key under a `.v22e2e-keys` directory; the key never enters the page). Every wallet
prompt is checked on chain.

Local production build reached as `http://perf.test:<port>` (host-mapped to 127.0.0.1): `/api/rpc` refuses a
localhost Origin in production builds. That origin is not a secure context, so `session.mts` backs
`crypto.subtle.digest` with Node's hash in the test page only.

    # from app/: next build && next start -p 3920, then
    UX_BASE_URL=http://perf.test:3920 E2E_BASE_URL=http://localhost:3920 E2E_OUT=/tmp/ux \
      E2E_KEYPAIR=~/x/.v22e2e-keys/trader.json E2E_RPC=<devnet rpc> npx tsx e2e-ux/golden.mts golden [steps]
    MOBILE=1 …                                   # 390 x 844 phone viewport
    npx tsx e2e-ux/create-ux.mts create [mint]   # creator wizard; PICK=1 picks a trending token; LAUNCH=1 sends
    npx tsx e2e-ux/sol-faucet.mts sol            # 0-SOL wallet: what the Fund modal says when the SOL faucet fails
    npx tsx e2e-ux/explore.mts name / /markets CONNECT /faucet   # screenshot + text + controls per route

golden steps: landing -> (markets) -> trade page -> connect -> fund -> deposit -> open -> close -> withdraw.
