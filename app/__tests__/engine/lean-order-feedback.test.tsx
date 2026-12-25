// @vitest-environment happy-dom
/** what the page says after an order: what was done, with the transaction behind it; a decline once and in our words (ui-bench F05, F22, F24) */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
const h = vi.hoisted(() => ({ flow: (async () => ({ signature: "SIG" })) as () => Promise<unknown>, items: [] as unknown[] }));
const me = Keypair.generate().publicKey, cfg = Keypair.generate().publicKey;
vi.mock("@/hooks/useWalletCompat", () => { const w = { publicKey: null as unknown, connected: true, signTransaction: async (x: unknown) => x }; return { useWalletCompat: () => { w.publicKey ??= me; return w; } }; });
vi.mock("@/lib/engine/addons/views/rc", async (orig) => ({ ...(await orig<object>()), rcTradeFlow: vi.fn(async (_: unknown, a: { limitPx?: bigint }) => ({ ...(await h.flow() as object), limitPx: a.limitPx })), closeRcPositionFlow: () => h.flow(), crankRelayFlow: () => h.flow() }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<object>()), readMarketItems: async () => h.items, visibleItems: (x: unknown[]) => x, listIncomplete: () => false, feedUnchecked: () => false, closedMarketsOf: () => [], uncheckedKey: () => "" }));
import { rcTradeFlow } from "@/lib/engine/addons/views/rc";
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { limitPriceText } from "@/lib/format";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { ActionStatus, price } from "@/components/lean/app/ui";

const hook = async () => { const r = renderHook(() => useMarketLimits({} as never, me)); await act(async () => { await new Promise((f) => setTimeout(f, 20)); }); return r; };
beforeEach(() => { h.flow = async () => ({ signature: "SIG" }); h.items = [{ address: PublicKey.default, riskCfg: cfg, relayCfg: null, asset: "SOL", funding: { kind: "none", rule: "" } }]; });
afterEach(cleanup);
describe("after an order", () => {
  it("says what was bought or sold and links the transaction", async () => {
    const { result: r } = await hook(); await act(() => r.current.trade(cfg, true, 1_500_000n, 81_166_378n)); expect([r.current.status, r.current.statusTx]).toEqual(["Bought 1.5 SOL at $81.1664 or better", "SIG"]);
    await act(() => r.current.trade(cfg, false, 10_000_000n, 48_676_150_000n)); expect(r.current.status).toBe("Sold 10 SOL at $48,676.15 or better");
  });
  it("an order that turned out to be a pure reduction (sent without the limit on the screen) names neither size nor price", async () => { const { result: r } = await hook(); vi.mocked(rcTradeFlow).mockResolvedValueOnce({ signature: "SIG" }); await act(() => r.current.trade(cfg, false, 1n, 5n)); expect(r.current.status).toBe("Position reduced"); });
  it.each([[true, 81_166_340n, "$81.1664"], [true, 81_166_400n, "$81.1664"], [false, 81_166_390n, "$81.1663"], [true, 48_676_151_000n, "$48,676.16"], [false, 48_676_159_000n, "$48,676.15"], [true, 401n, "$0.000401"]] as const)("the price it names is never stricter than the one that was signed (buy %s, %s: %s)", (buys, atoms, text) => { expect(limitPriceText(atoms, buys)).toBe(text); });
  it("a price update that was not due is not told as done", async () => {
    const { result: r } = await hook(); h.flow = async () => ({ signature: "SIG", landed: false }); await act(() => r.current.updateFunding(cfg)); expect(r.current.status).toMatch(/^No update was due/);
    h.flow = async () => ({ signature: "SIG", landed: true }); await act(() => r.current.updateFunding(cfg)); expect(r.current.status).toBe("Funding updated");
  });
  it("an order that only reduces names no size: the program takes what is left", async () => { const { result: r } = await hook(); await act(() => r.current.trade(cfg, false, 1_500_000n, undefined)); expect(r.current.status).toBe("Position reduced"); });
  it("a close says so; a refused order after it shows neither the old words nor the old link", async () => {
    const { result: r } = await hook(); await act(() => r.current.closePosition(cfg)); expect([r.current.status, r.current.statusTx]).toEqual(["Position closed", "SIG"]);
    h.flow = async () => { throw new Error("User rejected the request."); }; await act(() => r.current.trade(cfg, true, 1n, 5n)); expect([r.current.status, r.current.statusTx, r.current.actionError]).toEqual([null, null, "You declined in your wallet."]);
  });
  it("the wallet's account is read again after an order, also after a refused one", async () => {
    const after = vi.fn(async () => {}), { result: r } = renderHook(() => useMarketLimits({} as never, me, undefined, undefined, after)); await act(async () => { await new Promise((f) => setTimeout(f, 20)); });
    await act(() => r.current.trade(cfg, true, 1n, 5n)); expect(after).toHaveBeenCalledTimes(1); h.flow = async () => { throw new Error("no"); }; await act(() => r.current.closePosition(cfg)); expect(after).toHaveBeenCalledTimes(2);
  });
  it("the line carries the link only for something that went through", () => {
    const r = render(<ActionStatus status="Bought 1 SOL" error={null} tx="SIG" />); expect(screen.getByRole("link").getAttribute("href")).toContain("/tx/SIG?cluster=devnet"); r.rerender(<ActionStatus status={null} error="No" tx="SIG" />); expect(screen.queryByRole("link")).toBeNull();
  });
});
it("other words of a wallet stay as they are", () => { expect(friendlyRpcError(new Error("Transaction simulation failed: user denied by program"))).toMatch(/simulation failed/); expect(friendlyRpcError(new Error("Transaction cancelled"))).toBe("You declined in your wallet."); });
it.each([[48_676_150_000n, "$48,676.15"], [81_166_378n, "$81.1664"], [401n, "$0.000401"], [null, "–"]])("a market price of %s reads %s", (v, text) => { expect(price(v)).toBe(text); });
