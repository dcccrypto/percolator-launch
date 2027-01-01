"""A run of the newest rows against the code as it was at 5ad4128e, then against other versions, one at a time. Never merged."""
import json, pathlib, subprocess, sys
BASE = "5ad4128e"
S = {"lost": "app/components/lean/app/terminal/lost-order.ts", "note": "app/lib/engine/addons/seat/deposit-note.ts", "seat": "app/hooks/lean/addons/useSeat.ts"}
E, U = "__tests__/audit-wave/eyes2-money.test.tsx", "__tests__/engine/addons/deposit-since.test.ts"
ONLY = "comes down|other money has come|while the node cannot say|own closing|3 s for each"
def run(file, only=None):
    out = pathlib.Path("/tmp/rows.json"); out.unlink(missing_ok=True)
    p = subprocess.run(["pnpm", "exec", "vitest", "run", file, "--retry=0", *(["-t", only] if only else []), "--reporter=json", f"--outputFile={out}"], cwd="app", capture_output=True, text=True)
    if not out.exists(): return 0, ["NO RESULT " + (p.stderr or p.stdout)[-600:]]
    j = json.loads(out.read_text()); a = [x for f in j["testResults"] for x in f["assertionResults"]]
    return j["numPassedTests"], [x["fullName"] for x in a if x["status"] == "failed"]
ok = True
def show(title, res, want_red):
    global ok
    n, bad = res; good = (bool(bad) and not bad[0].startswith("NO RESULT")) if want_red else (not bad and n > 0); ok &= good
    print(f"{'OK ' if good else 'NOT AS EXPECTED '}{title}: {n} passed, {len(bad)} failed"); [print("    " + b) for b in bad]; sys.stdout.flush()
show("control rows", run(E, ONLY), False); show("control unit", run(U), False)
for p in S.values(): pathlib.Path(p).write_text(subprocess.run(["git", "show", f"{BASE}:{p}"], capture_output=True, text=True, check=True).stdout)
show("the code at 5ad4128e", run(E, ONLY), True)
subprocess.run(["git", "checkout", "-q", "--", *S.values()], check=True)
for label, k, old, new, file, only in [
    ("L1", "lost", "if (v.account.capital < n.least) { down(); return; }", "", E, ONLY),
    ("L2", "lost", 'if (!gone && own === "since") down();', "", E, ONLY),
    ("L3", "lost", "d.confirmed(n.sigs!, wait)", "d.confirmed(n.sigs!)", E, ONLY),
    ("L4", "note", "= [21, 22, 23];", "= [];", E, ONLY),
    ("L5", "note", "ours.length > 0 && ", "", U, None),
    ("L6", "note", " || others.length > MOST_READ", "", U, None)]:
    p = pathlib.Path(S[k]); src = p.read_text(); assert src.count(old) == 1, label
    p.write_text(src.replace(old, new)); show(label, run(file, only), True); subprocess.run(["git", "checkout", "-q", "--", S[k]], check=True)
sys.exit(0 if ok else 1)
