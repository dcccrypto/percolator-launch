/**
 * J9: real click-to-position latency from the trade ticket, N real devnet trades.
 *
 * Each trade: pick a side, type the size, click submit, click confirm (the harness clicks at once, so "modal ->
 * confirm" is ~0 here, not a human's reading time), the injected test wallet signs in Node, the app sends and confirms.
 * Sides alternate (long, short, long, ...) with one size, so the position returns to flat every two trades.
 *
 * The app's own stage timeline (lib/perf/trade-timeline.ts, window.__percTradeTimelines) gives every stage; the RPC
 * calls the page makes between confirm and the wallet are counted from the page's requests (JSON-RPC method names only).
 *
 * Run (from app/): E2E_TEAM_SECRET=… E2E_BASE_URL=http://localhost:3000 E2E_KEYPAIR=~/.v22e2e-keys/x.json \
 *   N=50 SIZE=10 LEV=2x LABEL=before npx tsx e2e-v22-live/latency.mts <slab>
 * Output: $E2E_OUT/latency-<LABEL>.jsonl (one line per trade) and latency-<LABEL>-summary.json (p50/p95 per stage).
 */
import { openSession, connectViaUi, sigStatus, OUT_DIR } from "./harness.mts";
import fs from "node:fs";
import path from "node:path";

const slab = process.argv[2];
if (!slab) throw new Error("usage: latency.mts <slab>");
const N = Number(process.env.N ?? "50");
const size = process.env.SIZE ?? "10";
const lev = process.env.LEV ?? "2x";
const label = process.env.LABEL ?? "run";
const outLines = path.join(OUT_DIR, `latency-${label}.jsonl`);
const outSummary = path.join(OUT_DIR, `latency-${label}-summary.json`);

type Timeline = { id: number; startEpochMs: number; stages: Record<string, number>; marks: Array<[string, number]>; closed: boolean };

const s = await openSession(`latency-${label}`, { keypair: process.env.E2E_KEYPAIR });
const { page } = s;
// Every JSON-RPC call the page makes (method + epoch ms), wherever it goes (/api/rpc or a direct RPC host).
const rpcLog: Array<{ t: number; method: string }> = [];
page.on("request", (r) => {
  if (r.method() !== "POST") return;
  try {
    const b = r.postDataJSON() as { method?: string } | Array<{ method?: string }> | null;
    if (!b) return;
    for (const x of Array.isArray(b) ? b : [b]) if (x && typeof x.method === "string") rpcLog.push({ t: Date.now(), method: x.method });
  } catch { /* not JSON */ }
});

