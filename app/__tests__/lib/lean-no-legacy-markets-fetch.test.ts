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
