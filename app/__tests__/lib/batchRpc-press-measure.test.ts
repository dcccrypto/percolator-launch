// @vitest-environment node
/** Prints how long a press's reads take from the press to the wallet, and how many requests they make. No limit is set here: batchRpc-press.test.ts holds them. */
import { it, vi } from "vitest";
import { createBatchRpc, hurry } from "@/lib/batchRpc";

it("press to wallet: the four reads before the wallet opens, one after the other", async () => {
  vi.useFakeTimers(); vi.spyOn(Math, "random").mockReturnValue(0);
  const run = async (chains: number, refusingFor: number, recent = false) => {
    let until = 0, asked = 0;
    vi.stubGlobal("fetch", vi.fn(async (_: string, o: { body: string }) => { asked++; const b = JSON.parse(o.body) as { id: number }[], refused = Date.now() < until; await new Promise((r) => setTimeout(r, 100)); return refused ? { ok: false, status: 429, headers: new Headers(), json: async () => ({}) } : { ok: true, status: 200, headers: new Headers(), json: async () => b.map((x) => ({ jsonrpc: "2.0", id: x.id, result: 1 })) }; }));
    const q = createBatchRpc({ endpoint: "http://localhost/api/rpc", batchWindowMs: 100 });
    until = Infinity;
    for (let i = 0; i < chains; i++) { let over = false; void q.enqueue("getAccountInfo", [`x${i}`]).then(() => { over = true; }, () => { over = true; }); while (!over) await vi.advanceTimersByTimeAsync(10); }
    if (recent) { until = Date.now() + 110; void q.enqueue("getAccountInfo", ["blip"]).catch(() => {}); await vi.advanceTimersByTimeAsync(2_000); }
    until = Date.now() + refusingFor;
    const from = Date.now(), before = asked, calm = hurry(); let at: number | undefined, failed = 0;
    void (async () => { for (const [m, p] of [["getMultipleAccounts", [["a"]]], ["getRecentPrioritizationFees", []], ["getLatestBlockhash", []], ["getBalance", ["me"]]] as const) { const j = await q.enqueue(m, p).catch(() => "{\"error\":1}"); if (JSON.parse(j).error) failed++; } at = Date.now() - from; calm(); })();
    while (at === undefined) await vi.advanceTimersByTimeAsync(10);
    return `${at} ms, ${asked - before} requests${failed ? `, ${failed} reads failed` : ""}`;
  };
  const rows: [string, Parameters<typeof run>][] = [
    ["no refusal", [0, 0]], ["one refusal 2 s before, node answers", [0, 0, true]], ["cooldown 1 s, node well again", [1, 0]], ["cooldown 4 s, node well again", [3, 0]], ["cooldown 30 s, node well again", [6, 0]],
    ["cooldown 30 s, node refuses 5 s more", [6, 5_000]], ["cooldown 30 s, node refuses 40 s more", [6, 40_000]],
  ];
  for (const [name, a] of rows) process.stdout.write(`MEASURE ${name}: ${await run(...a)}\n`);
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
}, 60_000);
