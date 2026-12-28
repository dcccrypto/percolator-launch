/** /api/lean/index-stats: one missed read of the token figures does not blank the lists' 24 h column; what is older than ten minutes is not shown again */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ fail: false }));
vi.mock("@/lib/engine/config", async (o) => ({ ...(await o<object>()), isLeanEngine: () => true }));
vi.mock("@/lib/engine/indexer-url", () => ({ indexerUrl: () => null }));
vi.mock("@/lib/engine/index/volume", () => ({ readDayVolume: async () => ({}) }));
vi.mock("@/lib/server-rpc", () => ({ getServerConnection: () => ({}) }));
vi.mock("@/app/api/lean/faucet/core", () => ({ clusterAllowsFaucet: () => true }));
vi.mock("@/lib/feeds/collect", () => ({ jupByMints: async () => [{ id: "MINT", change24h: 5, change6h: 1, change1h: 0, change5m: 0 }] }));
vi.mock("@/lib/feeds/feed-log", () => ({ readFeedLog: async () => { if (h.fail) throw new Error("429"); return [{ event: { m: "MINT" } }]; } }));
vi.mock("@/lib/feeds/registrar", () => ({ readIds: () => ({}) }));
vi.mock("@/lib/engine/index/candles", () => ({ INDEX_SYMBOLS: ["BTC"], indexCandles: async () => ({ candles: [] }), statsOf: () => ({ last: 1, change24h: 0, high24h: 1, low24h: 1 }) }));
vi.mock("@/lib/obs/report/server", () => ({ observed: (_: string, f: unknown) => f }));

import { GET } from "@/app/api/lean/index-stats/route";
const read = async () => (await (GET as unknown as () => Promise<Response>)()).json() as Promise<{ tokens: Record<string, number>; lines: Record<string, unknown> }>;
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
afterEach(() => { vi.useRealTimers(); });

describe("day figures", () => {
  it("keeps the last token figures over a failed read, for ten minutes at most", async () => {
    vi.setSystemTime(1_000_000);
    expect((await read()).tokens).toEqual({ MINT: 5 });
    h.fail = true; vi.setSystemTime(1_000_000 + 31_000);
    const after = await read();
    expect(after.tokens).toEqual({ MINT: 5 }); expect(Object.keys(after.lines)).toContain("MINT");
    vi.setSystemTime(1_000_000 + 11 * 60_000);
    expect((await read()).tokens).toEqual({});
  });
});
