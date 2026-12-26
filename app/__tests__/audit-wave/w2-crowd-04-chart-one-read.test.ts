// aw2-app-crowd-1225-04: visitors who open a new market together share one lookup and one read.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";

describe("aw2-crowd-04: GET /api/chart/[mint] has zero in-flight deduplication — 100 concurrent visitors stampede GeckoTerminal (30 req/min quota) and blank charts", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  function installGeckoMock(quotaPerMin = 30) {
    let calls = 0;
    const poolAddr = Keypair.generate().publicKey.toBase58();
    const barTs = Math.floor(Date.now() / 1000) - 3600;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (!url.includes("geckoterminal.com")) return new Response("not found", { status: 404 });
        calls++;
        await new Promise((r) => setTimeout(r, 30));
        if (calls > quotaPerMin) {
          return new Response("Rate limit exceeded", { status: 429, headers: { "retry-after": "1" } });
        }
        if (url.includes("include=top_pools")) {
          return new Response(
            JSON.stringify({
              data: { relationships: { top_pools: { data: [{ id: `solana_${poolAddr}` }] } } },
              included: [{ id: `solana_${poolAddr}`, attributes: { address: poolAddr } }],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/ohlcv/")) {
          return new Response(
            JSON.stringify({
              data: { attributes: { ohlcv_list: [[barTs, 1.0, 1.1, 0.9, 1.05, 50000]] } },
            }),
            { status: 200 },
          );
        }
        return new Response("not found", { status: 404 });
      }),
    );
    return { getCalls: () => calls };
  }

  it("control: sequential visitors opening the same cold market make only 2 GeckoTerminal calls total and 100% get candles", async () => {
    const { getCalls } = installGeckoMock(30);
    const { GET } = await import("@/app/api/chart/[mint]/route");
    const mint = Keypair.generate().publicKey.toBase58();

    let nonEmpty = 0;
    for (let i = 0; i < 50; i++) {
      const r = await GET(new NextRequest(`https://devnet.percolator.trade/api/chart/${mint}?timeframe=hour&aggregate=1&limit=24`), {
        params: Promise.resolve({ mint }),
      });
      const j = (await r.json()) as { candles: unknown[] };
      if (j.candles.length > 0) nonEmpty++;
    }

    expect(getCalls()).toBe(2); // 1 top_pools + 1 ohlcv, then 49 cache hits
    expect(nonEmpty).toBe(50);
  });

  it("repro: 60 simultaneous visitors opening a newly launched market trigger >100 GeckoTerminal calls (burning the 30/min quota) and serve blank charts to most visitors", async () => {
    const { getCalls } = installGeckoMock(30);
    const { GET } = await import("@/app/api/chart/[mint]/route");
    const mint = Keypair.generate().publicKey.toBase58();

    const replies = await Promise.all(
      Array.from({ length: 60 }, () =>
        GET(new NextRequest(`https://devnet.percolator.trade/api/chart/${mint}?timeframe=hour&aggregate=1&limit=24`), {
          params: Promise.resolve({ mint }),
        }).then((r) => r.json() as Promise<{ candles: unknown[] }>),
      ),
    );

    const nonEmpty = replies.filter((j) => j.candles.length > 0).length;

    // EXPECTED: in-flight coalescing turns 60 simultaneous cold-market chart opens into 2 upstream calls (<= 5) and 60/60 non-empty charts.
    // ACTUAL: all 60 race through resolveTopPoolUncached + fetchCandles (+ 3x geckoFetch retries on 429!), firing >150 calls and blanking ~45/60 charts!
    expect(getCalls()).toBeLessThanOrEqual(5);
    expect(nonEmpty).toBe(60);
  });
});
