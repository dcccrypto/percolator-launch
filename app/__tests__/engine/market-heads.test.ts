// @vitest-environment node
import { expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { marketHeads, offeredInOrder } from "@/lib/engine/market-heads";
import type { MarketItem } from "@/lib/engine/addons/views/read";

const mk = (label: string, more: Record<string, unknown> = {}): MarketItem => ({ address: Keypair.generate().publicKey, label, asset: label, status: 0, markPrice: 1_234_567n, mint: "m", funding: { kind: "none" }, trading: { stage: "ready" }, position: null, limitsInput: { market: { oiLong: 1_000_000n, oiShort: 0n } }, ...more }) as unknown as MarketItem;
const at = (it: MarketItem) => it.address.toBase58();

it("the file names the markets that trade, with the page's own price text, and opens on the busiest one", () => {
  const quiet = mk("QUIET"), busy = mk("BUSY", { unitExp: -9, limitsInput: { market: { oiLong: 9_000_000n, oiShort: 0n } } }), test = mk("SOL", { mint: undefined, limitsInput: { market: { oiLong: 99_000_000n, oiShort: 0n } } }), over = mk("OVER", { status: 1 }), soon = mk("SOON", { trading: { stage: "no-risk" } });
  const r = marketHeads([quiet, over, test, busy, soon], true);
  expect(r.first).toBe(at(busy));
  expect(Object.keys(r.heads).sort()).toEqual([quiet, busy, test].map(at).sort());
  expect(r.heads[at(quiet)]!.p).toBe("$1.2346");
  expect(r.heads[at(busy)]!.p).toBe("$0.0012346");
  expect(r.heads[at(busy)]!.n).toContain("BUSY");
});
it("a list without markets gives none", () => expect(marketHeads([], true)).toEqual({ heads: {} }));
it("traded volume counts for the order", () => {
  const a = mk("A"), b = mk("B");
  expect(offeredInOrder([a, b], { tokenMarkets: true, volumeOf: (x) => (x === b ? 50 : null) })).toEqual([b, a]);
});
it("the first rows: the list page has one market for each token (the deepest), the start page every market, both in the list's order", () => {
  const quiet = mk("QUIET", { mint: "q" }), busy = mk("BUSY", { mint: "b", limitsInput: { market: { oiLong: 9_000_000n, oiShort: 0n } } }), second = mk("DEEP", { mint: "b", limitsInput: { lpEquity: 5n, market: { oiLong: 1n, oiShort: 0n } } }), soon = mk("SOON", { mint: "s", trading: { stage: "no-risk" } });
  const r = marketHeads([quiet, second, busy, soon], true);
  expect(r.home!.map((x) => x.k)).toEqual([busy, quiet, second].map(at));
  expect(r.rows!.map((x) => x.k)).toEqual([second, quiet].map(at));
  expect(r.rows![0]).toEqual({ k: at(second), n: r.heads[at(second)]!.n, p: "$1.2346" });
});
it("a market whose orders go through the price servers names its pool there; one without, or one that is not open, does not", () => {
  const risk = Keypair.generate().publicKey, seat = mk("SEAT", { bySeat: true, riskCfg: risk }), plain = mk("PLAIN", { riskCfg: risk });
  const { heads } = marketHeads([seat, plain], true);
  expect([heads[at(seat)]!.r, heads[at(plain)]!.r]).toEqual([risk.toBase58(), undefined]);
});
