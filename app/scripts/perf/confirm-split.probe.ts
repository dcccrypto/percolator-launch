// Live devnet A/B for PR-D round 2 (council r1 finding 7): the app's real RPC/WS split.
// Reads: a local stand-in for /api/rpc (HTTP http://127.0.0.1:18932 -> devnet upstreams). WS: wss://api.devnet.solana.com
// (the app's default client WS without a Helius WS key). old = feat/v22-app pollConfirmation, new = this branch.
// Every tracked tx is recorded, including failures and timeouts (nothing dropped).
import { Connection, PublicKey } from "@solana/web3.js";
import { readFileSync, writeFileSync } from "node:fs";
import { pollConfirmation as oldPoll } from "../../lib/tx.base-1208.tmp";
import { pollConfirmation as newPoll } from "../../lib/tx";
const http = process.env.READ_RPC ?? "http://127.0.0.1:18932";
const ws = process.env.WS_RPC ?? "wss://api.devnet.solana.com";
const SLABS: PublicKey[] = process.env.SLABS
  ? process.env.SLABS.split(",").map((s) => new PublicKey(s))
  : JSON.parse(readFileSync(process.env.HOME + "/wt-fresh-1105/keeper/registry.v22fresh1208.json", "utf8")).markets.map((m: { marketAddress: string }) => new PublicKey(m.marketAddress));
const N = Number(process.env.N ?? 40);
const watch = new Connection("https://api.devnet.solana.com", { commitment: "processed", wsEndpoint: "wss://api.devnet.solana.com" });
const mk = () => new Connection(http, { commitment: "confirmed", wsEndpoint: ws, disableRetryOnRateLimit: true });
const cOld = mk(), cNew = mk();
const statusCalls = { old: 0, neu: 0 };
const wrap = (c: Connection, k: "old" | "neu") => { const f = c.getSignatureStatuses.bind(c); (c as any).getSignatureStatuses = (...a: any[]) => { statusCalls[k]++; return (f as any)(...a); }; };
wrap(cOld, "old"); wrap(cNew, "neu");
type Row = { sig: string; old: number | null; neu: number | null; oldErr?: string; neuErr?: string };
const rows: Row[] = [];
let started = 0, inflight = 0;
const seen = new Set<string>();
const ids = SLABS.map((slab) => watch.onLogs(slab, (l) => {
  if (l.err || started >= N || inflight >= 2 || seen.has(l.signature)) return;
  seen.add(l.signature);
  started++; inflight++;
  const t = Date.now();
  const row: Row = { sig: l.signature, old: null, neu: null };
  rows.push(row);
  Promise.allSettled([
    oldPoll(cOld, l.signature).then(() => { row.old = Date.now() - t; }, (e) => { row.oldErr = String(e?.message ?? e).slice(0, 80); }),
    newPoll(cNew, l.signature).then(() => { row.neu = Date.now() - t; }, (e) => { row.neuErr = String(e?.message ?? e).slice(0, 80); }),
  ]).then(() => { inflight--; if (started >= N && inflight === 0) finish(); });
}, "processed"));
let done = false;
function finish() {
  if (done) return; done = true;
  const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.round(p * (s.length - 1)))] : null; };
  const both = rows.filter((r) => r.old !== null && r.neu !== null);
  const o = both.map((r) => r.old!), n = both.map((r) => r.neu!);
  const out = {
    split: { reads: http, ws },
    tracked: rows.length, bothOk: both.length,
    oldFailed: rows.filter((r) => r.oldErr).length, newFailed: rows.filter((r) => r.neuErr).length,
    oldMs: { p50: q(o, 0.5), p95: q(o, 0.95) }, newMs: { p50: q(n, 0.5), p95: q(n, 0.95) },
    newFaster: both.filter((r) => r.neu! < r.old!).length, newSlower: both.filter((r) => r.neu! > r.old!).length,
    statusCallsPerTx: { old: +(statusCalls.old / Math.max(1, rows.length)).toFixed(1), new: +(statusCalls.neu / Math.max(1, rows.length)).toFixed(1) },
    rows,
  };
  console.log(JSON.stringify({ ...out, rows: undefined }));
  writeFileSync(process.env.OUT ?? process.env.HOME + "/perf-1208/e2e/pushprobe/r2/confirm-split-result.json", JSON.stringify(out, null, 1));
  ids.forEach((id) => void watch.removeOnLogsListener(id)); setTimeout(() => process.exit(0), 300);
}
setTimeout(finish, Number(process.env.DUR_S ?? 600) * 1000);
