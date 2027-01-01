#!/bin/bash
# run on a GitHub runner, from the measuring branch's checkout, with ./base and ./head checked out
set -euo pipefail
here="$PWD"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -keyout /tmp/front.key -out /tmp/front.crt 2>/dev/null
export NEXT_PUBLIC_PERCOLATOR_ENGINE=lean NEXT_PUBLIC_LEAN_DEPLOYMENT_URL=/lean-deployment.json NEXT_PUBLIC_DEFAULT_NETWORK=devnet \
  NEXT_PUBLIC_LEAN_INDEXER_URL=https://devnet-indexer-aws.percolator.trade NEXT_TELEMETRY_DISABLED=1
for s in base head; do
  ( cd $s && pnpm install --frozen-lockfile >/dev/null && curl -sf https://devnet.percolator.trade/lean-deployment.json -o app/public/lean-deployment.json && cd app && pnpm exec next build >"$here/build-$s.log" 2>&1 ) || { tail -40 build-$s.log; exit 1; }
done
(cd base/app && nohup pnpm exec next start -p 3001 >"$here/next-base.log" 2>&1 &)
(cd head/app && nohup pnpm exec next start -p 3002 >"$here/next-head.log" 2>&1 &)
(cd head/app && nohup "$here/head/node_modules/.bin/tsx" "$here/measure/front.mts" 4001 3001 "$here/head/app" >"$here/front-base.log" 2>&1 &)
(cd head/app && nohup "$here/head/node_modules/.bin/tsx" "$here/measure/front.mts" 4002 3002 "$here/head/app" >"$here/front-head.log" 2>&1 &)
for i in $(seq 60); do curl -skf https://localhost:4001/create >/dev/null && curl -skf https://localhost:4002/create >/dev/null && break; sleep 2; done
curl -skf https://localhost:4001/create >/dev/null || { cat next-base.log front-base.log; exit 1; }
(cd head && pnpm exec playwright install --with-deps chromium >/dev/null)
node measure/measure.mjs "$here/head/app" before=https://localhost:4001 after=https://localhost:4002 live=https://devnet.percolator.trade
