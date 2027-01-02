// The list shows our own 24 h; the outside figure stands only where our record is younger than a day, and says so.
import { describe, it, expect, vi, afterEach } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair } from "@solana/web3.js";
import { useIndexStats } from "@/hooks/lean/useIndexStats";

const old = Keypair.generate().publicKey, young = Keypair.generate().publicKey, quiet = Keypair.generate().publicKey;
const of = (address: typeof old, mint: string) => ({ address, mint, asset: null, markPrice: 1_000_000n }) as never;
const own = (change24h: number | null, since: number | null, hours: number) => ({ change24h, since, hours, line: [[hours * 3_600, 0.9], [0, 1]] });

afterEach(() => { vi.unstubAllGlobals(); });
const open = () => {
  vi.stubGlobal("fetch", vi.fn(async (u: string) => new Response(JSON.stringify(u === "/api/lean/day"
    ? { markets: { [old.toBase58()]: own(7, null, 24), [young.toBase58()]: own(null, 2, 5), [quiet.toBase58()]: own(null, 3, 5) } }
    : { tokens: { OLD: -1, YOUNG: 4, NONE: 6 }, lines: { NONE: [[86_400, 0.95], [0, 1]], YOUNG: [[86_400, 0.95], [0, 1]] }, volume: {} }))));
  return renderHook(() => useIndexStats(), { wrapper: ({ children }: { children: ReactNode }) => createElement(SWRConfig, { value: { provider: () => new Map() } }, children) });
};

describe("24 h figures of a market", () => {
  it("our own change where our record covers the day, whatever the outside source says", async () => {
    const { result } = open();
    await waitFor(() => expect(result.current.forMarket(of(old, "OLD"))?.change24h).toBe(7));
    expect(result.current.forMarket(of(old, "OLD"))?.note).toBeUndefined();
  });
  it("a younger record: the outside change for the day, marked, and the outside line only before ours", async () => {
    const { result } = open();
    await waitFor(() => expect(result.current.forMarket(of(young, "YOUNG"))?.change24h).toBe(4));
    await waitFor(() => expect(result.current.forMarket(of(young, "YOUNG"))?.note).toMatch(/outside/));
    expect(result.current.sparkOf(of(young, "YOUNG"))!.map((p) => p[2] ?? 0)).toEqual([1, 0, 0]);
  });
  it("a younger record and no outside figure: the change since our first price, said as such, never a dash", async () => {
    const { result } = open();
    await waitFor(() => expect(result.current.forMarket(of(quiet, "QUIET"))?.change24h).toBe(3));
    expect(result.current.forMarket(of(quiet, "QUIET"))?.note).toBe("Since our first price of it, 5 h ago");
    expect(result.current.sparkOf(of(quiet, "QUIET"))).toHaveLength(2);
  });
  it("a market we have nothing of: the outside figure and line, both marked", async () => {
    const { result } = open(), none = of(Keypair.generate().publicKey, "NONE");
    await waitFor(() => expect(result.current.forMarket(none)?.note).toBe("From an outside price source: we have no record of this market yet"));
    expect(result.current.forMarket(none)?.change24h).toBe(6);
    await waitFor(() => expect(result.current.sparkOf(none)!.map((p) => p[2])).toEqual([1, 1]));
  });
});
