/** ux-speed-1223 (council r2 F1): an account is shown only under its owner. A wallet switched while the old wallet's send confirms must not be shown the old wallet's account. */
import { describe, it, expect, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { Keypair, type PublicKey } from "@solana/web3.js";

const A = Keypair.generate().publicKey, B = Keypair.generate().publicKey;
const w = vi.hoisted(() => ({ pk: null as unknown as PublicKey }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: w.pk, signTransaction: async (t: unknown) => t }), useConnectionCompat: () => ({ connection: {} }) }));
const acc = (o: PublicKey, name: string) => ({ address: Keypair.generate().publicKey, owner: o, positions: [], capital: 1n, name });
const aAcc = acc(A, "A"), bAcc = acc(B, "B");
const gate = vi.hoisted(() => ({ release: (() => {}) as () => void }));
vi.mock("@/lib/engine/flows", async (orig) => ({
  ...(await orig<typeof import("@/lib/engine/flows")>()),
  withdrawFlow: vi.fn(() => new Promise((r) => { gate.release = () => r({ signature: "s", account: aAcc }); })),
}));
import { useLeanActions, useLeanData } from "@/hooks/lean/useLeanEngine";

const adapter = {
  describeError: () => "", getMarkets: async () => [], getVault: async () => null, quoteTokenAccount: async () => A,
  findAccount: async (o: PublicKey) => { await new Promise((r) => setTimeout(r, 60)); return o.equals(A) ? aAcc : bAcc; },
} as never;
const conn = { getTokenAccountBalance: async () => ({ value: { amount: "1" } }) } as never;
const setup = () => renderHook(() => { const d = useLeanData(adapter, conn, w.pk); const x = useLeanActions(adapter, conn, d.refresh, d.seedAccount); return { d, x }; });
const nameOf = (r: { current: { d: { account: unknown } } }) => (r.current.d.account as { name?: string } | null | undefined)?.name;

describe("the seeded account belongs to the connected wallet", () => {
  it("wallet switched A -> B while A's withdraw confirms: B is never shown A's account", async () => {
    w.pk = A;
    const { result, rerender } = setup();
    await waitFor(() => expect(nameOf(result)).toBe("A"));
    let p!: Promise<void>; act(() => { p = result.current.x.withdraw(1n as never) as never; });
    w.pk = B; rerender();
    await waitFor(() => expect(nameOf(result)).toBe("B"));
    await act(async () => { gate.release(); await new Promise((r) => setTimeout(r, 20)); });
    expect(nameOf(result)).toBe("B");
    await act(async () => { await p; });
    expect(nameOf(result)).toBe("B");
  });
  it("same wallet: the confirmed account is shown at once (the seed does something)", async () => {
    w.pk = A;
    const fresh = acc(A, "A2");
    const { result } = setup();
    await waitFor(() => expect(nameOf(result)).toBe("A"));
    act(() => { result.current.d.seedAccount(fresh as never); });
    await waitFor(() => expect(nameOf(result)).toBe("A2"));
    act(() => { result.current.d.seedAccount(bAcc as never); });   // another owner's account is ignored
    expect(nameOf(result)).toBe("A2");
  });
});
