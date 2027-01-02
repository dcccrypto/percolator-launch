// @vitest-environment happy-dom
/** one press, one toast (terminal/order-toast.ts): it goes from step to step, and says that no money moved only where the desk's words say that nothing happened */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { moneyMoved, useOrderToast } from "@/components/lean/app/terminal/order-toast";
import { Toaster, __clearToastsForTest, orderToast } from "@/components/lean/kit/toast";
import { ASKED, whyNot } from "@/lib/engine/addons/seat/words";
import type { SeatDesk, SeatStatus } from "@/hooks/lean/addons/useSeat";

afterEach(() => { cleanup(); act(() => __clearToastsForTest()); });

describe("moneyMoved", () => {
  const of = (text: string, unsure?: true) => moneyMoved({ text, unsure });
  it("no, where the desk says nothing happened", () => {
    for (const t of ["Nothing was sent. Try again.", "Your position is unchanged.", "You rejected the request.", "The order was refused.", "Not enough SOL for the network fee: you have 0.0000, this needs about 0.0128. Get free test SOL on the Faucet page.", "Not enough USDC for this amount."]) expect(of(t)).toBe(false);
  });
  it("no, whatever word the wallet has for a cancelled press, through the desk's own words, also with what the desk adds", () => {
    for (const m of ["Cancelled", "Canceled.", "Transaction cancelled", "User rejected the request.", "The user rejected the request", "User denied account access"]) {
      const text = whyNot(new Error(m)); expect(of(text), `${m}: ${text}`).toBe(false); expect(text).toMatch(/in your wallet/);
      expect(of(`${text} The money waits for you here: press Send to wallet.`), m).toBe(false);
    }
    expect(of(`Your deposit is in. ${whyNot(new Error("Cancelled"))}`)).toBe(true); // the order after a deposit
  });
  it("yes, where the desk says money is in or a part is closed", () => {
    expect(of("Your deposit is in, the order was refused.")).toBe(true);
    expect(of("Part of your position is closed.")).toBe(true);
  });
  it("not known otherwise: an unclear answer is never called no money moved", () => {
    expect(of("Nothing was sent.", true)).toBeNull();
    expect(of("The answer got lost. Nothing is shown yet.")).toBeNull();
    expect(of("It may have been filled; nothing is known.")).toBeNull();
    expect(of("Something went wrong.")).toBeNull();
  });
});

const Page = ({ d }: { d: SeatDesk }) => { useOrderToast(d, "RAY", () => "Long RAY · $139"); return <Toaster />; };
const desk = (busy: string | null, status: object | null = null, mayTrade = false) => ({ busy, status: status as SeatStatus | null, mayTrade }) as unknown as SeatDesk;
const toasts = () => screen.queryAllByTestId("order-toast"), one = () => { expect(toasts()).toHaveLength(1); return toasts()[0]!; };
const now = () => [one().getAttribute("data-stage"), one().textContent];

