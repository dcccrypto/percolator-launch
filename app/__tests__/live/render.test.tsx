import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Profiler, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import type { LiveState } from "@/lib/live/client";

// a hand-driven client behind the real hook and the real leaf components
const subs = new Map<string, Set<() => void>>(); const snaps = new Map<string, LiveState>();
vi.mock("@/lib/live/client", async () => {
  const real = await vi.importActual<typeof import("@/lib/live/client")>("@/lib/live/client");
  return { ...real, getLiveClient: () => ({ subscribe: (k: string, cb: () => void) => { (subs.get(k) ?? subs.set(k, new Set()).get(k)!).add(cb); return () => subs.get(k)!.delete(cb); }, getSnapshot: (k: string) => snaps.get(k) ?? real.OFF_STATE, poke: () => {} }) };
});
const { LiveMarkText, LiveNote, LivePx } = await import("@/components/lean/app/trade/LiveMark");
const push = (k: string, s: LiveState) => { snaps.set(k, s); subs.get(k)?.forEach((cb) => cb()); };
const mkt = { address: new PublicKey("11111111111111111111111111111111"), label: "BTC", markPrice: 100_000_000n, asset: "BTC" } as never;
const live = (price: number): LiveState => ({ status: "live", price, ageSec: null, src: "coinbase" });

describe("a live tick re-renders the price leaf, not the page", () => {
  it("50 ticks: the parent rendered once, the leaf text follows, a sibling is untouched", async () => {
    let parent = 0, sibling = 0;
    function Page() { parent++; const [n] = useState(0); return <div>{n}<Profiler id="sib" onRender={() => { sibling++; }}><span>static</span></Profiler><LiveMarkText it={mkt} /></div>; }
    render(<Page />);
    expect(screen.getByTestId("lean-mark").textContent).toBe("$100.00"); // no stream: the chain's mark, as before
    const p0 = parent, s0 = sibling;
    for (let i = 0; i < 50; i++) await act(async () => push("BTC", live(100.1 + i * 0.01)));
    expect(screen.getByTestId("lean-mark").textContent).toBe("$100.5900"); expect(screen.getByTestId("lean-mark").getAttribute("data-live")).toBe("live");
    expect(parent).toBe(p0); expect(sibling).toBe(s0);
  });
  it("paused: grey, the chain's mark, and the words with the age; live apart from the mark: both numbers", async () => {
    render(<><LiveMarkText it={mkt} /><LiveNote it={mkt} /><LivePx it={mkt} /></>);
    await act(async () => push("BTC", live(100.5)));
    expect(screen.getByTestId("lean-live-note").textContent).toBe("live 100.500, trades at 100.000"); // 50 bps apart
    await act(async () => push("BTC", { status: "stale", price: 100.5, ageSec: 3, src: "coinbase" }));
    expect(screen.getByTestId("lean-mark").textContent).toBe("$100.00"); expect(screen.getByTestId("lean-mark").getAttribute("data-live")).toBe("stale");
    expect(screen.getByTestId("lean-live-note").textContent).toBe("live paused 3s, trades at 100.000");
  });
  it("the headline price says what the mark is for: liquidations are checked at it, whatever the stream does", async () => {
    const own = { ...(mkt as object), asset: "ETH" } as never; render(<LiveMarkText it={own} />); const title = () => screen.getByTestId("lean-mark").title;
    expect(title()).toBe("Mark price: what liquidations are checked at");
    await act(async () => push("ETH", live(100.5))); expect(title()).toBe("Live price from the exchange. Profit is shown at it; liquidations are checked at the mark (see Mark)");
    await act(async () => push("ETH", { status: "stale", price: 100.5, ageSec: 3, src: "coinbase" })); expect(title()).toBe("The live price is paused; this is the mark: what liquidations are checked at");
  });
  it("a list row for a token market asks for nothing (majors only), and a closed menu asks for nothing", async () => {
    subs.clear();
    const token = { ...(mkt as object), asset: null, mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" } as never;
    render(<><LivePx it={token} /><LivePx it={mkt} active={false} /></>);
    expect([...subs.values()].every((s) => s.size === 0)).toBe(true);
  });
});
