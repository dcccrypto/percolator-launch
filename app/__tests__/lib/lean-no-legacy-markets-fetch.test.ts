// @vitest-environment node
/** Lean engine: the legacy /api/markets list (503 on a Lean deployment) is not requested; callers get an empty list. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __setEngineForTest } from "@/lib/engine/config";
import { fetchMarketsList, resetMarketsListClient } from "@/lib/markets-list-client";

describe("fetchMarketsList on the Lean engine", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    resetMarketsListClient();
    fetchMock = vi.fn(async () => new Response("{}", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    __setEngineForTest(null);
    vi.unstubAllGlobals();
  });

  it("makes no request and resolves an empty list", async () => {
    __setEngineForTest("lean");
    const body = await fetchMarketsList();
    await fetchMarketsList({ fresh: true });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(body.markets).toEqual([]);
  });

  it("the rust engine still asks the route", async () => {
    __setEngineForTest("rust");
    await expect(fetchMarketsList()).rejects.toThrow(/503/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("the other legacy directory callers on the Lean engine", () => {
  afterEach(() => { __setEngineForTest(null); vi.unstubAllGlobals(); });
  it("usePortfolio symbol lookup and program-directory discovery make no request", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    __setEngineForTest("lean");
    const { fetchSymbolBySlab } = await import("@/hooks/usePortfolio");
    const { discoverMarketsViaProgramDirectory } = await import("@/lib/market-directory-discovery");
    const { PublicKey } = await import("@solana/web3.js");
    expect((await fetchSymbolBySlab("https://app.example/api")).size).toBe(0);
    await expect(discoverMarketsViaProgramDirectory({} as never, PublicKey.default, "https://app.example/api")).rejects.toThrow(/Lean engine/);
    expect(fetchMock).not.toHaveBeenCalled();
    __setEngineForTest("rust");
    await fetchSymbolBySlab("https://app.example/api");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
