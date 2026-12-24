// @vitest-environment happy-dom
/** The core ticket of /lean while one read of the market list misses the market on screen: market, side and amount stay, and what is typed meanwhile is what goes out next. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
const mk = (symbol: string) => ({ id: symbol, symbol, address: Keypair.generate().publicKey, status: "active", markPrice: 1_000_000n, oracleAgeSlots: 10n, maxStalenessSlots: 600n, imBps: 1000n, mmBps: 500n, tradeFeeBps: 5n, oiLong: 0n, oiShort: 0n });
const M1 = mk("AAA"), M2 = mk("BBB");
const h = vi.hoisted(() => ({ markets: [] as unknown[], open: null as unknown as ReturnType<typeof vi.fn> }));
h.open = vi.fn((_a: unknown, s?: (o: string) => void) => s?.("failed"));
const me = Keypair.generate().publicKey;
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/hooks/lean/addons/useAddons", () => ({ useAddons: () => ({ ctx: null, caps: null, error: null, loaded: true }) }));
vi.mock("@/components/lean/addons/AddonsSection", () => ({ AddonsSection: () => null, LimitsSection: () => null, hasLimits: () => false }));
vi.mock("@/hooks/lean/useLeanFaucet", () => ({ useLeanFaucet: () => ({ enabled: false }) }));
vi.mock("@/components/lean/HistoryPanel", () => ({ LeanHistory: () => null }));
vi.mock("@/hooks/lean/useLeanEngine", () => ({
  useLeanAdapter: () => ({ adapter: { capabilities: {} }, info: { quoteDecimals: 6, quoteMint: me, cluster: "devnet" }, error: null, connection: {} }),
  useLeanData: () => ({ markets: h.markets, tokenBalance: 0n, refresh: async () => {}, lp: null, account: { capital: 5_000_000_000n, equity: 5_000_000_000n, totalMaintenanceMargin: 0n, positions: [] } }),
  useLeanActions: () => ({ busy: null, status: null, error: null, withdraw: vi.fn(), deposit: vi.fn(), open: h.open, close: vi.fn(), closeAccount: vi.fn() }),
}));
import { LeanJourney } from "@/components/lean/LeanJourney";
import * as TA from "@/hooks/lean/useTypedAmount";
afterEach(() => { cleanup(); TA.__forgetTypedForTest(); h.open.mockClear(); });
const el = (id: string) => screen.getByTestId(id) as HTMLInputElement & HTMLButtonElement;
const seen = () => ({ size: el("lean-size-input").value, btn: el("lean-open-submit").textContent, off: el("lean-open-submit").disabled });
const list = async (r: ReturnType<typeof render>, m: unknown[]) => { h.markets = m; await act(async () => { r.rerender(<LeanJourney />); }); };
const sent = () => h.open.mock.calls.map((c) => { const a = c[0] as { marketId: string; side: string; notional: bigint }; return `${a.marketId} ${a.side} ${a.notional / 1_000_000n}`; });
const type = (v: string) => fireEvent.change(el("lean-size-input"), { target: { value: v } }), pick = (id: string) => fireEvent.change(el("lean-market-select"), { target: { value: id } });
const start = (picked: boolean) => { h.markets = [M1, M2]; const r = render(<LeanJourney />); if (picked) pick("AAA"); fireEvent.click(el("lean-side-short")); return r; };
const KEPT = { size: "100", btn: "Open short AAA", off: false };

describe.each([["picked", true], ["not picked, the first of the list", false]] as const)("market %s", (_, picked) => {
  const declined = () => { const r = start(picked); type("100"); fireEvent.click(el("lean-open-submit")); return r; };
  it("the declined Short 100 is there after the gap; in the gap it cannot go to another market", async () => {
    const r = declined(); await list(r, [M2]); expect(seen()).toMatchObject({ size: "100", off: true }); expect(el("lean-side-short").getAttribute("aria-pressed")).toBe("true"); fireEvent.click(el("lean-open-submit"));
    await list(r, [M1, M2]); expect(seen()).toEqual(KEPT); expect(sent()).toEqual(["AAA short 100"]);
  });
  it("5 typed in the gap: the next press sends 5, not the old 100", async () => {
    const r = declined(); await list(r, [M2]); type("5"); await list(r, [M1, M2]); fireEvent.click(el("lean-open-submit")); expect(sent()).toEqual(["AAA short 100", "AAA short 5"]);
  });
  it("only Short was tapped: still Short on the same market", async () => { const r = start(picked); await list(r, [M2]); await list(r, [M1, M2]); type("7"); fireEvent.click(el("lean-open-submit")); expect(sent()).toEqual(["AAA short 7"]); });
  it("the other market can be picked in the gap, and starts fresh", async () => {
    const r = declined(); await list(r, [M2]); expect(el("lean-market-select").value).toBe(""); pick("BBB"); expect(seen()).toMatchObject({ size: "", btn: "Open long BBB", off: true }); await list(r, [M1, M2]); expect(seen()).toMatchObject({ size: "", btn: "Open long BBB" });
  });
});
it("the page is left and opened again: the ticket is on the market the amount was typed for", async () => {
  h.markets = [M2, M1]; const r = render(<LeanJourney />); pick("AAA"); fireEvent.click(el("lean-side-short")); type("100"); r.unmount(); render(<LeanJourney />); await act(async () => {}); expect(seen()).toEqual(KEPT);
});
it("the list changes its order: the ticket stays on the market on screen", async () => { const r = start(false); await list(r, [M2, M1]); type("7"); fireEvent.click(el("lean-open-submit")); expect(sent()).toEqual(["AAA short 7"]); });
