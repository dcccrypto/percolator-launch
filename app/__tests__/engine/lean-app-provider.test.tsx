/** Review ui-lean-full #1: the account and markets hooks (and so their in-flight guard and busy flag) must be ONE instance shared by every panel. */
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const w = vi.hoisted(() => ({ key: null as { toBase58: () => string } | null }));
const calls = { data: 0, actions: 0, markets: 0 };
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: w.key, connected: !!w.key }) }));
vi.mock("@/hooks/lean/useLeanEngine", () => ({
  useLeanAdapter: () => ({ adapter: null, info: null, error: null, connection: {} }),
  useLeanData: () => { calls.data++; return { refresh: async () => {} }; },
  useLeanActions: () => { calls.actions++; return { busy: null }; },
}));
vi.mock("@/hooks/lean/addons/useAddons", () => ({ useAddons: () => ({ ctx: null, caps: null, error: null, loaded: true }) }));
vi.mock("@/hooks/lean/addons/useMarketLimits", () => ({ useMarketLimits: () => { calls.markets++; return { busy: null, items: [] }; } }));
vi.mock("@/hooks/lean/useLeanFaucet", () => ({ useLeanFaucet: () => ({}) }));

import { useTypedAmount } from "@/hooks/lean/useTypedAmount";
import { LeanAppProvider, useLeanAccount, useLeanMarkets } from "@/components/lean/app/LeanAppProvider";

const seen: unknown[] = [];
function Panel() { const a = useLeanAccount(); const m = useLeanMarkets(); seen.push(a.actions, m); return null; }

describe("LeanAppProvider shared instances", () => {
  it("runs the account and markets hooks once for many panels, and every panel gets the same actions", () => {
    render(<LeanAppProvider><Panel /><Panel /><Panel /></LeanAppProvider>);
    expect(calls.actions).toBe(1);
    expect(calls.data).toBe(1);
    expect(calls.markets).toBe(1);
    expect(seen[0]).toBe(seen[2]);
    expect(seen[2]).toBe(seen[4]);
  });
  it("tells the amount boxes which wallet is connected: what is on screen stays, and each wallet keeps its own", () => {
    const Box = () => { const b = useTypedAmount("deposit"); return <input data-testid="b" value={b.text ?? ""} onChange={(e) => b.type(e.target.value)} />; }, ui = <LeanAppProvider><Box /></LeanAppProvider>, key = (k: string) => ({ toBase58: () => k });
    const r = render(<LeanAppProvider><Box /></LeanAppProvider>), v = () => (screen.getByTestId("b") as HTMLInputElement).value;
    fireEvent.change(screen.getByTestId("b"), { target: { value: "25" } }); w.key = key("one"); r.rerender(ui); expect(v()).toBe("25");
    w.key = key("two"); r.rerender(<LeanAppProvider><Box /></LeanAppProvider>); expect(v()).toBe("25"); fireEvent.change(screen.getByTestId("b"), { target: { value: "7" } }); w.key = key("one"); r.rerender(<LeanAppProvider><Box /></LeanAppProvider>); expect(v()).toBe("25");
  });
});
