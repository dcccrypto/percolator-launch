// @vitest-environment happy-dom
/** /lean with an empty base-manifest market list: the pointer says loading, failed, launcher, or empty - never "no markets" while add-ons are loading or failed. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

let addons: Record<string, unknown> = {};
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/hooks/lean/addons/useAddons", () => ({ useAddons: () => addons }));
vi.mock("@/components/lean/addons/AddonsSection", () => ({ AddonsSection: () => null, LimitsSection: () => <div data-testid="limits-stub" />, hasLimits: () => true }));
vi.mock("@/hooks/lean/useLeanEngine", () => ({
  useLeanAdapter: () => ({ adapter: { capabilities: {} }, info: { quoteDecimals: 6, quoteMint: Keypair.generate().publicKey, cluster: "devnet" }, error: null, connection: {} }),
  useLeanData: () => ({ markets: [], tokenBalance: null, refresh: async () => {}, lp: null, account: null }),
  useLeanActions: () => ({ busy: null, status: null, error: null, withdraw: vi.fn(), deposit: vi.fn(), open: vi.fn(), close: vi.fn(), closeAccount: vi.fn() }),
}));
import { LeanJourney } from "@/components/lean/LeanJourney";
import { pointerState } from "@/lib/engine/addons/views/market-order";

const text = () => screen.getByTestId("lean-markets-pointer").textContent ?? "";
beforeEach(() => { addons = {}; });
describe("LeanJourney empty-core pointer", () => {
  it("loading while the add-ons load", () => {
    addons = { ctx: null, caps: null, error: null, loaded: false };
    render(<LeanJourney />);
    expect(text()).toBe("Loading markets…");
    expect(text()).not.toContain("No markets");
  });
  it("a plain failure message when the add-ons failed", () => {
    addons = { ctx: null, caps: null, error: "boom", loaded: true };
    render(<LeanJourney />);
    expect(text()).toContain("could not be loaded");
    expect(text()).not.toContain("No markets");
  });
  it("'No markets are listed yet' only when loaded and truly empty", () => {
    addons = { ctx: null, caps: null, error: null, loaded: true };
    render(<LeanJourney />);
    expect(text()).toBe("No markets are listed yet.");
  });
  it("launcher deployment points to the launcher list", () => {
    addons = { ctx: {}, caps: {}, error: null, loaded: true };
    render(<LeanJourney />);
    expect(text()).toContain("created through the launcher");
    expect(screen.getByTestId("limits-stub")).toBeTruthy();
  });
});

describe("useAddons retry budget", () => {
  it("a load that never completes turns into the failed state after the budget, and recovers on success", async () => {
    vi.useFakeTimers();
    try {
      const loader = await import("@/lib/engine/addons/loader");
      const { renderHook, act } = await import("@testing-library/react");
      const { useAddons: real } = await vi.importActual<typeof import("@/hooks/lean/addons/useAddons")>("@/hooks/lean/addons/useAddons");
      const spy = vi.spyOn(loader, "createAddonsContext");
      spy.mockImplementation(() => Promise.reject(new loader.AddonsNotLoadedError("still loading")));
      const adapter = {} as never, conn = {} as never, manifest = {};
      const { result } = renderHook(() => real(adapter, conn, manifest, 5000, 20_000));
      const st = () => pointerState({ loaded: result.current.loaded, error: result.current.error, launcherFirst: false });
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(st()).toBe("loading");
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(st()).toBe("failed");
      spy.mockImplementation(() => Promise.resolve(null as never));
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(result.current).toMatchObject({ loaded: true, error: null });
    } finally { vi.useRealTimers(); vi.restoreAllMocks(); }
  });
});
