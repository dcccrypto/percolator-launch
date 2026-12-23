/** ux-speed-1223: a confirmed open/close/withdraw shows the account the flow just read back from the chain at once; the full refresh follows (and still runs). */
import { describe, it, expect, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";

const owner = Keypair.generate().publicKey;
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: owner, signTransaction: async (t: unknown) => t }) }));
const { account } = vi.hoisted(() => ({ account: { owner: null as unknown, address: { toBase58: () => "acct" }, positions: [{ marketId: "SOL" }], capital: 1n } }));
vi.mock("@/lib/engine/flows", async (orig) => ({
  ...(await orig<typeof import("@/lib/engine/flows")>()),
  openFlow: vi.fn(async () => ({ signatures: ["s"], account })),
  depositFlow: vi.fn(async () => ({ signature: "s", account: new PublicKey("11111111111111111111111111111111"), created: false })),
  closeFlow: vi.fn(async () => { throw new Error("boom"); }),
}));

(account as { owner: unknown }).owner = owner;
import { useLeanActions } from "@/hooks/lean/useLeanEngine";

const adapter = { describeError: () => "" } as never;
describe("useLeanActions seeds the account from a flow's own read", () => {
  it("an account of another owner (wallet switched during the send) is not seeded", async () => {
    const refresh = vi.fn(async () => {}), seed = vi.fn();
    const mine = (account as { owner: unknown }).owner;
    (account as { owner: unknown }).owner = Keypair.generate().publicKey;
    try {
      const { result } = renderHook(() => useLeanActions(adapter, {} as never, refresh, seed));
      await act(async () => { await result.current.open({ marketId: "SOL", side: "long", notional: 100_000_000n, markPrice: 100_000_000n }); });
      expect(seed).not.toHaveBeenCalled(); expect(refresh).toHaveBeenCalled();
    } finally { (account as { owner: unknown }).owner = mine; }
  });
  it("open: the account is seeded BEFORE the refresh finishes, then the refresh runs", async () => {
    const order: string[] = [];
    let release!: () => void;
    const refresh = vi.fn(() => new Promise<void>((r) => { order.push("refresh-start"); release = () => { order.push("refresh-end"); r(); }; }));
    const seed = vi.fn(() => { order.push("seed"); });
    const { result } = renderHook(() => useLeanActions(adapter, {} as never, refresh, seed));
    let p!: Promise<void>;
    await act(async () => { p = result.current.open({ marketId: "SOL", side: "long", notional: 100_000_000n, markPrice: 100_000_000n }); await Promise.resolve(); await Promise.resolve(); });
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(order.slice(0, 2)).toEqual(["seed", "refresh-start"]);
    expect(seed).toHaveBeenCalledWith(account);
    expect(result.current.status).toBe("open: done");
    await act(async () => { release(); await p; });
  });
  it("a flow with no account in its result (deposit) seeds nothing; a failed flow seeds nothing and still refreshes", async () => {
    const refresh = vi.fn(async () => {}), seed = vi.fn();
    const { result } = renderHook(() => useLeanActions(adapter, {} as never, refresh, seed));
    await act(async () => { await result.current.deposit(5n); });
    await act(async () => { await result.current.close("SOL"); });
    expect(seed).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
