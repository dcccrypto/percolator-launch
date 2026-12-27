/** The price servers without Jupiter (keeper#610): a look at a token's pools comes each 3 s and is dated 3.6 s back, and a market's room starts at $200 a side on devnet and grows by a tenth of its target an hour. */
import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { Lane, PRICE_OLD_MS, QUIET_MS, type Socket } from "@/lib/engine/addons/seat/servers";
import { largestOpen, roomLeft, whyNoMore, type Lever } from "@/lib/engine/addons/seat/leverage";
import { capLine } from "@/lib/engine/addons/views/user-price";
import type { LimitsInput } from "@/lib/engine/addons/views/limits";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, P = 100n * U;

describe("a price as old as a good one gets", () => {
  const pool = Keypair.generate().publicKey;
  /** three servers that said `ageMs` old, and `later` ms after that */
  const at = (ageMs: number, later = 0) => {
    let now = 1_000_000; const sockets: Socket[] = [], lane = new Lane(["a", "b", "c"], () => { const s: Socket = { readyState: 1, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null }; sockets.push(s); return s; }, () => now);
    const stop = lane.watch(pool); for (const s of sockets) { s.onopen!(); s.onmessage!({ data: JSON.stringify({ t: "ready", pool: pool.toBase58(), slot: "100", price: `${P}`, ageMs, capUsd: `${200n * U}`, minUsd: "5000000" }) }); }
    now += later; const v = [lane.live(pool).state, lane.pricesNow(pool).length]; stop(); return v;
  };
  it("7.1 s is the most that was measured with all three answering; with an answer that is a second old it still counts", () => { expect(at(7_111, 1_000)).toEqual(["live", 3]); });
  it("one look that failed (3 s more) does not stop the price", () => { expect(at(10_100, 1_000)).toEqual(["live", 3]); });
  it("at 12 s, where the servers do not use it either, it is stopped; so it is when they are quiet for 4 s", () => { expect(PRICE_OLD_MS).toBe(12_000); expect(at(12_000)).toEqual(["stopped", 0]); expect(at(11_500, 600)).toEqual(["stopped", 0]); expect(at(100, QUIET_MS)).toEqual(["stopped", 0]); });
});

describe("room that grows with the market's age", () => {
  const F = fixtureLimits, five: LimitsInput = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n, minMm: U } };
  const lever = (o: Partial<Lever> = {}): Lever => ({ limits: five, mark: P, base: P, capUsd: null, held: 0n, buys: true, money: 100_000n * U, feeBps: 10n, ...o });
  it("the servers' limit stops the order: the hours raise it, not more liquidity", () => {
    const l = lever({ capUsd: 200n * U }), most = largestOpen(l); expect(roomLeft(l, most)! <= 200n * U).toBe(true);
    expect(whyNoMore(l, most)).toMatch(/^This market can only take about \$\d+ more on this side right now\. The limit follows the token's own pools, and on a new market it grows each hour\.$/);
    const full = lever({ capUsd: 1n }); expect(whyNoMore(full, largestOpen(full))).toBe("This side of the market is full right now. More room opens as others close. The limit follows the token's own pools, and on a new market it grows each hour.");
  });
  it("control: the pool stops it, with or without a servers' limit above that", () => {
    for (const capUsd of [null, 1_000_000n * U]) { const l = lever({ capUsd }); expect(whyNoMore(l, largestOpen(l))).toMatch(/It takes more as the vault grows\.$/); }
  });
  it("control: the market's own cap stops it, below the servers' limit", () => { const l = lever({ capUsd: 200n * U, room: 100_000n }); expect(whyNoMore(l, largestOpen(l))).toMatch(/Its limit for each side was fixed at launch, so there is more room only when others close\.$/); });
  it("an order over the servers' limit is told that a new market starts small", () => {
    expect(capLine({ capUsd: 200n * U }, U, 200n * U, 80n * U)).toContain("starts small on a new market"); expect(capLine({ capUsd: 200n * U }, U, 150n * U, 80n * U)).toContain("starts small on a new market");
  });
});
