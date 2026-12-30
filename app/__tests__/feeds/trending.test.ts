// @vitest-environment node
/** F34: the trending tokens that can have a market, with what the list shows of each */
import { beforeEach, describe, expect, it } from "vitest";
import { resetCollectCache } from "@/lib/feeds/collect";
import { RULES } from "@/lib/feeds/rules";
import { qualifyingTokens } from "@/lib/feeds/tokens";
import { NOW, World } from "./world";

let w: World;
beforeEach(() => { resetCollectCache(); w = new World(); });

describe("trending tokens", () => {
  it("each carries its price, its 24 h change and the money in its pools; one that cannot have a market is not listed", async () => {
    const up = w.add({ symbol: "UP", price: 0.01 }).mint, quiet = w.add({ symbol: "QUIET", price: 0.01 }).mint;
    w.add({ symbol: "THIN", pools: [{ liq: 4_000 }] });
    w.tokens[0]!.stats24h = { priceChange: 12.5 };
    const list = await qualifyingTokens(RULES.devnet, w.fetch, NOW);
    expect(list.map((t) => [t.mint, t.priceUsd, t.change24h])).toEqual([[up, 0.01, 12.5], [quiet, 0.01, null]]);
    expect(list.every((t) => t.liquidityUsd > 0)).toBe(true);
  });
  it("one that could not be checked is named, so that a list from before can keep it (launch#4242)", async () => {
    const up = w.add({ symbol: "UP", price: 0.01 }).mint, dark = w.add({ symbol: "DARK", price: 0.01 }).mint, whole = await qualifyingTokens(RULES.devnet, w.fetch, NOW);
    expect(whole.partial ?? false).toBe(false); expect(whole.unchecked ?? []).toEqual([]); resetCollectCache();
    const f = (async (url: string, init?: RequestInit) => (String(url).includes(dark) && !String(url).includes(up) ? new Response("no", { status: 503 }) : w.fetch(url as never, init as never))) as typeof w.fetch;
    const part = await qualifyingTokens(RULES.devnet, f, NOW); expect(part.partial).toBe(true); expect(part.unchecked).toEqual([dark]); expect(part.map((t) => t.mint)).toEqual([up]);
  });
});
