#!/bin/bash
# build.sh <checkout> : a Lean build as the live devnet site has it, with source maps; the chart library is a marker only (its files are read from the live site when timed)
set -euo pipefail
here=$PWD
export NEXT_PUBLIC_PERCOLATOR_ENGINE=lean NEXT_PUBLIC_DEFAULT_NETWORK=devnet NEXT_PUBLIC_LEAN_INDEXER_URL=https://devnet-indexer-aws.percolator.trade NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_LEAN_ORDER_SERVERS=wss://devnet-price-1.percolator.trade,wss://devnet-price-2.percolator.trade,wss://devnet-price-3.percolator.trade SENTRY_AUTH_TOKEN=maps-only
NEXT_PUBLIC_LEAN_DEPLOYMENT="$(node measure/live-deployment.mjs)"; export NEXT_PUBLIC_LEAN_DEPLOYMENT
cd "$1"; pnpm install --frozen-lockfile >/dev/null; cd app
mkdir -p public/charting_library/bundles; for f in library.1e6a58dfa7284cc0759f chartapi-local-transport-direct.8161c306f5556a2b90cf; do : > public/charting_library/bundles/$f.js; done; : > public/charting_library/charting_library.standalone.js; : > public/charting_library/sameorigin.html; echo '{"tag":"v32.2.0"}' > public/charting_library/.percolator-version.json
pnpm exec next build; rm -rf .next/cache
tar czf "$here/next.tgz" .next
