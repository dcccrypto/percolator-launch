"""Proof run, on a GitHub runner only: the rows against the code before the change, then against each deliberate break on its own. Never merged."""
import json, os, pathlib, subprocess, sys
BASE = "559f6ef32"
S = {"seat": "app/hooks/lean/addons/useSeat.ts", "lost": "app/components/lean/app/terminal/lost-order.ts", "rows": "app/components/lean/addons/ClosedSeats.tsx",
     "note": "app/lib/engine/addons/seat/deposit-note.ts", "icon": "app/app/api/lean/token-icon/[mint]/route.ts"}
T = {"eyes": "__tests__/audit-wave/eyes2-money.test.tsx", "f14": "__tests__/audit-wave/f14-closedseats-no-held-check.test.tsx",
     "since": "__tests__/engine/addons/deposit-since.test.ts", "icon": "__tests__/api/lean-token-icon-host-away.test.ts"}
MUTANTS = [
    ("K1", "seat", ", { searchTransactionHistory: true }", "", ["eyes"]),
    ("K4", "icon", ".catch(() => { away(); return null; })", ".catch(() => null)", ["icon"]),
    ("K5", "lost", "const ANSWER_MS = 5_000;", "const ANSWER_MS = 100;", ["eyes"]),
    ("K6", "lost", "if (gone || depositLeft", "if (depositLeft", ["eyes"]),
    ("M1", "lost", 'if (own === "since") {', 'if (own === ("never" as never)) {', ["eyes"]),
    ("M2", "seat", "out.current.add(p); if (!ours) goes(p);", "out.current.add(p);", ["eyes"]),
    ("M3", "seat", "if (ours) { halt(); goes(p); }", "if (ours) { halt(); }", ["eyes"]),
    ("M4", "seat", "goes(p); // every stage comes after the order has left this page", "", ["eyes"]),
    ("M5", "seat", "dropDeposit(mine); else back!(); };", "dropDeposit(mine); else dropDeposit(mine); };", ["eyes"]),
    ("M6", "seat", "if (wrote.current.has(p)) unsayDeposit(mine); else dropDeposit(mine);", "dropDeposit(mine);", ["eyes"]),
    ("M7", "rows", "const signs = goingOut(w, () => dropDeposit(`${wallet.toBase58()}/${s.address.toBase58()}`));", "dropDeposit(`${wallet.toBase58()}/${s.address.toBase58()}`); const signs = goingOut(w, () => {});", ["f14"]),
    ("M8", "seat", "slot: got.slot }, view?.slot)", "slot: got.slot }, undefined)", ["eyes"]),
    ("M8b", "note", "Math.max(deposit.slot, Number(atLeast ?? 0))", "Number(atLeast ?? 0)", ["since", "eyes"]),
    ("M9", "note", "if (!signsOnly) goes(); ", "", ["since"]),
    ("M10", "note", "if (signsOnly) goes(); ", "", ["since"]),
    ("M11", "note", " && !deposit.sigs.includes(x.signature)", "", ["since", "eyes"]),
    ("M12", "note", "newer(x) && !x.err && ", "newer(x) && ", ["since", "eyes"]),
    ("M13", "note", "x.slot >= deposit.slot;", "x.slot >= 0;", ["since", "eyes"]),
    ("M14", "note", "(list.length === 25 && list.every(newer)) || ", "", ["since"]),
    ("M15", "seat", "sinceDeposit(ctx.conn, at,", "sinceDeposit(ctx.conn, ctx.dep.risk.program,", ["eyes"]),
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
for k in ("seat", "lost", "rows", "note"):
    old = subprocess.run(["git", "show", f"{BASE}:{S[k]}"], capture_output=True, text=True, check=True).stdout
    pathlib.Path(S[k]).write_text(old)
show("the code before the change (eyes)", run(["eyes"]), True)
show("the code before the change (f14)", run(["f14"]), True)
subprocess.run(["git", "checkout", "-q", "--", *S.values()], check=True)
for title, k, old, new, files in MUTANTS:
    p = pathlib.Path(S[k]); src = p.read_text()
    if src.count(old) != 1: ok = False; say(f"NOT AS EXPECTED {title}: the text is there {src.count(old)} times"); continue
    p.write_text(src.replace(old, new))
    try: show(title, run(files), True)
    finally: subprocess.run(["git", "checkout", "-q", "--", S[k]], check=True)
pathlib.Path(os.environ.get("GITHUB_STEP_SUMMARY", "/tmp/summary")).write_text("```\n" + "\n".join(lines) + "\n```\n")
sys.exit(0 if ok else 1)
