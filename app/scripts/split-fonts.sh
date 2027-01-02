#!/bin/bash
# split-fonts.sh <dir with the whole variable WOFF2 files> : cuts each web font in two (app/layout.tsx): app/fonts/<name>.latin.woff2, which comes with the page, and <name>.rest.woff2 for every
# other letter it has. Same glyphs, axes and features; prints the unicode-range of the second. Needs fonttools and brotli (pip). The whole files: git show 1cba6fd70:app/app/fonts/<name>.woff2
set -euo pipefail
OUT="$(cd "$(dirname "$0")/../app/fonts" && pwd)"
LATIN="U+0020-007E,U+00A0-00FF,U+2009,U+200A,U+2010-2015,U+2018-201E,U+2020-2022,U+2026,U+202F,U+2032,U+2033,U+2039,U+203A,U+2070-208E,U+20AC,U+2122,U+2190-2199,U+2212,U+2248,U+2260,U+2264,U+2265,U+2713"
for f in Geist-Variable JetBrainsMono-VF Outfit-VF; do
  rest=$(python3 - "$1/$f.woff2" "$LATIN" <<'P'
import sys
from fontTools.ttLib import TTFont
latin = set()
for r in sys.argv[2].replace("U+", "").split(","):
    a, _, b = r.partition("-"); latin |= set(range(int(a, 16), int(b or a, 16) + 1))
out = []
for c in sorted(set(TTFont(sys.argv[1]).getBestCmap()) - latin):
    if out and c == out[-1][1] + 1: out[-1][1] = c
    else: out.append([c, c])
print(",".join("U+%04X" % a if a == b else "U+%04X-%04X" % (a, b) for a, b in out))
P
)
  pyftsubset "$1/$f.woff2" --unicodes="$LATIN" --layout-features='*' --flavor=woff2 --output-file="$OUT/$f.latin.woff2"
  pyftsubset "$1/$f.woff2" --unicodes="$rest" --layout-features='*' --flavor=woff2 --output-file="$OUT/$f.rest.woff2"
  echo "$f: $rest"
done
