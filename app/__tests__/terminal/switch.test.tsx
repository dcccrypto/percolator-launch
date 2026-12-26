// @vitest-environment happy-dom
/** another market without another page (terminal/open-market.ts): the path changes with no load, and an amount typed for one market is not in the box of another */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }) }));
import { marketInPath, openHere, openMarket } from "@/components/lean/app/terminal/open-market";
import { __forgetTypedForTest, useTypedAmount } from "@/hooks/lean/useTypedAmount";

afterEach(() => { cleanup(); __forgetTypedForTest(); vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); });

describe("switching markets", () => {
  it("reads the market of a path", () => {
    expect([marketInPath("/trade/AbC"), marketInPath("/trade/AbC?x=1"), marketInPath("/trade/A%20b"), marketInPath("/trade/%E0%A4%A")]).toEqual(["AbC", "AbC", "A b", "%E0%A4%A"]);
    for (const p of ["/trade", "/trade/", "/markets/AbC", null, undefined]) expect(marketInPath(p)).toBeUndefined();
  });
  it("changes the path by history, once: the page is not loaded anew and the same market adds no step back", () => {
    window.history.replaceState(null, "", "/trade/A");
    const push = vi.spyOn(window.history, "pushState");
    openMarket("B");
    expect([window.location.pathname, push.mock.calls.length]).toEqual(["/trade/B", 1]);
    openMarket("B"); expect(push).toHaveBeenCalledTimes(1);
  });
  it("a plain press of a link stays on the page; with a key held it is the browser's", () => {
    window.history.replaceState(null, "", "/trade/A");
    const then = vi.fn();
    render(<a href="/trade/B" onClick={openHere("B", then)}>B</a>);
    const link = screen.getByText("B");
    let kept = true; const see = (e: Event) => { kept = e.defaultPrevented; e.preventDefault(); };
    document.addEventListener("click", see);
    fireEvent.click(link, { metaKey: true }); expect([kept, window.location.pathname, then.mock.calls.length]).toEqual([false, "/trade/A", 0]);
    fireEvent.click(link); expect([kept, window.location.pathname, then.mock.calls.length]).toEqual([true, "/trade/B", 1]);
    document.removeEventListener("click", see);
  });
  it("on any other page the same link leads to the market: only the trade page can change what it shows by its address", () => {
    window.history.replaceState(null, "", "/analytics");
    render(<a href="/trade/B" onClick={openHere("B")}>from here</a>);
    let kept = true; const see = (e: Event) => { kept = e.defaultPrevented; e.preventDefault(); };
    document.addEventListener("click", see); fireEvent.click(screen.getByText("from here")); document.removeEventListener("click", see);
    expect([kept, window.location.pathname]).toEqual([false, "/analytics"]);
  });
  it("an amount typed for one market is not in the box of another, nor still there on the way back", () => {
    const h = renderHook(({ of }) => useTypedAmount("order", of), { initialProps: { of: "A" } });
    act(() => h.result.current.type("25"));
    h.rerender({ of: "B" }); expect(h.result.current.text).toBeNull();
    h.rerender({ of: "A" }); expect(h.result.current.text).toBeNull();
  });
});
