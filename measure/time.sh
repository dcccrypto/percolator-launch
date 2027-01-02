#!/bin/bash
# time.sh "<script> <args> [@a,b]" : starts every built target (or those named) behind a front (https, h2, live devnet data) and runs one measuring script over them
set -euo pipefail
here=$PWD; mkdir -p out
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout /tmp/front.key -out /tmp/front.crt 2>/dev/null
SPKI=$(openssl x509 -in /tmp/front.crt -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64); export SPKI
case "$1" in webkit*) export H1=1;; esac
case "$1" in stays*) export FILE_AGE=30000;; esac # as the site's cache gives it to the first visitor after a quiet moment # the files share the line, as with a server that sends the small ones first
# what the server needs to make the file of a market's bars itself (public ids, from the live site's own answer)
eval "$(curl -s https://devnet.percolator.trade/api/lean/feeds | jq -r '"export LEAN_PUSHFEED_PROGRAM=\(.program) LEAN_PUSHFEED_SET=\(.set)"')"; export NODE_EXTRA_CA_CERTS=/tmp/front.crt NEXT_PUBLIC_LEAN_DEPLOYMENT="$(node measure/live-deployment.mjs)"
i=0; T=(); only=""; case "$1" in *@*) only=",${1##*@},"; set -- "${1%@*}";; esac
while IFS== read -r name sha; do [ -n "$sha" ] || continue; [ -z "$only" ] || [[ "$only" == *",$name,"* ]] || continue; i=$((i+1))
  git clone -q --filter=blob:none --no-checkout "https://github.com/$GITHUB_REPOSITORY" "t-$name"; git -C "t-$name" checkout -q "$sha"
  ( cd "t-$name" && pnpm install --frozen-lockfile >/dev/null && cd app && tar xzf "$here/art/next-$name/next.tgz" && APP_DEVNET_RPC_URLS="https://localhost:$((4000+i))/api/rpc" NEXT_PUBLIC_PERCOLATOR_ENGINE=lean NEXT_PUBLIC_DEFAULT_NETWORK=devnet nohup pnpm exec next start -p $((3000+i)) >"$here/out/next-$name.log" 2>&1 & )
  nohup node measure/front.mjs $((4000+i)) $((3000+i)) >"out/front-$name.log" 2>&1 &
  T+=("$name=https://localhost:$((4000+i))"); last="t-$name"
done < measure/targets
for t in "${T[@]}"; do for k in $(seq 90); do curl -skf "${t#*=}/markets" >/dev/null && break; sleep 2; done; curl -skf "${t#*=}/markets" >/dev/null || { echo "$t is not up"; tail -20 out/*.log; exit 1; }; done
# warm: no target pays for a first fetch from the live site
for t in "${T[@]}"; do for p in / /markets /create /stake /trade/54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC; do curl -sk "${t#*=}$p" >/dev/null; done; done
# every build's own file of bars, as a market somebody opened a minute ago has it. The outside source of a pool's price refuses quick askers: a pause between the builds, and no run without bars
for t in "${T[@]}"; do case "$t" in then=*) continue;; esac; got=; for k in $(seq 20); do curl -sk -m 20 "${t#*=}/api/lean/snapshot?bars=54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC" -o /tmp/bars.txt || true; if grep -q '"pic"' /tmp/bars.txt; then got=1; break; fi; sleep 12; done; [ -n "$got" ] || { echo "$t has no bars"; exit 1; }; echo "$t has bars"; sleep 12; done
# head and funds as somebody's visit a moment ago left them
for t in "${T[@]}"; do curl -sk -m 30 "${t#*=}/api/lean/snapshot?head=54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC" >/dev/null; curl -sk -m 30 "${t#*=}/api/lean/snapshot?funds=1" >/dev/null; done
(cd "$last" && pnpm exec playwright install --with-deps chromium webkit >/dev/null)
set -- $1; s=$1; shift
node "measure/$s" "$here/$last/app" "$@" "${T[@]}" | tee "out/$s.txt"
# how often each early file was asked for, per built version and engine
for f in out/front-*.log; do echo "== $f"; grep '^asked' "$f" | sort | uniq -c; done | tee -a "out/$s.txt" ${GITHUB_STEP_SUMMARY:+"$GITHUB_STEP_SUMMARY"}
