#!/bin/bash
# time.sh "<script> <args> [@a,b]" : starts every built target (or those named) behind a front (https, h2, live devnet data) and runs one measuring script over them
set -euo pipefail
here=$PWD; mkdir -p out
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -keyout /tmp/front.key -out /tmp/front.crt 2>/dev/null
SPKI=$(openssl x509 -in /tmp/front.crt -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64); export SPKI
case "$1" in webkit*) export H1=1;; esac # the files share the line, as with a server that sends the small ones first
i=0; T=(); only=""; case "$1" in *@*) only=",${1##*@},"; set -- "${1%@*}";; esac
while IFS== read -r name sha; do [ -n "$sha" ] || continue; [ -z "$only" ] || [[ "$only" == *",$name,"* ]] || continue; i=$((i+1))
  git clone -q --filter=blob:none --no-checkout "https://github.com/$GITHUB_REPOSITORY" "t-$name"; git -C "t-$name" checkout -q "$sha"
  ( cd "t-$name" && pnpm install --frozen-lockfile >/dev/null && cd app && tar xzf "$here/art/next-$name/next.tgz" && nohup pnpm exec next start -p $((3000+i)) >"$here/out/next-$name.log" 2>&1 & )
  nohup node measure/front.mjs $((4000+i)) $((3000+i)) >"out/front-$name.log" 2>&1 &
  T+=("$name=https://localhost:$((4000+i))"); last="t-$name"
done < measure/targets
for t in "${T[@]}"; do for k in $(seq 90); do curl -skf "${t#*=}/markets" >/dev/null && break; sleep 2; done; curl -skf "${t#*=}/markets" >/dev/null || { echo "$t is not up"; tail -20 out/*.log; exit 1; }; done
# warm: no target pays for a first fetch from the live site
for t in "${T[@]}"; do for p in / /markets /create /stake /trade/54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC; do curl -sk "${t#*=}$p" >/dev/null; done; done
(cd "$last" && pnpm exec playwright install --with-deps chromium webkit >/dev/null)
set -- $1; s=$1; shift
node "measure/$s" "$here/$last/app" "$@" "${T[@]}" | tee "out/$s.txt"
