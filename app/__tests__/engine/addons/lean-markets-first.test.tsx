/** Market order: tradable markets first, active-but-not-trading next, ended markets apart. */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";

import { groupMarkets, marketGroup, marketSummary } from "@/lib/engine/addons/views/market-order";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { LimitsInput } from "@/lib/engine/addons/views/limits";
import type { TradingState } from "@/lib/engine/addons/views/enable";

const key = () => Keypair.generate().publicKey;
const trading = (stage: TradingState["stage"]) => ({ stage, lpEquity: 0n }) as unknown as TradingState;
const withOi = (oi: bigint) => ({ market: { oiLong: oi, oiShort: 0n, status: 0 } }) as unknown as LimitsInput;
const M = (label: string, o: Partial<MarketItem> = {}): MarketItem => ({
  address: key(), label, markPrice: 100_000_000n, funding: { kind: "none" } as never, relayCfg: null, limits: null, limitsInput: null,
  riskCfg: key(), position: null, nowSlot: 1n, trading: trading("ready"), status: 0, ...o,
});
describe("groupMarkets", () => {
  const live1 = M("live-small", { limitsInput: withOi(5n) }), live2 = M("live-big", { limitsInput: withOi(500n) });
  const notOn = M("not-on", { trading: trading("no-liquidity") }), noRisk = M("no-risk", { riskCfg: null, trading: trading("no-risk") });
  const wind = M("wind", { status: 1 }), resolved = M("resolved", { status: 2, trading: trading("no-risk") });
  it("classifies live / pending / ended", () => {
    expect(marketGroup(live1)).toBe("live");
    expect(marketGroup(notOn)).toBe("pending");
    expect(marketGroup(noRisk)).toBe("pending");
    expect(marketGroup(wind)).toBe("ended");
    expect(marketGroup(resolved)).toBe("ended");
    expect(marketGroup(M("unknown-status", { status: undefined }))).toBe("live");
  });
  it("live first by open interest, then pending, ended apart; chain order for ties", () => {
    const g = groupMarkets([wind, notOn, live1, resolved, noRisk, live2], null);
    expect(g.live.map((x) => x.label)).toEqual(["live-big", "live-small"]);
    expect(g.pending.map((x) => x.label)).toEqual(["not-on", "no-risk"]);
    expect(g.ended.map((x) => x.label)).toEqual(["wind", "resolved"]);
  });
  it("an ended market says so in its summary", () => expect(marketSummary(wind)).toContain("Ended"));
});

describe("groupMarkets with a wallet", () => {
  const me = key();
  it("inside live, the wallet's market sorts above a bigger one", () => {
    const big = M("big", { limitsInput: withOi(500n) }), mine = M("mine", { limitsInput: withOi(1n), position: { side: "long", notional: 1n } });
    expect(groupMarkets([big, mine], me).live.map((x) => x.label)).toEqual(["mine", "big"]);
  });
});

describe("base-manifest market with a symbol and no risk config", () => {
  const base = M("ETH", { riskCfg: null, trading: undefined, baseListed: true });
  it("is tradable, not 'Not trading yet'", () => {
    expect(marketGroup(base)).toBe("live");
    const g = groupMarkets([base], null);
    expect([g.live.map((x) => x.label), g.pending]).toEqual([["ETH"], []]);
  });
  it("a launcher market with no risk config and no setup state is still pending", () => expect(marketGroup(M("x", { riskCfg: null, trading: undefined }))).toBe("pending"));
});
