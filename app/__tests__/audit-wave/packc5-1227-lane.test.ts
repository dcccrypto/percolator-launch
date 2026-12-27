// @vitest-environment node
/** Pack C, round 4, 5: with healthy servers a price read "stopped" for a part of the time once 24 positions were in sight, since each was asked for too seldom (GREET_MAX). */
import { it, expect, vi, afterEach } from "vitest";
import { Keypair } from "@solana/web3.js";
import { Lane, type Socket } from "@/lib/engine/addons/seat/servers";
afterEach(() => { vi.useRealTimers(); });
it.each([1, 4, 16, 24, 40, 80])("%i markets in sight, all servers well: no price reads stopped", async (n) => {
  vi.useFakeTimers(); const all: { onopen: (() => void) | null }[] = []; const t00 = Date.now();
  const ageNow = () => 3_600 + ((Date.now() - t00) % 3_900); // 3.6 to 7.5 s, as servers.ts:28 says of a good price
  const lane = new Lane(["a", "b", "c"], () => { const s = { readyState: 1, onopen: null, onclose: null, onerror: null, onmessage: null as ((e: { data: unknown }) => void) | null, close() {}, send(t: string) { this.onmessage?.({ data: JSON.stringify({ t: "ready", pool: (JSON.parse(t) as { pool: string }).pool, slot: "9", price: "100000000", ageMs: ageNow(), capUsd: "1", minUsd: "1" }) }); } }; all.push(s); return s as unknown as Socket; });
  const pools = Array.from({ length: n }, () => Keypair.generate().publicKey), shut = pools.map((p) => lane.watch(p)); all.forEach((s) => s.onopen!());
  await vi.advanceTimersByTimeAsync(60_000); let live = 0, stopped = 0;
  for (let t = 0; t < 120_000; t += 500) { await vi.advanceTimersByTimeAsync(500); for (const p of pools) { const s = lane.live(p).state; if (s === "live") live++; else if (s === "stopped") stopped++; } }
  shut.forEach((f) => f()); expect(stopped).toBe(0); expect(live).toBeGreaterThan(0);
});
