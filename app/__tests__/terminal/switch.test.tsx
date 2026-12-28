// @vitest-environment happy-dom
/** another market without another page (terminal/open-market.ts): the path changes with no load, and an amount typed for one market is not in the box of another */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
const me = vi.hoisted(() => ({ is: null as null | { toBase58: () => string } }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me.is }) }));
import { marketInPath, openHere, openMarket } from "@/components/lean/app/terminal/open-market";
import { useAim } from "@/components/lean/addons/seat-ticket/aim";
import { heldIn, holdsHere, setHeld } from "@/components/lean/shell/held";
import { useSide } from "@/components/lean/app/trade/side";
import { __forgetTypedForTest, noteHeld, carryTyped, useCarry, useChoice, useTypedAmount } from "@/hooks/lean/useTypedAmount";

afterEach(() => { cleanup(); __forgetTypedForTest(); me.is = null; vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); });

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
  const at = (box: string, of: string) => renderHook(({ of }) => useTypedAmount(box, of), { initialProps: { of } });
  it("a size to close, counted in one market's token, is not in the box of another, nor still there on the way back", () => {
    const h = at("order", "A");
    act(() => h.result.current.type("25"));
    act(() => carryTyped("A", "B")); h.rerender({ of: "B" }); expect(h.result.current.text).toBeNull();
    h.rerender({ of: "A" }); expect(h.result.current.text).toBeNull();
  });
  it("the dollars for an order go along, moved and not copied", () => {
    const h = at("seat-first", "A");
    act(() => h.result.current.type("25"));
    act(() => carryTyped("A", "B")); expect(h.result.current.text).toBeNull();
    h.rerender({ of: "B" }); expect(h.result.current.text).toBe("25");
    act(() => carryTyped("B", "A")); h.rerender({ of: "A" }); expect(h.result.current.text).toBe("25");
  });
  it("the side goes along, unless one was chosen there", () => {
    const a = renderHook(() => useChoice("order", "A", "long")), b = renderHook(() => useChoice("order", "B", "long")), c = renderHook(() => useChoice("order", "C", "long"));
    act(() => a.result.current[1]("short")); act(() => carryTyped("A", "B")); expect(b.result.current[0]).toBe("short");
    act(() => c.result.current[1]("long")); act(() => carryTyped("B", "C")); expect(c.result.current[0]).toBe("long");
  });
  it("nothing goes along from or to a market with a position: there Short may mean to sell a long, and the next market would open one", () => {
    const go = (from: boolean | null, to: boolean | null, later?: boolean[]) => {
      __forgetTypedForTest(); const a = renderHook(() => useChoice("order", "A", "long")), b = renderHook(() => useChoice("order", "B", "long")), sum = renderHook(() => useTypedAmount("seat-first", "B")), typed = renderHook(() => useTypedAmount("seat-first", "A"));
      const page = renderHook(({ id, holds }: { id: string | null; holds: boolean | null }) => useCarry(id, holds), { initialProps: { id: null as string | null, holds: false as boolean | null } }); page.rerender({ id: "A", holds: from });
      act(() => { a.result.current[1]("short"); typed.result.current.type("25"); }); for (const holds of later ?? []) page.rerender({ id: "A", holds });
      act(() => page.rerender({ id: "B", holds: to })); const got = [b.result.current[0], sum.result.current.text]; [a, b, sum, typed, page].forEach((h) => h.unmount()); return got;
    };
    expect(go(false, false)).toEqual(["short", "25"]);
    expect(go(true, false)).toEqual(["long", null]); expect(go(false, true)).toEqual(["long", null]);
    expect(go(null, false)).toEqual(["long", null]); expect(go(false, null)).toEqual(["long", null]); // not known
    expect(go(null, false, [false])).toEqual(["short", "25"]); // known by now
    expect(go(false, false, [true])).toEqual(["long", null]); // the order filled while the page stood here
    expect(go(true, false, [false])).toEqual(["long", null]); // the long was sold here: "Short" was the word for that
  });
  it("a long was sold here, the trade page was left and opened again: Short still means that sale and does not go along", () => {
    const side = (of: string) => renderHook(() => useChoice("order", of, "long")), a = side("A"), b = side("B"), page = (holds: boolean) => renderHook(({ id }: { id: string }) => useCarry(id, holds), { initialProps: { id: "A" } });
    const first = page(true); act(() => a.result.current[1]("short")); first.unmount(); const next = page(false); act(() => next.rerender({ id: "B" })); expect(b.result.current[0]).toBe("long");
  });
  it("a long that another page showed and closed counts too", () => {
    const a = renderHook(() => useChoice("order", "A", "long")), b = renderHook(() => useChoice("order", "B", "long")); act(() => a.result.current[1]("short")); noteHeld(["A"]);
    const page = renderHook(({ id }: { id: string }) => useCarry(id, false), { initialProps: { id: "A" } }); act(() => page.rerender({ id: "B" })); expect(b.result.current[0]).toBe("long");
  });
  it("Short pressed on the first picture is the choice of that market and of no other, unless it goes along with its dollars", () => {
    const boot = (side?: string) => { (window as unknown as { __LEAN_BOOT__?: unknown }).__LEAN_BOOT__ = side ? { side, sideAt: "/trade/A" } : undefined; }, page = (holds: boolean) => renderHook(({ id }: { id: string | null }) => { useCarry(id, holds); return useSide(id, `/trade/${id ?? "A"}`)[0]; }, { initialProps: { id: null as string | null } });
    try {
      boot("short"); const p = page(true); expect(p.result.current).toBe("short"); p.rerender({ id: "A" }); expect(p.result.current).toBe("short"); p.rerender({ id: "B" }); expect(p.result.current).toBe("long"); p.unmount();
      __forgetTypedForTest(); boot("short"); const q = page(false); q.rerender({ id: "A" }); const typed = renderHook(() => useTypedAmount("seat-first", "A")); act(() => typed.result.current.type("25")); typed.unmount(); q.rerender({ id: "B" }); expect([q.result.current, renderHook(() => useTypedAmount("seat-first", "B")).result.current.text]).toEqual(["short", "25"]);
    } finally { boot(); }
  });
  it("Short pressed on the first picture while the market is known already: taken over there, ended by an own choice, and never put on the next market", () => {
    const boot = (side?: string) => { (window as unknown as { __LEAN_BOOT__?: unknown }).__LEAN_BOOT__ = { side, sideAt: "/trade/A" }; }, open = (holds: boolean) => { __forgetTypedForTest(); boot(); const h = renderHook(({ id }: { id: string }) => { useCarry(id, holds); return { side: useSide(id, `/trade/${id}`), money: useTypedAmount("seat-first", id) }; }, { initialProps: { id: "A" } }); boot("short"); return h; };
    try {
      let h = open(false); h.rerender({ id: "A" }); expect(h.result.current.side[0]).toBe("short"); act(() => { h.result.current.side[1]("long"); h.result.current.money.type("25"); }); h.rerender({ id: "B" }); expect([h.result.current.side[0], h.result.current.money.text]).toEqual(["long", "25"]); h.unmount();
      h = open(false); act(() => { h.result.current.side[1]("long"); h.result.current.money.type("25"); }); h.rerender({ id: "B" }); expect([h.result.current.side[0], h.result.current.money.text]).toEqual(["long", "25"]); h.unmount(); // no drawing between the two presses
      h = open(false); h.rerender({ id: "B" }); expect(h.result.current.side[0]).toBe("long"); h.rerender({ id: "A" }); expect(h.result.current.side[0]).toBe("long"); h.unmount(); // straight on before the page drew A again: it stays behind
      h = open(true); h.rerender({ id: "A" }); expect(h.result.current.side[0]).toBe("short"); h.rerender({ id: "B" }); expect(h.result.current.side[0]).toBe("long"); h.unmount(); // it meant: sell my long
    } finally { boot(); }
  });
  it("where this wallet has a box of its own left from a press nothing goes: it would hide the dollars, and another wallet would find them", async () => {
    // pressed in B, on to A while it is out, another wallet, and it lands: the box stays W1's
    const wallet = (n: string) => ({ toBase58: () => n }), box = (of: string) => renderHook(() => useTypedAmount("seat-first", of)); me.is = wallet("W1"); let b = box("B"), done!: (o: "landed") => void; act(() => b.result.current.type("7")); act(() => { done = b.result.current.sending(); }); b.unmount();
    const a = box("A"); me.is = wallet("W2"); a.rerender(); act(() => done("landed")); await act(async () => { await new Promise((r) => setTimeout(r, 1_000)); }); me.is = wallet("W1"); a.rerender();
    act(() => a.result.current.type("25")); act(() => carryTyped("A", "B")); expect(a.result.current.text).toBe("25"); a.unmount();
    me.is = wallet("W2"); b = box("B"); expect(b.result.current.text).toBeNull();
  });
  it("the trade page remembers for the next load whether anything is held, and says nothing while the list does not", () => {
    expect([heldIn([{}, { position: {} }], true), heldIn([{}, { position: null }], true), heldIn([{}, { walletUnknown: true }], true), heldIn(undefined, true), heldIn([{}], false), heldIn([{}], true, true), heldIn([{ position: {} }], true, true)]).toEqual([true, false, null, null, null, null, true]);
  });
  it("what the wallet holds is not known while it connects, or while a position is remembered and no wallet has come yet", () => {
    const me = {}; expect([holdsHere({}, {}), holdsHere({}, { connecting: true }), holdsHere({ walletUnknown: true }, { publicKey: me }), holdsHere({}, { publicKey: me }), holdsHere({ position: {} }, { connecting: true })]).toEqual([false, null, null, false, true]);
    expect([holdsHere({}, {}, true), holdsHere({}, { publicKey: me }, true)]).toEqual([null, false]); // signed in, and the wallet is not back yet (locked, slow)
    setHeld(true); expect([holdsHere({}, {}), holdsHere({}, { publicKey: me })]).toEqual([null, false]); setHeld(false); expect(holdsHere({}, {})).toBe(false);
  });
  it("dollars never go without their side: one left over in the other market gives way, also to a side nobody chose", () => {
    const side = (of: string) => renderHook(() => useChoice("order", of, "long")), a = side("A"), b = side("B"), sum = renderHook(() => useTypedAmount("seat-first", "B"));
    act(() => b.result.current[1]("short")); const typed = renderHook(() => useTypedAmount("seat-first", "A")); act(() => typed.result.current.type("25"));
    expect(a.result.current[0]).toBe("long"); act(() => carryTyped("A", "B")); expect([b.result.current[0], sum.result.current.text]).toEqual(["long", "25"]);
  });
  it("while a press of the other market's box is out nothing goes there, neither dollars nor side", () => {
    const b = renderHook(() => useTypedAmount("order", "B")), bs = renderHook(() => useChoice("order", "B", "long")), a = renderHook(() => useTypedAmount("seat-first", "A")), as = renderHook(() => useChoice("order", "A", "long"));
    act(() => { bs.result.current[1]("short"); b.result.current.type("3"); }); act(() => { b.result.current.sending(); }); act(() => { as.result.current[1]("long"); a.result.current.type("25"); });
    act(() => carryTyped("A", "B")); expect(a.result.current.text).toBe("25"); expect(bs.result.current[0]).toBe("short"); expect(renderHook(() => useTypedAmount("seat-first", "B")).result.current.text).toBeNull();
  });
  it("the press guard takes the same dollars in another market for a new order: a finger that went down before the change orders nothing, a new press does", () => {
    const sent: string[] = [];
    const Box = ({ of }: { of: string }) => {
      useCarry(of, false); const money = useTypedAmount("seat-first", of), [side, setSide] = useChoice<"long" | "short">("order", of, "long"), q = BigInt(money.text ?? 0);
      const aim = useAim(q > 0n ? { kind: "open", at: of, buys: side === "long", q, turns: 0n, opens: q, pays: q } : null, `${side} ${money.text}`);
      return <><button onClick={() => { setSide("short"); money.type("25"); }}>fill</button><button onPointerDown={(e) => aim.down(e.currentTarget)} onClick={() => { if (aim.may()) sent.push(`${side} ${money.text} ${of}`); }}>send</button></>;
    };
    const page = render(<Box of="A" />), send = screen.getByText("send"); fireEvent.click(screen.getByText("fill"));
    fireEvent.pointerDown(send); page.rerender(<Box of="B" />); fireEvent.click(send); expect(sent).toEqual([]);
    fireEvent.pointerDown(send); fireEvent.click(send); expect(sent).toEqual(["short 25 B"]);
  });
  it("an amount whose press is out, unclear or just landed stays where it is", () => {
    for (const end of [null, "unknown", "landed"] as const) {
      __forgetTypedForTest();
      const a = renderHook(() => useTypedAmount("seat-first", "A", true)), b = renderHook(() => useTypedAmount("seat-first", "Z", true)); let done!: (o: "unknown" | "landed") => void;
      act(() => a.result.current.type("25")); act(() => { done = a.result.current.sending(); }); if (end) act(() => done(end));
      act(() => carryTyped("A", "Z")); expect(b.result.current.text).toBeNull(); a.unmount(); b.unmount();
    }
  });
  it("an amount typed for the other market is not written over; nothing typed takes nothing along", () => {
    const a = renderHook(() => useTypedAmount("seat-first", "A")); act(() => a.result.current.type("25"));
    a.unmount(); const b = renderHook(() => useTypedAmount("seat-first", "B")); act(() => b.result.current.type("7"));
    act(() => carryTyped("A", "B")); expect(b.result.current.text).toBe("7");
    act(() => carryTyped("D", "E")); const e = renderHook(() => useTypedAmount("seat-first", "E")); expect(e.result.current.text).toBeNull();
  });
});
