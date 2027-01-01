"""Proof run, on a GitHub runner only: the rows against other versions of the code, one at a time. Never merged."""
import json, os, pathlib, subprocess, sys
BASE = "559f6ef32"
S = {"seat": "app/hooks/lean/addons/useSeat.ts", "lost": "app/components/lean/app/terminal/lost-order.ts", "rows": "app/components/lean/addons/ClosedSeats.tsx",
     "note": "app/lib/engine/addons/seat/deposit-note.ts", "icon": "app/app/api/lean/token-icon/[mint]/route.ts"}
T = {"eyes": "__tests__/audit-wave/eyes2-money.test.tsx", "icon": "__tests__/api/lean-token-icon-host-away.test.ts"}
MUTANTS = [
    ("K1", "seat", ", { searchTransactionHistory: true }", "", ["eyes"]),
    ("K4", "icon", ".catch(() => { away(); return null; })", ".catch(() => null)", ["icon"]),
    ("K5", "lost", "const ANSWER_MS = 5_000;", "const ANSWER_MS = 100;", ["eyes"]),
    ("K6", "lost", "if (gone || depositLeft", "if (depositLeft", ["eyes"])
]
def run(names):
    out = pathlib.Path("/tmp/rows.json"); out.unlink(missing_ok=True)
    p = subprocess.run(["pnpm", "exec", "vitest", "run", *[T[n] for n in names], "--reporter=json", f"--outputFile={out}"], cwd="app", capture_output=True, text=True)
    if not out.exists(): return 0, ["NO RESULT " + (p.stderr or p.stdout)[-600:]]
    j = json.loads(out.read_text()); bad = []
    for f in j["testResults"]:
        if f["status"] == "failed" and not f["assertionResults"]: bad.append("FILE DID NOT LOAD " + f["name"].split("/app/")[-1] + " " + f.get("message", "")[:300])
        bad += [a["fullName"] for a in f["assertionResults"] if a["status"] == "failed"]
    return j["numPassedTests"], bad
lines, ok = [], True
def say(x): print(x, flush=True); lines.append(x)
def show(title, res, want_red):
    global ok
    n, bad = res; good = bool(bad) if want_red else not bad
    ok &= good
    say(f"{'OK ' if good else 'NOT AS EXPECTED '}{title}: {n} passed, {len(bad)} failed"); [say("    " + b) for b in bad]
show("control, the change as it is", run(list(T)), False)
for title, k, old, new, files in MUTANTS:
    p = pathlib.Path(S[k]); src = p.read_text()
    if src.count(old) != 1: ok = False; say(f"NOT AS EXPECTED {title}: the text is there {src.count(old)} times"); continue
    p.write_text(src.replace(old, new))
    try: show(title, run(files), True)
    finally: subprocess.run(["git", "checkout", "-q", "--", S[k]], check=True)
pathlib.Path(os.environ.get("GITHUB_STEP_SUMMARY", "/tmp/summary")).write_text("```\n" + "\n".join(lines) + "\n```\n")
sys.exit(0 if ok else 1)
