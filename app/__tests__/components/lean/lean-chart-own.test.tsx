// @vitest-environment jsdom
/** A chart that has only our own candles says so in the line under it, and reads them per token on a market that counts in 1,000. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { useEffect, useState, type ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { ChartDataProvider } from "@/lib/tv/data/provider";

vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => ({ addons: { ctx: { dep: {} } } }), useLeanAccount: () => ({ wallet: null, account: { positions: [] } }) }));
vi.mock("@/components/lean/app/trade/chart/LeanPlainChart", () => ({
  LeanPlainChart: ({ provider, head, foot }: { provider: ChartDataProvider; head: ReactNode; foot: ReactNode }) => {
    const [closes, setCloses] = useState("");
    useEffect(() => { void provider.getBars({ slab: "", resolution: "15", fromSec: 0, toSec: 0, countBack: 300, firstRequest: true }).then((p) => setCloses(p.bars.map((b) => b.close).join())); }, [provider]);
    return <div>{head}<span data-testid="closes">{closes}</span>{foot}</div>;
  },
}));
vi.mock("@/lib/tv/config", async (orig) => ({ ...(await orig<typeof import("@/lib/tv/config")>()), tvLibraryVersion: () => "" }));
const { LeanChart } = await import("@/components/lean/app/trade/LeanChart");

afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("LeanChart with our own candles only", () => {
  it("shows them per token and says whose they are", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEAN_INDEXER_URL", "https://idx.test");
    vi.stubGlobal("fetch", vi.fn(async (u: string) => new Response(JSON.stringify({ candles: u.startsWith("https://idx.test") ? [{ t: 900_000, o: "34600000", h: "34600000", l: "34600000", c: "34600000" }] : [] }), { status: 200 })));
    const it_ = { address: Keypair.generate().publicKey, markPrice: 34_600_000n, mint: "So11111111111111111111111111111111111111112", unitExp: -9, asset: "PENGU", displaySymbol: "1000PENGU", funding: { kind: "none" } } as unknown as MarketItem;
    render(<LeanChart it={it_} />);
    expect((await screen.findByTestId("chart-own-only", {}, { timeout: 4_000 })).textContent).toContain("own record");
    expect(screen.getByTestId("closes").textContent).toBe("0.0346");
    expect(screen.getByTestId("chart-key").textContent).toContain("Mark price");
    expect(screen.queryByTestId("coingecko-attribution")).toBeNull();
  });
});
