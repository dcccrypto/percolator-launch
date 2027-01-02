import { describe, expect, it } from "vitest";
import { isValidKey, liveKeyOf, parseClientMsg, parseMintKey, parseServerMsg, mintKey } from "@/lib/live/protocol";
import { describeLive } from "@/hooks/useLiveMark";
import { parseSources } from "@/lib/live/server";
import { ADAPTERS } from "@/lib/live/sources/exchange";
import { parseHermes, PYTH_IDS } from "@/lib/live/sources/pyth";
import { pickPool } from "@/lib/live/sources/pool";

const MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
describe("protocol", () => {
  it("keys: majors and mints only", () => {
    expect(["BTC", "ETH", "SOL", mintKey(MINT)].every(isValidKey)).toBe(true);
    expect(["DOGE", "mint:xx", "mint:", "", 3, null, "BTC ", "../x"].some(isValidKey)).toBe(false);
  });
  it("a market follows its mint, else its major feed, else nothing", () => {
    expect(liveKeyOf({ asset: "BTC" })).toBe("BTC");
    expect(liveKeyOf({ asset: "BTC", mint: MINT })).toBe(mintKey(MINT)); // a token that calls itself BTC is not BTC
    expect(liveKeyOf({ asset: "DOGE" })).toBeNull(); expect(liveKeyOf({})).toBeNull();
  });
  it("a token whose market unit is 1,000 or 1,000,000 tokens asks for a price in that unit", () => {
    expect(liveKeyOf({ mint: MINT, unitExp: -9 })).toBe(`mint:${MINT}@3`); expect(liveKeyOf({ mint: MINT, unitExp: -12 })).toBe(`mint:${MINT}@6`); expect(liveKeyOf({ mint: MINT, unitExp: -6 })).toBe(`mint:${MINT}`);
    expect(parseMintKey(`mint:${MINT}@3`)).toEqual({ mint: MINT, scale: 3 }); expect(parseMintKey(`mint:${MINT}@4`)).toBeNull(); expect(isValidKey(`mint:${MINT}@6`)).toBe(true);
  });
  it("parses a subscription, drops bad keys and oversize input", () => {
    expect(parseClientMsg(JSON.stringify({ t: "sub", k: ["BTC", "BTC", "x", mintKey(MINT)] }))?.k).toEqual(["BTC", mintKey(MINT)]);
    expect(parseClientMsg("nope")).toBeNull(); expect(parseClientMsg(JSON.stringify({ t: "other" }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ t: "sub", k: Array(2000).fill("BTC") }))).toBeNull();
  });
  it("server frames: bad prices and shapes are dropped", () => {
    expect((parseServerMsg(JSON.stringify({ t: "px", d: [["BTC", 5, 1, "a"], ["ETH", -1, 1, "a"], ["SOL", "x", 1, "a"], ["X", NaN, 1, "a"]] })) as any).d).toHaveLength(1);
    expect(parseServerMsg("{")).toBeNull(); expect(parseServerMsg(JSON.stringify({ t: "zzz" }))).toBeNull();
  });
  it("LIVE_SOURCES", () => {
    expect(parseSources(undefined)).toEqual({ BTC: ["coinbase", "okx", "kraken"], ETH: ["coinbase", "okx", "kraken"], SOL: ["coinbase", "okx", "kraken"] });
    expect(parseSources("coinbase,kraken").SOL).toEqual(["coinbase", "kraken"]);
    expect(parseSources("BTC=okx,coinbase;SOL=kraken")).toEqual({ BTC: ["okx", "coinbase"], SOL: ["kraken"] });
  });
});

describe("the words under the price", () => {
  it("says nothing while in line, says both numbers when they differ by more than 10 bps, and says it is paused when it is", () => {
    expect(describeLive({ status: "live", price: 104.05, ageSec: null, src: "a" }, 104.0).note).toBeNull();
    const d = describeLive({ status: "live", price: 104.2, ageSec: null, src: "a" }, 103.9);
    expect(d.differs).toBe(true); expect(d.note).toBe("live 104.200, trades at 103.900"); expect(d.shown).toBe(104.2);
    const s = describeLive({ status: "stale", price: 104.2, ageSec: 4, src: "a" }, 103.9);
    expect(s.shown).toBe(103.9); expect(s.live).toBeNull(); expect(s.note).toBe("live paused 4s, trades at 103.900");
    expect(describeLive({ status: "off", price: null, ageSec: null, src: null }, 103.9)).toMatchObject({ shown: 103.9, note: null, status: "off" });
  });
});

describe("sources: parsing", () => {
  it("coinbase ticker, kraken ticker, okx, binance", () => {
    expect(ADAPTERS.coinbase.parse({ type: "ticker", product_id: "BTC-USD", price: "100.5", time: "2026-12-24T10:00:00.000000Z" })).toEqual([{ sym: "BTC", price: 100.5, at: Date.parse("2026-12-24T10:00:00Z") }]);
    expect(ADAPTERS.coinbase.parse({ type: "heartbeat" })).toEqual([]);
    expect(ADAPTERS.kraken.parse({ channel: "ticker", data: [{ symbol: "SOL/USD", last: 60.2 }] })).toEqual([{ sym: "SOL", price: 60.2 }]);
    expect(ADAPTERS.okx.parse({ arg: { channel: "tickers" }, data: [{ instId: "ETH-USDT", last: "1500", bidPx: "1499", askPx: "1501", ts: "1700000000000" }] })[0]).toMatchObject({ sym: "ETH", price: 1500 });
    expect(ADAPTERS.okx.parse({ arg: { channel: "tickers" }, data: [{ instId: "ETH-USDT", last: "1498", bidPx: "", askPx: "", ts: "1" }] })[0]).toMatchObject({ price: 1498 });
    expect(ADAPTERS.binance.parse({ data: { s: "BTCUSDT", b: "100", a: "102" } })).toEqual([{ sym: "BTC", price: 101 }]);
    expect(ADAPTERS.coinbase.parse({ type: "ticker", product_id: "BTC-USD", price: "abc" })).toEqual([]);
  });
  it("pyth: price * 10^expo, unknown feeds ignored", () => {
    const r = parseHermes({ parsed: [{ id: PYTH_IDS.BTC, price: { price: "10412345", expo: -2, publish_time: 1700000000 } }, { id: "00", price: { price: "1", expo: 0, publish_time: 1 } }] });
    expect(r).toHaveLength(1); expect(r[0]).toMatchObject({ sym: "BTC", price: 104123.45, at: 1700000000000 });
  });
  it("pool choice: deepest supported pool, unsupported dexes skipped", () => {
    const p = (dex: string, pool: string, liq: number) => ({ dex, pool, quote: "sol", liquidityUsd: liq, quoteSideUsd: liq / 2, priceUsd: 1, createdAtMs: 0 }) as any;
    expect(pickPool([p("xx", "X", 9e6), p("ps", "P", 1e5), p("rl", "R", 5e5)])).toMatchObject({ pool: "R", dex: "raydium-clmm" });
    expect(pickPool([p("wp", "W", 9e6), p("ps", "P", 1e5)])).toMatchObject({ pool: "W", dex: "orca-whirlpool" }); // Whirlpool, CPMM, AMM v4 and DAMM v2 are priced too
    expect(pickPool([p("xx", "X", 9e6)])).toBeNull();
    // a Meteora DLMM pool, however deep, only when nothing else is there: the price servers take nothing from it
    expect(pickPool([p("md", "M", 9e6), p("ps", "P", 1e5)])?.pool).toBe("P"); expect(pickPool([p("md", "M", 9e6)])?.pool).toBe("M");
  });
});
