// @vitest-environment happy-dom
/** The page asks before a close ends a market for everyone, and only the answer sends `endMarket`. */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";

const cfg = Keypair.generate().publicKey;
const h = vi.hoisted(() => ({ calls: [] as (boolean | undefined)[], me: null as unknown, fail: "ends" as "ends" | "other" }));
h.me = Keypair.generate().publicKey;
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.me, connected: true, signTransaction: async (t: unknown) => t }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<object>()), readMarketItems: async () => [], visibleItems: (x: unknown[]) => x }));
vi.mock("@/lib/engine/addons/views/rc", async (orig) => {
  const real = await orig<typeof import("@/lib/engine/addons/views/rc")>();
  return { ...real, closeRcPositionFlow: async (_: unknown, a: { endMarket?: boolean }) => { h.calls.push(a.endMarket); if (h.fail === "other") throw new Error("no"); if (!a.endMarket) throw new real.EndsMarketError(); return { signature: "sig" }; } };
});
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { EndMarketAsk } from "@/components/lean/EndMarketAsk";

const Page = () => { const m = useMarketLimits({} as never, h.me as PublicKey); return <><button data-testid="close" onClick={() => void m.closePosition(cfg)} /><p data-testid="said">{m.actionError}{m.status}</p><EndMarketAsk m={m} /></>; };
const click = (id: string) => act(async () => { fireEvent.click(screen.getByTestId(id)); await new Promise((r) => setTimeout(r, 30)); });
beforeEach(() => { h.calls = []; h.fail = "ends"; });
afterEach(cleanup);

describe("EndMarketAsk", () => {
  it("shows the question after such a close, and the answer ends it", async () => {
    render(<SWRConfig value={{ provider: () => new Map() }}><Page /></SWRConfig>);
    expect(screen.queryByTestId("lean-end-market")).toBeNull();
    await click("close");
    expect(screen.getByTestId("said").textContent).toMatch(/end the market: trading on it then stops for everyone/);
    await click("lean-end-market");
    expect(h.calls).toEqual([undefined, true]);
    expect(screen.queryByTestId("lean-end-market")).toBeNull();
    expect(screen.getByTestId("said").textContent).toBe("close position: done");
  });
  it("is gone with the next press, and never shown for another refusal", async () => {
    render(<SWRConfig value={{ provider: () => new Map() }}><Page /></SWRConfig>);
    await click("close"); h.fail = "other"; await click("close");
    expect(screen.queryByTestId("lean-end-market")).toBeNull();
  });
});
