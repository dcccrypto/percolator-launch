#!/bin/bash
# on a GitHub runner, from the measuring branch's checkout: builds ./base and ./head as Lean builds and times the same presses on both, in turn
set -euo pipefail
here="$PWD"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=devnet.percolator.trade -keyout /tmp/front.key -out /tmp/front.crt 2>/dev/null
export NEXT_PUBLIC_PERCOLATOR_ENGINE=lean NEXT_PUBLIC_LEAN_CLUSTER=devnet NEXT_PUBLIC_DEFAULT_NETWORK=devnet NEXT_TELEMETRY_DISABLED=1 PLAYGROUND_GATE_ENABLED=false \
  NEXT_PUBLIC_LEAN_INDEXER_URL=https://devnet-indexer-aws.percolator.trade \
  NEXT_PUBLIC_LEAN_ORDER_SERVERS=wss://devnet-price-1.percolator.trade,wss://devnet-price-2.percolator.trade,wss://devnet-price-3.percolator.trade
NEXT_PUBLIC_LEAN_DEPLOYMENT="$(node measure/live-deployment.mjs)"; export NEXT_PUBLIC_LEAN_DEPLOYMENT
MINT="$(node -e 'console.log(JSON.parse(process.env.NEXT_PUBLIC_LEAN_DEPLOYMENT).mint)')"; export MINT
# both builds at once; the presses come after, when nothing builds any more
builds=()
for s in base head; do [ -d "$s" ] || continue; ( cd $s && pnpm install --frozen-lockfile && cd app && pnpm exec next build ) >"$here/build-$s.log" 2>&1 & builds+=("$s:$!"); done
for b in "${builds[@]}"; do wait "${b#*:}" || { tail -60 "build-${b%%:*}.log"; exit 1; }; done
targets=(); port=4001
for s in base head; do
  [ -d "$s" ] || continue
  (cd $s/app && nohup pnpm exec next start -p $((port - 1000)) >"$here/next-$s.log" 2>&1 &)
  (nohup node measure/front.mjs $port $((port - 1000)) >"$here/front-$s.log" 2>&1 &)
  targets+=("$s=$port"); port=$((port + 1))
done
for p in $(seq 4001 $((port - 1))); do for i in $(seq 60); do curl -skf "https://localhost:$p/markets" >/dev/null && break; sleep 2; done; curl -skf "https://localhost:$p/markets" >/dev/null || { cat next-*.log front-*.log; exit 1; }; done
mkdir -p /tmp/pw && (cd /tmp/pw && npm init -y >/dev/null && npm i playwright@1.58.2 >/dev/null && npx playwright install --with-deps chromium >/dev/null)
uptime; curl -s -o /dev/null -w 'site answers in %{time_total}s\n' https://devnet.percolator.trade/api/health || true
STATE=/tmp/state OUT=press.jsonl node measure/press10.mjs /tmp/pw "${targets[@]}" || true
python3 -I measure/sum.py press.jsonl | tee -a "$GITHUB_STEP_SUMMARY"
