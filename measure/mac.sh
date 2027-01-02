#!/bin/bash
# mac.sh <h1|h2> : Safari's engine (the system WebKit of a macOS runner) on /trade and /stake behind a line of 1.6 Mbit/s and 150 ms: every build in turn, 5 cold loads each, each in a fresh store
set -euo pipefail
here=$PWD; mkdir -p out
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout /tmp/front.key -out /tmp/front.crt 2>/dev/null
if [ "$1" = h1 ]; then export H1=1; fi
swiftc -O measure/wk/wk.swift -o /tmp/wk
eval "$(curl -s https://devnet.percolator.trade/api/lean/feeds | jq -r '"export LEAN_PUSHFEED_PROGRAM=\(.program) LEAN_PUSHFEED_SET=\(.set)"')"; export NODE_EXTRA_CA_CERTS=/tmp/front.crt NEXT_PUBLIC_LEAN_DEPLOYMENT="$(node measure/live-deployment.mjs)"
i=0; NAMES=()
while IFS== read -r name sha; do [ -n "$sha" ] || continue; i=$((i+1)); NAMES+=("$name")
  git clone -q --filter=blob:none --no-checkout "https://github.com/$GITHUB_REPOSITORY" "t-$name"; git -C "t-$name" checkout -q "$sha"
  ( cd "t-$name" && pnpm install --frozen-lockfile >/dev/null && cd app && tar xzf "$here/art/next-$name/next.tgz" && APP_DEVNET_RPC_URLS="https://localhost:$((4000+i))/api/rpc" NEXT_PUBLIC_PERCOLATOR_ENGINE=lean NEXT_PUBLIC_DEFAULT_NETWORK=devnet nohup pnpm exec next start -p $((3000+i)) >"$here/out/next-$name.log" 2>&1 & )
  nohup node measure/front.mjs $((4000+i)) $((3000+i)) >"out/front-$name.log" 2>&1 &
  nohup node measure/wk/line.mjs $((5000+i)) $((4000+i)) >"out/line-$name.log" 2>&1 &
done < measure/targets
N=$i; M=54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC
for i in $(seq $N); do u=https://localhost:$((4000+i)); for k in $(seq 90); do curl -skf "$u/markets" >/dev/null && break; sleep 2; done
  got=; for k in $(seq 20); do curl -sk -m 20 "$u/api/lean/snapshot?bars=$M" -o /tmp/bars.txt || true; if grep -q '"pic"' /tmp/bars.txt; then got=1; break; fi; sleep 12; done; [ -n "$got" ] || { echo "$u has no bars"; exit 1; }
  for p in / /markets /stake "/trade/$M" "/api/lean/snapshot?head=$M" "/api/lean/snapshot?funds=1"; do curl -sk -m 30 "$u$p" >/dev/null || true; done; sleep 12; done
: > out/mac.jsonl
for page in "/trade/$M" /stake; do for n in 1 2 3 4 5; do for k in $(seq $N); do i=$k; [ $((n % 2)) = 0 ] && i=$((N+1-k))
  r=$(/tmp/wk "https://localhost:$((5000+i))$page" 22 2>/dev/null | tail -1) || r='{}'
  echo "{\"name\":\"${NAMES[$((i-1))]}\",\"page\":\"${page:0:6}\",\"run\":$n,\"r\":${r:-null}}" | tee -a out/mac.jsonl
done; done; done
python3 - "$1" "${NAMES[@]}" <<'PY' | tee out/mac.txt ${GITHUB_STEP_SUMMARY:+"$GITHUB_STEP_SUMMARY"}
import json,sys
v,names=sys.argv[1],sys.argv[2:]
rows=[json.loads(l) for l in open("out/mac.jsonl")]
print(f"| system WebKit {v}, middle of 5 [each run], ms | "+" | ".join(names)+" |\n|---|"+"---|"*len(names))
for page,label,key in (("/trade","/trade first paint","fcp"),("/trade","/trade price","price"),("/trade","/trade bars","first"),("/stake","/stake first paint","fcp"),("/stake","/stake first fund figure","price")):
    cells=[]
    for n in names:
        x=[(r["r"] or {}).get(key,-1) for r in rows if r["name"]==n and r["page"]==page[:6]]
        s=sorted(9**9 if a<0 else a for a in x); m=s[len(s)//2]
        cells.append(f"{m if m<9**9 else 'not reached'} {x}")
    print(f"| {label} | "+" | ".join(cells)+" |")
PY
for f in out/front-*.log; do echo "== $f"; grep '^asked' "$f" | sort | uniq -c; done