describe("useOrderToast", () => {
  it("one toast through sign, sent and done", () => {
    const r = render(<Page d={desk(null)} />); expect(toasts()).toHaveLength(0);
    r.rerender(<Page d={desk("buy")} />);
    expect(now()[0]).toBe("sign"); expect(now()[1]).toContain("Long RAY · $139"); expect(now()[1]).toContain("Preparing…"); expect(now()[1]).not.toMatch(/wallet/i); // the wallet has not been asked yet
    r.rerender(<Page d={desk("buy", { tone: "busy", text: "Waiting for your wallet…" })} />); expect(now()[0]).toBe("sign"); expect(now()[1]).toContain("Waiting for your wallet…");
    r.rerender(<Page d={desk("buy", { tone: "busy", stage: "sent", text: "Sending" })} />);
    expect(now()[0]).toBe("sent");
    r.rerender(<Page d={desk(null, { tone: "good", text: "Filled at $1.42.", ms: 1300 })} />);
    expect(now()[0]).toBe("done"); expect(now()[1]).toContain("Filled at $1.42. In 1.3 s."); expect(now()[1]).toContain("Long RAY · $139");
  });
  it("the chain's word after the button is free again goes into the same toast, and the next press opens its own", () => {
    const r = render(<Page d={desk(null, null, true)} />); r.rerender(<Page d={desk("buy", null, true)} />);
    r.rerender(<Page d={desk("buy", { tone: "busy", stage: "filled", text: "A price server says it filled." }, true)} />);
    r.rerender(<Page d={desk(null, { tone: "busy", stage: "filled", text: "A price server says it filled." }, true)} />);
    r.rerender(<Page d={desk(null, { tone: "good", text: "Long 595 RAY at $0.068", ms: 600 }, true)} />);
    expect(now()[1]).toContain("Long RAY · $139"); expect(now()[1]).toContain("Long 595 RAY at $0.068. In 0.6 s.");
    // the desk says it again when the press is over: a new object with the same words
    r.rerender(<Page d={desk(null, { tone: "good", text: "Long 595 RAY at $0.068", ms: 600 }, true)} />); expect(toasts()).toHaveLength(1);
    r.rerender(<Page d={desk("close", null, true)} />); expect(toasts()).toHaveLength(2);
  });
  it("a close that is asked for ends in the toast of its press", () => {
    const r = render(<Page d={desk(null)} />); r.rerender(<Page d={desk("ask")} />);
    r.rerender(<Page d={desk(null, { tone: "good", text: "Your close is asked.", was: 5n })} />);
    expect(now()[0]).toBe("sent"); expect(now()[1]).toContain("Your close is asked."); // asked is not filled
    r.rerender(<Page d={desk(null)} />); expect(now()[0]).toBe("sent"); // the chain shows the ask: the desk is quiet until it ends
    r.rerender(<Page d={desk(null, { tone: "good", text: "Closed." })} />);
    expect(now()[1]).toContain("Close with your wallet · RAY"); expect(now()[1]).toContain("Closed."); expect(now()[0]).toBe("done");
  });
  it("the chain shows the ask before the page has said that it was asked: the end still bears the name of its press", () => {
    const r = render(<Page d={desk(null)} />); r.rerender(<Page d={desk("ask")} />); r.rerender(<Page d={desk(null)} />); r.rerender(<Page d={desk(null, { tone: "good", text: "Closed." })} />);
    const last = toasts().at(-1)!.textContent ?? ""; expect(last).toContain("Close with your wallet · RAY"); expect(last).not.toContain("Your order");
  });
  it("the long words about an asked close stand beside the close: the toast has one line", () => {
    const r = render(<Page d={desk(null)} />); r.rerender(<Page d={desk("ask")} />); r.rerender(<Page d={desk(null, { tone: "good", text: ASKED, was: 5n })} />);
    expect(now()[1]).toContain("Asked. It fills at the next price, usually in 10 to 20 seconds."); expect(now()[1]).not.toContain("goes in parts");
  });
  it("a browser that may trade signs nothing: its order is prepared, and sent once the desk says so", () => {
    const r = render(<Page d={desk(null, null, true)} />); r.rerender(<Page d={desk("buy", null, true)} />);
    expect(now()[0]).toBe("sign"); expect(now()[1]).toContain("Preparing…"); expect(now()[1]).not.toMatch(/wallet|sent/i);
    r.rerender(<Page d={desk("buy", { tone: "busy", stage: "sent", text: "Sent to the price servers" }, true)} />); expect(now()[0]).toBe("sent");
  });
  it.each([
    ["Nothing was sent. Try again.", undefined, "No money moved."],
    ["The market did not accept one of the numbers. No money moved. Check the amount and try again.", undefined, "No money moved."],
    ["This device may no longer trade. Nothing happened. Sign once with your wallet.", undefined, "No money moved."],
    ["This may still land. Nothing happened yet.", undefined, "It may still go through."],
    ["Your deposit is in, the order was refused.", undefined, "Money moved. Look at what you have in this market."],
    ["The answer got lost. Look before you press again.", true, "It may still go through."],
    ["Something went wrong.", undefined, "It may still go through."],
  ])("a failure: %s", (text, unsure, says) => {
    const r = render(<Page d={desk(null)} />); r.rerender(<Page d={desk("buy")} />);
    r.rerender(<Page d={desk(null, { tone: "bad", text, unsure })} />);
    expect(now()[0]).toBe("failed"); expect(now()[1]).toContain(says);
    if (says !== "No money moved.") expect(now()[1]).not.toContain("No money moved");
  });
  it("a wallet window that was shut without a word takes its toast with it", () => {
    const r = render(<Page d={desk(null)} />); r.rerender(<Page d={desk("deposit")} />); expect(one().textContent).toContain("Add money · RAY");
    r.rerender(<Page d={desk(null)} />); expect(toasts()).toHaveLength(0);
  });
  it.each([["You declined in your wallet.", 1], ["The answer got lost. Look before you press again.", 2]])("the next press: %s", (text, left) => {
    // ux-eyes2-1226, 26 Dec: declined once, pressed again and approved; "No money moved." then stood over the open position for minutes
    const r = render(<Page d={desk(null)} />); r.rerender(<Page d={desk("buy")} />); r.rerender(<Page d={desk(null, { tone: "bad", text })} />); expect(toasts()).toHaveLength(1);
    r.rerender(<Page d={desk("buy")} />); expect(toasts()).toHaveLength(left); expect(screen.queryByText(/No money moved/)).toBeNull(); expect(toasts().at(-1)!.getAttribute("data-stage")).toBe("sign");
  });
  it("a server's unconfirmed 'filled' stays in sent (not green done) and a failure after it stays sticky past 6 s", () => {
    vi.useFakeTimers();
    try {
      const r = render(<Page d={desk(null, null, true)} />); r.rerender(<Page d={desk("buy", null, true)} />);
      r.rerender(<Page d={desk("buy", { tone: "busy", stage: "filled", text: "A price server says it filled." }, true)} />);
      expect(now()[0]).toBe("sent"); expect(now()[1]).toContain("A price server says it filled.");
      act(() => { vi.advanceTimersByTime(3_000); });
      r.rerender(<Page d={desk(null, { tone: "bad", text: "Nothing happened: no price server filled the order in time. Try again." }, true)} />);
      expect(now()[0]).toBe("failed");
      act(() => { vi.advanceTimersByTime(10_000); });
      expect(toasts()).toHaveLength(1); expect(now()[0]).toBe("failed");
    } finally { vi.useRealTimers(); }
  });
  it("a toast that moves from done to failed clears its 6 s auto-dismiss timer", () => {
    vi.useFakeTimers();
    try {
      render(<Toaster />);
      let t!: ReturnType<typeof orderToast>;
      act(() => { t = orderToast("Long RAY"); t.done("Filled"); });
      act(() => { vi.advanceTimersByTime(3_000); t.fail("Chain disagreed.", { moved: null }); });
      act(() => { vi.advanceTimersByTime(10_000); });
      expect(toasts()).toHaveLength(1); expect(now()[0]).toBe("failed");
    } finally { vi.useRealTimers(); }
  });
});

describe("a line about a press that was not made", () => {
  const line = () => toasts().map((x) => x.textContent ?? "").filter((x) => x.includes("No order was sent."));
  const after = () => {
    const r = render(<Page d={desk(null)} />); r.rerender(<Page d={desk("close")} />); r.rerender(<Page d={desk(null, { tone: "good", text: "Closed." })} />);
    r.rerender(<Page d={desk(null, { tone: "bad", text: "No order was sent.", moved: false, aside: "buy" })} />);
    return r;
  };
  it("stands beside the finished toast, which stays as it was, and goes with the next press", () => {
    const r = after(), all = toasts().map((x) => x.textContent ?? ""); expect(all).toHaveLength(2); expect(all[0]).toContain("Closed."); expect(line()).toEqual([expect.stringContaining("Long RAY · $139")]); expect(line()[0]).not.toMatch(/money moved/i);
    r.rerender(<Page d={desk("buy")} />); expect(line()).toEqual([]);
  });
  it("goes when another market comes to the screen", () => {
    const r = after(); expect(line()).toHaveLength(1);
    r.rerender(<Page d={{ ...desk(null), of: "wallet/another/1" }} />); expect(line()).toEqual([]);
  });
});