const results: Array<Record<string, unknown>> = [];
try {
  await connectViaUi(s);
  await page.goto(new URL(`/trade/${slab}`, page.url()).toString());
  await page.getByTestId("trade-size-input").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(8000); // market, account and price feeds settle once
  for (let i = 0; i < N; i++) {
    const side = i % 2 === 0 ? "long" : "short";
    const before = (await page.evaluate("(window.__percTradeTimelines || []).length")) as number;
    await page.getByTestId(`trade-side-${side}`).click();
    await page.getByTestId("trade-size-input").fill(size);
    await page.getByTestId("trade-leverage-preset").filter({ hasText: new RegExp(`^${lev}$`) }).click().catch(() => {});
    await page.waitForTimeout(1200); // quotes for the new size
    const submit = page.getByTestId("trade-submit");
    for (let w = 0; w < 40 && (await submit.isDisabled()); w++) await page.waitForTimeout(500); // quotes / room / settle, up to 20 s
    if (await submit.isDisabled()) {
      s.note(`#${i} submit disabled: ${(await submit.textContent())?.trim()}`);
      await page.waitForTimeout(5000);
      continue;
    }
    const nSig0 = s.log.length;
    const nEv0 = s.events.length;
    await submit.click();
    const confirm = page.getByTestId("trade-confirm");
    if (await confirm.isVisible({ timeout: 5000 }).catch(() => false)) await confirm.click();
    // Wait for this order's timeline to close (ticket idle again), at most 120 s.
    let tl: Timeline | null = null;
    for (let k = 0; k < 600; k++) {
      const all = (await page.evaluate("window.__percTradeTimelines || []")) as Timeline[];
      const mine = all.slice(before);
      const last = mine[mine.length - 1];
      if (last && last.closed) { tl = last; break; }
      await page.waitForTimeout(200);
    }
    const sigs = s.log.slice(nSig0).filter((e) => e.sig).map((e) => e.sig as string);
    const landed = [];
    for (const sig of sigs) landed.push(await sigStatus(sig));
    const errText = (await page.locator("[role=alert]").allTextContents().catch(() => [])).join(" | ").slice(0, 300);
    if (!tl) { s.note(`#${i} ${side}: no closed timeline in 120 s; ${errText}`); const row = { i, side, timeout: true, build: process.env.E2E_BUILD ?? null, sigs: landed.map((x, k) => ({ sig: sigs[k], landed: x.landed, err: x.err ?? null })), err: errText }; results.push(row); fs.appendFileSync(outLines, JSON.stringify(row) + "\n"); continue; }
    const st = tl.stages;
    const t0 = tl.startEpochMs;
    // RPC calls between the confirm click and the wallet request (or the end, when the wallet never opened).
    const winA = t0 + (st.confirm ?? 0);
    const winB = t0 + (st["wallet-open"] ?? st.ready ?? 0);
    const pre = rpcLog.filter((r) => r.t >= winA && r.t <= winB);
    // Council job910-4034 note: the confirm screen's prefetch runs before the confirm click; count modal -> wallet too.
    const preModal = rpcLog.filter((r) => r.t >= t0 + (st.modal ?? st.confirm ?? 0) && r.t <= winB).length;
    const methods: Record<string, number> = {};
    for (const r of pre) methods[r.method] = (methods[r.method] ?? 0) + 1;
    const ok = landed.length > 0 && landed.every((x) => x.landed && !x.err) && st.confirmed !== undefined;
    // RPC answers refused for rate (the proxy's -32429 / HTTP 429) during this order: throttling is reported, not hidden.
    const rateLimited = s.events.slice(nEv0).filter((e) => /-32429|\b429\b|rate.?limit/i.test(e)).length;
    // Every signature and the served build (E2E_BUILD: git SHA + Next BUILD_ID, written by the A/B runner) on every row.
    const row = { i, side, ok, build: process.env.E2E_BUILD ?? null, at: new Date(t0).toISOString(), stages: st, preWalletRpc: pre.length, modalToWalletRpc: preModal, preWalletMethods: methods, rateLimited, sigs: landed.map((x, k) => ({ sig: sigs[k], landed: x.landed, err: x.err ?? null })), err: ok ? undefined : errText };
    results.push(row);
    fs.appendFileSync(outLines, JSON.stringify(row) + "\n");
    s.note(`#${i} ${side} ok=${ok} confirm->wallet ${(st["wallet-open"] ?? NaN) - (st.confirm ?? NaN)} ms, click->confirmed ${st.confirmed} ms, ->position ${st["position-shown"]} ms, ->ready ${st.ready} ms, preRPC ${pre.length}`);
    await page.waitForTimeout(1500);
  }
} catch (e) {
  s.note(`FAIL ${String(e).slice(0, 600)}`);
  await s.shot("fail");
} finally {
  const ok = results.filter((r) => r.ok) as Array<{ stages: Record<string, number>; preWalletRpc: number }>;
  const q = (xs: number[], p: number) => { const a = xs.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); if (!a.length) return null; return a[Math.min(a.length - 1, Math.ceil(p * a.length) - 1)]; };
  const span = (a: string, b: string) => ok.map((r) => (r.stages[b] ?? NaN) - (r.stages[a] ?? NaN));
  const spans: Array<[string, string, string]> = [
    ["click->modal", "click", "modal"], ["confirm->submit", "confirm", "submit"], ["submit->accounts", "submit", "accounts"], ["accounts->reads", "accounts", "reads"],
    ["reads->tails", "reads", "tails"], ["tails->heal", "tails", "heal"], ["heal->sim", "heal", "sim"], ["sim->presign", "sim", "presign"],
    ["presign->wallet", "presign", "wallet-open"], ["confirm->wallet", "confirm", "wallet-open"], ["wallet->signed", "wallet-open", "signed"],
    ["signed->sent", "signed", "sent"], ["sent->confirmed", "sent", "confirmed"], ["confirmed->position", "confirmed", "position-shown"],
    ["sent->position", "sent", "position-shown"], ["confirmed->ready", "confirmed", "ready"],
    ["click->wallet", "click", "wallet-open"], ["click->sent", "click", "sent"], ["click->confirmed", "click", "confirmed"], ["click->position", "click", "position-shown"], ["click->ready", "click", "ready"],
  ];
  const summary: Record<string, unknown> = { label, slab, build: process.env.E2E_BUILD ?? null, attempted: results.length, ok: ok.length, base: process.env.E2E_BASE_URL, at: new Date().toISOString() };
  for (const [name, a, b] of spans) { const xs = span(a, b); summary[name] = { p50: q(xs, 0.5), p95: q(xs, 0.95), n: xs.filter(Number.isFinite).length }; }
  summary.preWalletRpc = { p50: q(ok.map((r) => r.preWalletRpc), 0.5), p95: q(ok.map((r) => r.preWalletRpc), 0.95) };
  fs.writeFileSync(outSummary, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  await s.close();
}
