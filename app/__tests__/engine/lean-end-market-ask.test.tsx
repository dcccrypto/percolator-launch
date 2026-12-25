// @vitest-environment happy-dom
/** The page asks before a close ends a market for everyone, and only the answer sends `endMarket`. */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";

const other = Keypair.generate().publicKey, cfg = Keypair.generate().publicKey;
const h = vi.hoisted(() => ({ calls: [] as (boolean | undefined)[], me: null as unknown, fail: "ends" as "ends" | "other", on: null as unknown }));
h.me = Keypair.generate().publicKey;
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.me, connected: true, signTransaction: async (t: unknown) => t }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<object>()), readMarketItems: async () => [{ address: cfg, label: "SOL", asset: "SOL", riskCfg: cfg }], visibleItems: (x: unknown[]) => x }));
vi.mock("@/lib/engine/addons/views/rc", async (orig) => {
  const real = await orig<typeof import("@/lib/engine/addons/views/rc")>();
  return { ...real, closeRcPositionFlow: async (_: unknown, a: { endMarket?: boolean }) => { h.calls.push(a.endMarket); if (h.fail === "other") throw new Error("no"); if (!a.endMarket) throw new real.EndsMarketError(); return { signature: "sig" }; } };
});
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { EndMarketAsk } from "@/components/lean/EndMarketAsk";

const Page = () => { const m = useMarketLimits({} as never, h.me as PublicKey); return <><button data-testid="close" onClick={() => void m.closePosition(cfg)} /><p data-testid="said">{m.actionError}{m.status}</p><EndMarketAsk m={m} busy={m.busy !== null} on={h.on as PublicKey} /><p data-testid="list"><EndMarketAsk m={m} busy={m.busy !== null} /></p></>; };
const shown = async (ui: React.ReactElement) => { const r = render(ui); await act(async () => { await new Promise((x) => setTimeout(x, 30)); }); return r; }; // the list is there before anybody can press
const click = (id: string) => act(async () => { fireEvent.click(screen.getByTestId(id)); await new Promise((r) => setTimeout(r, 30)); });
beforeEach(() => { h.calls = []; h.fail = "ends"; h.on = cfg; h.me = me; });
const me = h.me, asks = () => screen.queryAllByTestId("lean-end-market").map((x) => x.textContent);
afterEach(cleanup);

describe("EndMarketAsk", () => {
  it("shows the question after such a close, and the answer ends it", async () => {
    await shown(<SWRConfig value={{ provider: () => new Map() }}><Page /></SWRConfig>);
    expect(asks()).toEqual([]);
    await click("close");
    expect(screen.getByTestId("said").textContent).toBe(""); // the question carries its own words
    for (const q of screen.getAllByTestId("lean-end-ask")) expect(q.textContent).toMatch(/end the market: trading on it then stops for everyone, for good/);
    expect(asks()).toEqual(["End SOL-PERP and close", "End SOL-PERP and close"]);
    await act(async () => { fireEvent.click(screen.getAllByTestId("lean-end-market")[0]!); await new Promise((r) => setTimeout(r, 30)); });
    expect(h.calls).toEqual([undefined, true]);
    expect(asks()).toEqual([]);
    expect(screen.getByTestId("said").textContent).toBe("close position: done");
  });
  it("is gone with the next press, and never shown for another refusal", async () => {
    await shown(<SWRConfig value={{ provider: () => new Map() }}><Page /></SWRConfig>);
    await click("close"); h.fail = "other"; await click("close");
    expect(asks()).toEqual([]);
  });
  it("is not shown on the page of another market, nor to another wallet", async () => {
    const ui = () => <SWRConfig value={{ provider: () => new Map() }}><Page /></SWRConfig>;
    const r = await shown(ui()); await click("close");
    h.on = other; r.rerender(ui()); expect(asks()).toEqual(["End SOL-PERP and close"]); // the list names it
    h.on = cfg; h.me = Keypair.generate().publicKey; r.rerender(ui()); expect(asks()).toEqual([]);
  });
});
