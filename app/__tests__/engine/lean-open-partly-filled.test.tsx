// @vitest-environment happy-dom
/**
 * An order on /lean can take several fills. When one lands and the next is declined, part of the order is open: the page must empty the size box, or the next
 * press adds the full typed size on top. With nothing filled the typed size stays. Real openFlow and real hook; adapter and sender are stand-ins.
 */
import { describe, it, expect, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ me: null as unknown, size: 0n, sent: 0, declineAt: 0 }));
h.me = Keypair.generate().publicKey;
vi.mock("@/hooks/useWalletCompat", () => { let w: object | null = null; return { useWalletCompat: () => (w ??= { publicKey: h.me, signTransaction: async (t: unknown) => t }), useConnectionCompat: () => ({ connection: null }) }; });
vi.mock("@/lib/engine/send", async (orig) => ({ ...(await orig<object>()), sendWithRetry: async (x: { plan: () => Promise<unknown> }) => { await x.plan(); h.sent++; if (h.sent === h.declineAt) throw new Error("User rejected the request."); h.size += 4_000_000n; return { signature: "sig", attempts: 1 }; } }));
import { useLeanActions } from "@/hooks/lean/useLeanEngine";

const acct = () => ({ address: h.me, owner: h.me, capital: 0n, equity: 0n, positions: h.size ? [{ marketId: "M", side: "long", size: h.size }] : [] });
const adapter = { findAccount: async () => acct(), getAccount: async () => acct(), planOpen: async () => ({ label: "open", limitPrice: 1n, instructions: [], signers: [] }), describeError: () => "" };
const open = async (declineAt: number) => {
  h.size = 0n; h.sent = 0; h.declineAt = declineAt;
  const { result } = renderHook(() => useLeanActions(adapter as never, {} as never, async () => {}));
  let ended: string | undefined;
  await act(async () => { await result.current.open({ marketId: "M", side: "long", notional: 10_000_000n, markPrice: 1_000_000n }, (o) => { ended = o; }); });
  return { ended, error: result.current.error };
};

describe("an order that stopped part way", () => {
  it("first fill declined: nothing is open, the typed size stays", async () => {
    expect((await open(1)).ended).toBe("failed");
  });
  it("second fill declined: the error says how much is open, and the typed size is cleared", async () => {
    const r = await open(2);
    expect(r.error).toMatch(/4 of 10 is open/);
    expect(r.ended).toBe("landed");
  });
});
