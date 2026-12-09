/** Adopted from council ux1209-4038 r2 creator seat (W1-W5): real useQuickLaunch + picks; all must pass. */
/** Council r2 creator seat: wizard step-1 status + picks (local only, never committed). */
import { describe, it, expect, vi } from "vitest";
import { render, screen, renderHook, waitFor } from "@testing-library/react";

const tok = (symbol: string, mint: string, score: number) => ({ mint, symbol, name: symbol, logoUrl: null, dexId: "pumpswap", chartUrl: "", source: "geckoterminal", priceUsd: 1, marketCapUsd: 1, liquidityUsd: 10000, score1h: score, score24h: score });
const data = { tokens: [tok("ALM", "BqAxNGA9h6Aib8ByZTg4tre3v98iH3vijMceF568pump", 9), tok("SOLX", "So11111111111111111111111111111111111111112", 8)], generatedAt: "", sourceEmpty: false, sources: {} };
const stats = vi.hoisted(() => ({ v: { statsMap: new Map(), loading: true, error: null as unknown } }));
vi.mock("swr", () => ({ default: () => ({ data }) }));
vi.mock("@/hooks/useAllMarketStats", () => ({ useAllMarketStats: () => stats.v }));
const connMock = vi.hoisted(() => ({ connection: {} }));
vi.mock("@/hooks/useWalletCompat", () => ({ useConnectionCompat: () => connMock }));
vi.mock("@/hooks/useDexPoolSearch", () => ({ useDexPoolSearch: () => ({ pools: [], loading: false, error: null, blockedReason: null }) }));
vi.mock("@/lib/tokenMeta", () => ({ fetchTokenMeta: async () => ({ name: "Gold", symbol: "GOLD", decimals: 6 }) }));

import { TrendingTokenPicks } from "@/components/create/TrendingTokenPicks";
import { useQuickLaunch } from "@/hooks/useQuickLaunch";
import { deriveTokenPoolStatus } from "@/lib/create-pool-status";

const mint = "LRxbtkvPfpctgR6MS52MAwtobrCCY9KiJgKMmpPpump";
async function statusFor(mk: () => Response) {
  globalThis.fetch = vi.fn(async () => mk()) as never;
  const { result } = renderHook(() => useQuickLaunch(mint));
  await waitFor(() => expect(result.current.oracleResolving).toBe(false), { timeout: 5000 });
  const q = result.current;
  const registrable = q.oracleType === "hyperp_ema" && !!q.dexPoolAddress;
  return deriveTokenPoolStatus({ oracleResolving: q.oracleResolving, registrable, oracleResolveFailed: q.oracleResolveFailed, error: q.error });
}

describe("creator r2 wizard", () => {
  it("W1 (PoC2 adapted to deriveTokenPoolStatus): 503 lookup -> 'error' / couldn't check", async () => {
    const s = await statusFor(() => new Response("down", { status: 503 }));
    console.log("W1:", JSON.stringify(s));
    expect(s.state).toBe("error");
    expect(s.reason).toMatch(/couldn't check/);
  });

  it("W2: a definitive 404 'No price feed found' must read as no feed, not as a failed lookup to retry", async () => {
    const s = await statusFor(() => new Response(JSON.stringify({ error: "No price feed found for this token" }), { status: 404, headers: { "content-type": "application/json" } }));
    console.log("W2:", JSON.stringify(s));
    expect(s.state).toBe("none");
  });

  it("W3: 200 with no pool -> 'none'", async () => {
    const s = await statusFor(() => new Response(JSON.stringify({ price: 0.5, dexPoolAddress: null }), { status: 200, headers: { "content-type": "application/json" } }));
    console.log("W3:", JSON.stringify(s));
    expect(s.state).toBe("none");
  });

  it("W4 (PoC3 re-run): picks hidden while market list loads", () => {
    stats.v = { statsMap: new Map(), loading: true, error: null };
    render(<TrendingTokenPicks onPick={vi.fn()} />);
    expect(screen.queryByText(/no market yet/)).toBeNull();
  });

  it("W5: market list FAILED -> picks still say 'no market yet' unverified (incl. a listed token)", () => {
    stats.v = { statsMap: new Map(), loading: false, error: new Error("stats 500") };
    render(<TrendingTokenPicks onPick={vi.fn()} />);
    const shown = !!screen.queryByText(/no market yet/);
    console.log("W5 picks shown with failed market list:", shown);
    expect(shown).toBe(false);
  });
});
