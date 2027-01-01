// @vitest-environment happy-dom
/**
 * The order box of a market with price servers: what one press sends, what the page says before the press, and that the boxes keep what was typed (the ONE rule of useTypedAmount.ts).
 * The desk (hooks/lean/addons/useSeat) is a stand-in here; the desk itself is tested against real programs in token-launch-local.it.test.ts and in the browser run.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
const way = vi.hoisted(() => ({ is: null as unknown }));
vi.mock("@/lib/engine/addons/seat/way-out", async (o) => { const x = await o<{ waysHere: (...a: unknown[]) => unknown }>(); return { ...x, waysHere: (...a: unknown[]) => way.is ?? x.waysHere(...a) }; });
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { __forgetTypedForTest, type Outcome, type Settle } from "@/hooks/lean/useTypedAmount";
import { SeatClose, SeatMoney, SeatTicket } from "@/components/lean/addons/SeatTicket";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { APART, ASKED, CONSENT, FORCED, FORCED_ALL, NO_CAP, SERVERS_AWAY } from "@/lib/engine/addons/seat/words";
import { openQty } from "@/lib/engine/addons/seat/cost";
import { fixtureLimits } from "./limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, me = k(), at = k(), P = fixtureLimits.market.markPrice;
const item = (o: object = {}) => ({ address: at, label: "NEET", asset: "NEET", markPrice: P, limitsInput: fixtureLimits, limits: { spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, riskCfg: k(), position: null, status: 0,
  funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
type Sent = { w: Parameters<SeatDesk["trade"]>[0]; first?: Parameters<SeatDesk["trade"]>[1]; done?: Settle };
let sent: Sent[], money: { what: string; amount?: bigint; done?: Settle }[], closed: unknown[][];
const seat = (o: { side?: "long" | "short"; size?: bigint; asked?: boolean } = {}) => ({ address: at, seat: { asked: !!o.asked, askTime: BigInt(Math.floor(Date.now() / 1000)), askSlot: 990n, ownSlot: 990n, askQty: 1n << 63n, keys: [], portfolio: at }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: o.size ? [{ side: o.side ?? "long", size: o.size, notional: (o.size * P) / U, pnl: 0n }] : [] } });
const desk = (o: object = {}) => ({ view: seat(), readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null,
  trade: async (w: Sent["w"], first: Sent["first"], done: Settle) => { sent.push({ w, first, done }); return true; }, enter: async (amount: bigint, _: boolean, done: Settle) => { money.push({ what: "in", amount, done }); return true; }, leave: async (amount: bigint | undefined, done: Settle) => { money.push({ what: "out", amount, done }); return true; },
  close: async (...a: unknown[]) => { closed.push(a); return true; }, askClose: async () => { closed.push(["ask"]); return true; }, removeKey: async () => true, settleClose: async () => true, dropClose: async () => true, clear: async () => { closed.push(["clear"]); return true; }, ...o }) as unknown as SeatDesk;
const show = (d: SeatDesk, it0 = item(), buys = true) => render(<SeatTicket it={it0} d={d} buys={buys} setBuys={() => {}} />);
const box = (id: string) => screen.getByTestId(id) as HTMLInputElement, btn = (id: string) => screen.getByTestId(id) as HTMLButtonElement, type = (id: string, value: string) => fireEvent.change(box(id), { target: { value } });
const end = async (s: Settle | undefined, o: Outcome) => { await act(async () => { s!(o); }); };
beforeEach(() => { sent = []; money = []; closed = []; acc.wallet = me; acc.tokenBalance = 5_000n * U; });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

describe("one press", () => {
  it("nothing is chosen for you: the amount starts empty and the button is off; dollars go out as contracts with a price limit", () => {
    show(desk()); expect(box("seat-money").value).toBe(""); expect(screen.queryByTestId("seat-size-input")).toBeNull(); expect(btn("seat-submit").disabled).toBe(true); expect(btn("seat-submit").textContent).toBe("Enter an amount"); expect(screen.queryByTestId("seat-consent")).toBeNull();
    type("seat-money", "100"); expect(btn("seat-submit").disabled).toBe(false); fireEvent.click(btn("seat-submit"));
    expect(sent[0]!.w).toMatchObject({ buys: true, reduceOnly: false }); expect(sent[0]!.w.qty).toBeLessThan((100n * U * U) / P); expect(sent[0]!.w.qty).toBeGreaterThan((97n * U * U) / P); expect(sent[0]!.w.worst).toBeGreaterThan(P); expect(sent[0]!.w.worst).toBeLessThan((P * 105n) / 100n); expect(sent[0]!.first).toBeUndefined();
  });
  it("the first trade brings its money and says what is allowed; not more than the wallet has", () => {
    show(desk({ view: null, mayTrade: false })); expect(box("seat-money").value).toBe(""); type("seat-money", "200"); expect(btn("seat-submit").textContent).toMatch(/^Buy \$19\d\.\d\d NEET$/); expect(screen.getByTestId("seat-pays").textContent).toBe("$200.00"); expect(screen.getByTestId("seat-consent").textContent).toBe(CONSENT); expect(screen.getByTestId("seat-more").contains(screen.getByTestId("seat-consent"))).toBe(true); expect(CONSENT).toMatch(/never take money out/);
    type("seat-money", "6000"); expect(btn("seat-submit").disabled).toBe(true); expect(screen.getByTestId("seat-money-short")).toBeTruthy(); type("seat-money", "200"); fireEvent.click(btn("seat-submit")); expect(sent[0]!.first!.amount).toBe(200n * U);
  });
  it("a visitor, whose seat is not known (undefined, not null), can type an amount and read what it would be", () => {
    acc.wallet = null; acc.tokenBalance = null; show(desk({ view: undefined, mayTrade: false, knows: false })); type("seat-money", "100"); expect(box("seat-money").value).toBe("100"); expect(screen.getByTestId("seat-size").textContent).toMatch(/^\$9\d\.\d\d/); expect(sent).toEqual([]);
  });
  it("until this browser has looked for its key nobody is asked to allow anything, and nothing is sent", () => {
    show(desk({ mayTrade: false, knows: false })); type("seat-money", "50"); expect(screen.queryByTestId("seat-consent")).toBeNull(); expect(btn("seat-submit").textContent).toMatch(/^Buy \$\d+\.\d\d NEET/); expect(btn("seat-submit").disabled).toBe(true); fireEvent.click(btn("seat-submit")); expect(sent).toEqual([]);
    cleanup(); __forgetTypedForTest(); show(desk({ mayTrade: false })); expect(screen.getByTestId("seat-consent")).toBeTruthy(); type("seat-money", "50"); expect(btn("seat-submit").textContent).toMatch(/^Buy \$\d+\.\d\d NEET/); fireEvent.click(btn("seat-submit")); expect(sent[0]!.first).toEqual({ amount: 0n, of: 500n * U /* all that waits here, which the page counted */ });
  });
  it("beside a pay-out after a close: an order may be pressed only while the desk says that the pay-out gives way", () => {
    show(desk({ busy: "withdraw", outWaits: true, status: { tone: "busy", text: "Closed. The network is still confirming what went to your wallet before…" } })); type("seat-money", "100"); expect(btn("seat-submit").disabled).toBe(true); fireEvent.click(btn("seat-submit")); expect(sent).toHaveLength(0); cleanup(); __forgetTypedForTest();
    show(desk({ busy: "withdraw", yields: true })); type("seat-money", "100"); expect(btn("seat-submit").disabled).toBe(false); fireEvent.click(btn("seat-submit")); expect(sent).toHaveLength(1);
  });
});

describe("Close while an order waits for the answer about its market", () => {
  it("is grey, and why is written under it", () => {
    const view = seat({ side: "long", size: 10n * U });
    show(desk({ view, busy: "buy" })); expect(screen.queryByTestId("seat-dating")).toBeNull(); cleanup(); __forgetTypedForTest();
    show(desk({ view, busy: "buy", dating: true })); expect(screen.getByTestId("seat-dating").textContent).toBe("Checking that this market is still open before your order goes. Close can be pressed after it.");
  });
});

describe("the amount and size boxes keep what was typed", () => {
  it("opening, the amount: refused: it stays, also after leaving the page; filled: empty; unclear: empty; out: locked", async () => {
    const r = show(desk()); type("seat-money", "100"); fireEvent.click(btn("seat-submit"));
    expect([box("seat-money").readOnly, btn("seat-submit").disabled]).toEqual([true, true]); fireEvent.click(btn("seat-submit")); expect(sent).toHaveLength(1);
    await end(sent[0]!.done, "failed"); expect(box("seat-money").value).toBe("100"); r.unmount(); show(desk()); expect(box("seat-money").value).toBe("100");
    fireEvent.click(btn("seat-submit")); expect(sent[1]!.w.qty).toBe(sent[0]!.w.qty); await end(sent[1]!.done, "landed"); expect(box("seat-money").value).toBe("");
    await act(async () => { await new Promise((x) => setTimeout(x, 750)); }); type("seat-money", "70"); fireEvent.click(btn("seat-submit")); await end(sent[2]!.done, "unknown"); expect(box("seat-money").value).toBe(""); expect(btn("seat-submit").disabled).toBe(true);
  });
  it("closing, the size: refused: it stays, also after leaving the page; filled: empty; unclear: empty; out: locked", async () => {
    const held = () => desk({ view: seat({ side: "long", size: 10n * U }) }), r = show(held(), item(), false); type("seat-size-input", "100"); fireEvent.click(btn("seat-submit"));
    expect([box("seat-size-input").readOnly, btn("seat-submit").disabled]).toEqual([true, true]); fireEvent.click(btn("seat-submit")); expect(sent).toHaveLength(1);
    await end(sent[0]!.done, "failed"); expect(box("seat-size-input").value).toBe("100"); r.unmount(); show(held(), item(), false); expect(box("seat-size-input").value).toBe("100"); expect(screen.getByTestId("seat-size-unit").textContent).toMatch(/USD/);
    fireEvent.click(btn("seat-submit")); expect(sent[1]!.w.qty).toBe(sent[0]!.w.qty); await end(sent[1]!.done, "landed"); expect(box("seat-size-input").value).toBe(""); expect(screen.getByTestId("seat-size-unit").textContent).toMatch(/USD/);
    await act(async () => { await new Promise((x) => setTimeout(x, 750)); }); type("seat-size-input", "70"); fireEvent.click(btn("seat-submit")); await end(sent[2]!.done, "unknown"); expect(box("seat-size-input").value).toBe(""); expect(btn("seat-submit").disabled).toBe(true);
  });
  const held = () => desk({ view: seat({ side: "long", size: U }) });
  it("a partial withdrawal that was declined does not turn into all of it; unclear: locked with a reason", async () => {
    render(<SeatMoney it={item()} d={held()} />); fireEvent.click(btn("seat-money-open")); expect(btn("seat-withdraw").textContent).toBe("Send all of that"); type("seat-amount", "25"); fireEvent.click(btn("seat-withdraw")); expect(money[0]).toMatchObject({ what: "out", amount: 25n * U });
    await end(money[0]!.done, "failed"); expect(box("seat-amount").value).toBe("25"); expect(btn("seat-withdraw").textContent).toBe("Send $25.00"); fireEvent.click(btn("seat-withdraw")); await end(money[1]!.done, "unknown");
    expect([box("seat-amount").value, box("seat-amount").readOnly, btn("seat-withdraw").disabled, btn("seat-deposit").disabled]).toEqual(["25", true, true, true]); expect(screen.getByTestId("seat-money-wait")).toBeTruthy();
  });
  it("without a position what waits is sent to the wallet whole, by one button and with no box", () => {
    render(<SeatMoney it={item()} d={desk()} />); expect(screen.getByTestId("seat-waiting").textContent).toBe("$500.00 is waiting for youSend to wallet"); expect(screen.queryByTestId("seat-amount")).toBeNull(); expect(screen.queryByTestId("seat-deposit")).toBeNull(); fireEvent.click(btn("seat-withdraw")); expect(money).toEqual([{ what: "out" }]);
  });
  it("a gain that only the end of the market can pay (fa-2, review of 26 Dec): what is free, the End button with its warning, and before the day is over how long it takes", async () => {
    try {
      way.is = { steps: ["take", "end"], wait: "gain" }; const ends = vi.fn(async () => true); render(<SeatMoney it={item()} d={desk({ end: ends })} />);
      expect(btn("seat-end").textContent).toBe("End the market"); expect(screen.getByTestId("seat-money-owed").textContent).toMatch(/still owes you a gain.*everybody in it then leaves at its last price/); expect(btn("seat-withdraw").disabled).toBe(false); expect(ends).not.toHaveBeenCalled(); fireEvent.click(btn("seat-end")); expect(ends).toHaveBeenCalledTimes(1); expect(money).toEqual([]); cleanup();
      way.is = { steps: ["take"], wait: "gain", endIn: 90_000n }; render(<SeatMoney it={item()} d={desk()} />); expect(screen.queryByTestId("seat-end")).toBeNull(); expect(screen.getByTestId("seat-money-owed").textContent).toMatch(/has no price.*in about [\d.]+ h/); cleanup();
      way.is = { steps: ["take"], wait: "gain" }; render(<SeatMoney it={item()} d={desk()} />); expect(screen.queryByTestId("seat-end")).toBeNull(); expect(screen.getByTestId("seat-money-owed").textContent).not.toMatch(/end the market|no price/);
    } finally { way.is = null; }
  });
  it("while a close is open nothing is paid out, and the page says so", () => {
    render(<SeatMoney it={item()} d={desk({ view: seat({ side: "long", size: U, asked: true }) })} />); expect(screen.queryByTestId("seat-withdraw")).toBeNull(); expect(screen.getByTestId("seat-money-closing")).toBeTruthy(); cleanup();
    render(<SeatMoney it={item()} d={held()} />); expect(btn("seat-withdraw").disabled).toBe(false); expect(screen.queryByTestId("seat-money-closing")).toBeNull(); cleanup();
    // while the pool closes the seat it does pay, with the owner's own wish beside that too
    for (const askQty of [0n, 1n << 63n]) { const v = seat({ side: "long", size: U, asked: true }); render(<SeatMoney it={item()} d={desk({ view: { ...v, seat: { ...v.seat, forced: true, askQty } } })} />); expect(btn("seat-withdraw").disabled).toBe(false); expect(screen.queryByTestId("seat-money-closing")).toBeNull(); cleanup(); }
  });
  it("with a position the margin at the market's leverage stays behind: Free says what can go, and more than that is not sent", () => {
    render(<SeatMoney it={item()} d={desk({ view: seat({ side: "long", size: 4n * U }) })} />); expect(screen.getByTestId("seat-free").textContent).toBe("$298.00"); // $500, $400 long at 2x: $200 and a hundredth stay
    type("seat-amount", "299"); expect(btn("seat-withdraw").disabled).toBe(true); fireEvent.click(btn("seat-withdraw")); expect(money).toEqual([]); expect(screen.getByTestId("seat-free").textContent).toBe("$298.00"); type("seat-amount", "298"); expect(btn("seat-withdraw").disabled).toBe(false); expect(btn("seat-withdraw").textContent).toBe("Send $298.00");
  });
  it("an empty box sends all that is free; '1.5' sends 1.5; 'abc', '1.2.3', '0' and a 7-decimal amount disable the button, never a full withdrawal", async () => {
    render(<SeatMoney it={item()} d={held()} />); expect(btn("seat-withdraw").disabled).toBe(false); fireEvent.click(btn("seat-withdraw")); expect(money[0]).toMatchObject({ what: "out", amount: 449_500_000n }); /* the figure that is shown, not what is free at the press */ await end(money[0]!.done, "landed");
    await act(async () => { await new Promise((x) => setTimeout(x, 750)); }); type("seat-amount", "1.5"); expect(btn("seat-withdraw").disabled).toBe(false); fireEvent.click(btn("seat-withdraw")); expect(money[1]!.amount).toBe(1_500_000n); await end(money[1]!.done, "failed");
    for (const bad of ["abc", "1.2.3", "0", "1.1234567", "-1"]) { type("seat-amount", bad); expect(btn("seat-withdraw").disabled, bad).toBe(true); fireEvent.click(btn("seat-withdraw")); }
    expect(money).toHaveLength(2);
  });
  it("more than is free, or more than the wallet has, cannot be pressed", () => { render(<SeatMoney it={item()} d={held()} />); type("seat-amount", "501"); expect(btn("seat-withdraw").disabled).toBe(true); expect(btn("seat-deposit").disabled).toBe(false); type("seat-amount", "5001"); expect(btn("seat-deposit").disabled).toBe(true); });
});

describe("what it costs is said before the press", () => {
  const crowd = (oi: bigint) => { const L = fixtureLimits; return item({ limitsInput: { ...L, cfg: { ...L.cfg, spreadBps: 100n, rcLong: oi }, lpSigned: -oi, market: { ...L.market, imBps: 2_000n, mmBps: 1_000n, oiLong: oi, oiShort: oi }, book: { loss: 0n, closeWinners: false } } }); };
  const text = (id: string) => screen.getByTestId(id).textContent, seatRich = (() => { const v = seat(); return { ...v, account: { ...v.account, equity: 5_000n * U, capital: 5_000n * U } }; })();
  it("an empty market: the spread and the fee; with an empty box already, as the least it can be", () => {
    show(desk(), crowd(0n)); expect([text("seat-price"), text("seat-expected"), text("seat-cost"), text("seat-cost-parts")]).toEqual(["$100.00", "from $101.00", "from 1.10%", "spread 1.00% + size cost 0.00% + fee 0.10%"]);
    type("seat-money", "100"); fireEvent.click(btn("seat-submit")); const q = sent[0]!.w.qty as bigint, costs = (q * U) / U + (P * q * 10n + U * 10_000n - 1n) / (U * 10_000n); // $1 of spread and 10 cents of fee on each contract
    expect([text("seat-expected"), text("seat-cost"), text("seat-cost-parts")]).toEqual(["$101.00", `1.10% · $${(Number(costs / 10_000n) / 100).toFixed(2)}`, "spread 1.00% + size cost 0.00% + fee 0.10%"]); expect(text("seat-off")).toBe("+1.00%");
  });
  it("the first trader with a big order: size cost, by that one name, and why, at both places; a smaller order, and the empty box", () => {
    // 14 of the 20 contracts a side may hold: 70%, two fifths of the way from half to full, of 2% at most
    const why = "Your order takes 70% of the room for longs. Above half, bigger orders cost more, up to 2%. A smaller order costs less.", { container } = show(desk({ view: seatRich }), crowd(0n)), notes = () => [...container.querySelectorAll('[role="note"]')].map((n) => n.textContent);
    expect(notes().filter((t) => t === "Above half of the room for longs, bigger orders cost more, up to 2%. A smaller order costs less.")).toHaveLength(2);
    type("seat-money", "1424"); expect(text("seat-cost-parts")).toBe("spread 1.00% + size cost 0.80% + fee 0.10%"); expect(text("pool-size-cost")).toBe("+0.80%"); expect(screen.getByText("Size cost, long side")).toBeTruthy(); expect(notes().filter((t) => t === why)).toHaveLength(2);
    type("seat-money", "507"); expect(text("seat-cost-parts")).toBe("spread 1.00% + size cost 0.00% + fee 0.10%"); expect(notes()).toContain("Your order takes 25% of the room for longs. Above half, bigger orders cost more, up to 2%.");
    expect(container.textContent).not.toMatch(/crowd/i);
  });
  it("a crowded side: the dearer price before anybody types, and the order is sent with a limit beyond it", () => {
    show(desk(), crowd(17n * U)); expect(Number(text("seat-cost")!.replace(/[^0-9.]/g, ""))).toBeGreaterThan(1.5); type("seat-money", "100"); const about =Number(text("seat-expected")!.slice(1)); expect(about).toBeGreaterThan(101.5);
    fireEvent.click(btn("seat-submit")); expect(Number(sent[0]!.w.worst) / 1e6).toBeGreaterThan(about); cleanup(); __forgetTypedForTest();
    show(desk(), crowd(17n * U), false); expect(text("seat-expected")).toBe("from $99.00"); expect(text("seat-off")).toBe("−1.00%"); expect(screen.getByText("You get in at")).toBeTruthy(); // the other side is not crowded
  });
  it("an order that would be refused names no price; one that closes costs no spread and no fee", () => {
    // an amount only ever makes an order the market takes: a refused size can only be typed on the other side, far past the position
    show(desk({ view: seat({ side: "long", size: U }) }), crowd(0n), false); type("seat-size-input", "2200"); expect([text("seat-expected"), text("seat-cost")]).toEqual(["–", "–"]); expect(btn("seat-submit").disabled).toBe(true); cleanup(); __forgetTypedForTest();
    const view = seat({ side: "long", size: 10n * U }); show(desk({ view }), crowd(17n * U), false); type("seat-size-input", "100"); expect(screen.getByText("Cost to close")).toBeTruthy(); expect([text("seat-expected"), text("seat-cost")]).toEqual(["$100.00", "0.00% · $0.00"]);
    expect(text("seat-close-about")).toMatch(/^Closes at about \$100\.00, the price now\. No spread or fee to close\./); expect(text("seat-close-worst")).toBe("Never below $97.00");
  });
});

describe("adding to a position", () => {
  it("says beside the added size what it comes to in all; a first order and one that closes do not", () => {
    show(desk({ view: seat({ side: "long", size: 4n * U }) })); type("seat-money", "50"); expect(document.body.textContent).toContain("Adds to your position"); expect(screen.getByTestId("seat-size-all").textContent).toMatch(/^\$449\.\d\d$/); expect(screen.getByTestId("seat-pays").textContent).toBe("$50.00"); cleanup(); __forgetTypedForTest();
    show(desk()); type("seat-money", "50"); expect(screen.queryByTestId("seat-size-all")).toBeNull(); expect(document.body.textContent).not.toContain("Adds to your position"); cleanup(); __forgetTypedForTest();
    show(desk({ view: seat({ side: "long", size: 4n * U }) }), item(), false); type("seat-size-input", "50"); expect(screen.queryByTestId("seat-size-all")).toBeNull();
  });
});

describe("said before the press, for openings only", () => {
  const stops = (d: SeatDesk, it0 = item()) => { show(d, it0); type("seat-money", "50"); const t =screen.queryByTestId("seat-stop")?.textContent ?? null; expect(btn("seat-submit").disabled).toBe(t !== null); cleanup(); __forgetTypedForTest(); return t; };
  const lane = (o: object) => ({ alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U, ...o });
  it("the servers' price too far from the chain's, no limit yet, too small, too large", () => {
    expect(stops(desk())).toBeNull(); const off = (P * 10_145n) / 10_000n; expect(stops(desk({ lane: lane({ prices: [off, off, off] }) }))).toBe(APART); expect(stops(desk({ lane: lane({ capUsd: 0n }) }))).toBe(NO_CAP);
    // the same distance, because nobody updated the market for a while: the token's pool is not to blame
    const aged = (dtSlots: bigint) => item({ funding: { kind: "relay", dtSlots } }), far = desk({ lane: lane({ prices: [off, off, off] }) });
    expect(stops(far, aged(900n))).toBe("This market's own price was last updated 6 min ago and is too far from the token's price now. Openings wait for the next update. You can still close.");
    expect(stops(far, aged(700n))).toBe(APART); expect(stops(desk(), aged(900n))).toBeNull();
    expect(stops(desk({ lane: lane({ minUsd: 60n * U }) }))).toMatch(/smallest order/); const little = desk({ view: { ...seat(), account: { ...seat().account, equity: 10n * U, capital: 10n * U } } });
    expect(stops(little)).toBeNull(); /* what waits is $10: a wallet with nothing cannot bring the rest */ acc.tokenBalance = 0n; show(little); type("seat-money", "50"); expect([btn("seat-submit").disabled, btn("seat-submit").textContent, screen.getByTestId("seat-money-short").textContent]).toEqual([true, "Not enough in your wallet", "You have $10.00 to use."]); fireEvent.click(btn("seat-submit")); expect(sent).toEqual([]);
  });
  it("exactly the smallest order, typed: it goes out, and is worth it at the servers' price too when that is a tenth of a percent lower; a cent less is refused", () => {
    for (const buys of [true, false]) for (const d of [0n, 7n, 13n, 37n, 611n]) {
      const px = P + d; show(desk({ lane: lane({ prices: [px, px, px] }) }), item(), buys); type("seat-money", "5"); /* the fees are inside the $5, so the order is under it */ expect(screen.getByTestId("seat-stop").textContent).toMatch(/smallest order here is \$5\.00/); expect(btn("seat-submit").disabled).toBe(true);
      // the first amount, cent by cent, that is taken
      let cents = 500; while (btn("seat-submit").disabled && cents < 520) type("seat-money", (++cents / 100).toFixed(2));
      expect(screen.queryByTestId("seat-stop")).toBeNull(); sent = [];fireEvent.click(btn("seat-submit")); expect(sent).toHaveLength(1);
      const qty = sent[0]!.w.qty as bigint; expect((qty * ((px * 9_990n) / 10_000n)) / U).toBeGreaterThanOrEqual(5n * U); expect((qty * px) / U).toBeLessThanOrEqual(5_020_000n); cleanup(); __forgetTypedForTest();
    }
    // a token of 3.5 cents, as it was found: 5 dollars are 143,196,723.6 units, and the whole ones are worth $4.999999
    expect((((5n * U * U) / 34_917n) * 34_917n) / U).toBeLessThan(5n * U); expect((openQty(5n * U, 34_917n, 5n * U) * 34_917n) / U).toBeGreaterThanOrEqual(5n * U);
    // nobody else gets more than was typed
    expect(openQty(20n * U, 34_917n, 5n * U)).toBe((20n * U * U) / 34_917n); expect(openQty(4n * U, 34_917n, 5n * U)).toBe((4n * U * U) / 34_917n); expect(openQty(5n * U, 34_917n, null)).toBe((5n * U * U) / 34_917n);
  });
  it("nothing can be filled: the ticket says why, also to somebody without a position", () => {
    const off = { alive: 3, away: true, prices: [], capUsd: null, minUsd: null };
    expect(stops(desk({ lane: lane({ ...off, unknown: true }) }))).toMatch(/still picking up this market\. .*starts by itself\.$/); expect(stops(desk({ lane: lane(off) }))).toMatch(/nothing can be opened right now/);
    const view = seat({ side: "long", size: 10n * U }); render(<SeatClose it={item()} d={desk({ view, lane: lane({ ...off, unknown: true }) })} />);
    expect(screen.getByTestId("seat-away").textContent).toMatch(/still picking up.*You can close with your wallet/); expect(screen.getByTestId("seat-ask-close")).toBeTruthy();
  });
  it("an order that makes the position smaller goes out in both of the first two cases, marked so that it can only reduce", () => {
    const off = (P * 10_145n) / 10_000n;
    for (const l of [lane({ prices: [off, off, off] }), lane({ capUsd: 0n })]) { show(desk({ view: seat({ side: "long", size: 100n * U }), lane: l }), item(), false); type("seat-size-input", "10"); expect(screen.queryByTestId("seat-stop")).toBeNull(); fireEvent.click(btn("seat-submit")); expect(sent.at(-1)!.w).toMatchObject({ buys: false, reduceOnly: true }); cleanup(); __forgetTypedForTest(); }
    expect(sent).toHaveLength(2);
  });
  it("closing a part that is too small is said before the press; all of the position never is", () => {
    const sells = (usd: string, held: bigint) => { show(desk({ view: seat({ side: "long", size: held }), lane: lane({}) }), item(), false); type("seat-size-input", usd); const t = screen.queryByTestId("seat-stop")?.textContent ?? null; cleanup(); __forgetTypedForTest(); return t; };
    expect(sells("0.5", U)).toMatch(/^The smallest part you can close is \$1.*All of it can always be closed/); expect(sells("2", U)).toBeNull(); expect(sells("0.5", U / 200n)).toBeNull();
  });
  it("the room is the smaller of the pool's and what the token's pools allow", () => {
    show(desk()); const a = screen.getByTestId("seat-room").textContent; cleanup(); show(desk({ lane: lane({ capUsd: 40n * U }) })); expect(screen.getByTestId("seat-room").textContent).toBe("$40"); expect(a).not.toBe("$40");
  });
});

describe("close", () => {
  const long = seat({ side: "long", size: 10n * U });
  it("all of it, or a part, without the wallet; with the servers away the wallet closes on the chain", () => {
    render(<SeatClose it={item()} d={desk({ view: long })} />); fireEvent.click(btn("seat-close")); fireEvent.click(btn("seat-close-25")); expect(closed).toHaveLength(1); /* a share only chooses */ expect(btn("seat-close-25").getAttribute("aria-pressed")).toBe("true"); expect(btn("seat-close").textContent).toBe("Close 25%, $250.00"); fireEvent.click(btn("seat-close")); expect(closed).toEqual([[P, 100], [P, 25]]); cleanup();
    render(<SeatClose it={item()} d={desk({ view: long, lane: { alive: 1, away: true, slot: null, prices: [], capUsd: null, minUsd: null } })} />); expect(screen.getByTestId("seat-away").textContent).toBe(SERVERS_AWAY); expect(screen.queryByTestId("seat-close-25")).toBeNull(); fireEvent.click(btn("seat-ask-close")); expect(closed.at(-1)).toEqual(["ask"]);
  });
  it("a part the servers would refuse as too small is not offered; all of it always is", () => {
    const worth = (usd: bigint, minUsd: bigint | null) => { cleanup(); render(<SeatClose it={item()} d={desk({ view: seat({ side: "long", size: (usd * U * U) / P }), lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: null, minUsd } })} />); return ["seat-close-25", "seat-close-50", "seat-close"].filter((x) => screen.queryByTestId(x)); };
    expect(worth(30n, 5n * U)).toEqual(["seat-close-25", "seat-close-50", "seat-close"]);
    expect(worth(3n, 5n * U)).toEqual(["seat-close-50", "seat-close"]);
    expect(worth(1n, 5n * U)).toEqual(["seat-close"]);
    expect(worth(1n, null)).toHaveLength(3);
  });
  it("asked: it says so and offers no second close; no position: nothing", () => {
    render(<SeatClose it={item()} d={desk({ view: seat({ side: "long", size: U, asked: true }) })} />); expect(screen.getByTestId("seat-asked").textContent).toMatch(/usually in 10 to 20 seconds/); expect(screen.queryByTestId("seat-close")).toBeNull(); expect(screen.queryByTestId("seat-drop")).toBeNull(); cleanup();
    const { container } = render(<SeatClose it={item()} d={desk()} />); expect(container.innerHTML).toBe("");
  });
  it("the pool's own close: said as that, and nothing to cancel; the trader's own can be cancelled once the chain takes it", () => {
    const at = (age: number, forced: boolean) => { const v = seat({ side: "long", size: U, asked: true }); return desk({ view: { ...v, seat: { ...v.seat, forced, askQty: forced ? 0n : 1n << 63n, askSlot: 1000n - BigInt(Math.round(age * 2.5)), ownSlot: 1000n - BigInt(Math.round(age * 2.5)) } } }); }; // the servers are at slot 1000; 0.4 s a slot
    render(<SeatClose it={item()} d={at(40, true)} />); expect(screen.getByTestId("seat-asked").textContent).toContain(FORCED); expect(screen.queryByTestId("seat-drop")).toBeNull(); expect(screen.getByTestId("seat-settle")).toBeTruthy();
    expect(screen.getByTestId("seat-close")).toBeTruthy(); cleanup(); // its owner may be quicker than the pool, through the servers
    render(<SeatClose it={item()} d={{ ...at(40, true), byWallet: true }} />); expect(screen.queryByTestId("seat-ask-close")).toBeNull(); expect(screen.getByTestId("seat-asked")).toBeTruthy(); cleanup();
    render(<SeatClose it={item()} d={at(22, false)} />); expect(screen.queryByTestId("seat-drop")).toBeNull(); cleanup(); render(<SeatClose it={item()} d={at(31, false)} />); expect(screen.getByTestId("seat-drop")).toBeTruthy();
  });
  it("a close on the seat, also the pool's that ran out, stops every opening: the button says why, and what ran out can be cancelled right there (percolator-lean#105)", () => {
    const at = (age: bigint) => { const v = seat({ side: "long", size: U, asked: true }); return desk({ view: { ...v, seat: { ...v.seat, forced: true, askQty: 0n, askSlot: 1000n - age, ownSlot: 1000n - age } } }); };
    show(at(200n)); expect(btn("seat-submit").disabled).toBe(true); expect(btn("seat-submit").textContent).toBe("Cancel the close first"); expect(btn("seat-drop").disabled).toBe(false); cleanup();
    show(at(20n)); expect(btn("seat-submit").disabled).toBe(true); expect(btn("seat-submit").textContent).toBe("A close is still asked"); expect(screen.queryByTestId("seat-drop")).toBeNull();
  });
  it("the pool closes it, and not all of it was asked for: the owner can ask for the rest, with and without price servers; after that it only waits", () => {
    const at = (askQty: bigint) => { const v = seat({ side: "long", size: U, asked: true }); return desk({ view: { ...v, seat: { ...v.seat, forced: true, askSlot: 995n, ownSlot: 995n, askQty } } }); };
    for (const byWallet of [false, true]) { closed.length = 0; render(<SeatClose it={item()} d={{ ...at(0n), byWallet }} />); expect(screen.getByTestId("seat-asked").textContent).toContain(FORCED_ALL); fireEvent.click(btn("seat-ask-all")); expect(closed).toEqual([["ask"]]); cleanup(); }
    render(<SeatClose it={item()} d={at((1n << 64n) - 1n)} />); expect(screen.getByTestId("seat-asked").textContent).not.toContain(FORCED_ALL); expect(screen.queryByTestId("seat-ask-all")).toBeNull();
  });
  it("the price servers take no close of this seat: the wallet's way is offered instead", () => {
    render(<SeatClose it={item()} d={desk({ view: seat({ side: "long", size: U }), byWallet: true })} />); expect(screen.queryByTestId("seat-close-25")).toBeNull(); fireEvent.click(btn("seat-ask-close")); expect(closed).toEqual([["ask"]]);
  });
  it("a close the servers refused: the wallet's way stands under the button that did not work, and goes once the close is asked", () => {
    const view = seat({ side: "long", size: U });
    render(<SeatClose it={item()} d={desk({ view })} />); expect(screen.queryByTestId("seat-stuck")).toBeNull(); cleanup();
    render(<SeatClose it={item()} d={desk({ view, stuck: true })} />); expect(screen.getByTestId("seat-close")).toBeTruthy(); fireEvent.click(btn("seat-ask-close")); expect(closed).toEqual([["ask"]]); cleanup();
    render(<SeatClose it={item()} d={desk({ view: { ...view, seat: { ...view.seat, asked: true } }, stuck: true })} />); expect(screen.queryByTestId("seat-stuck")).toBeNull();
  });
  it("the servers are there and have no price: no price, no sum and no 'at once' is promised, and the wallet's way stands there before anything is pressed", () => {
    const view = seat({ side: "long", size: U }), d = desk({ view }), dark = { ...d, lane: { ...d.lane, slot: 1000n, prices: [] } } as typeof d;
    const { container } = render(<SeatClose it={item()} d={d} />); expect(container.textContent).toMatch(/Closes at about/); expect(screen.queryByTestId("seat-stuck")).toBeNull(); cleanup();
    const now = render(<SeatClose it={item()} d={dark} />).container.textContent!; expect(now).not.toMatch(/at once;|Closes at about|You get about/); expect(now).toMatch(/There is no live price right now, so nothing fills at once\. Your wallet can ask the network/); fireEvent.click(btn("seat-ask-close")); expect(closed.at(-1)).toEqual(["ask"]);
  });
  it("a position that was closed for its margin is not just gone", () => {
    const under = { sig: "S", broke: false, px: P, qty: U }; show(desk({ under })); expect(screen.getByTestId("seat-under").textContent).toMatch(/margin fell below 10%/); cleanup();
    show(desk({ under, view: seat({ side: "long", size: U }) })); expect(screen.queryByTestId("seat-under")).toBeNull();
  });
  it("the feed account may still be catching up: the servers' own prices say whether an opening is near enough", () => {
    show(desk(), item({ priceCheck: "far" })); type("seat-money", "50"); expect(btn("seat-submit").disabled).toBe(false); cleanup(); __forgetTypedForTest();
    for (const [it0, prices] of [[item({ priceCheck: "far" }), []], [item({ priceCheck: "old" }), [P, P, P]], [item(), [P * 2n, P * 2n, P * 2n]]] as const) { show(desk({ lane: { alive: 3, away: false, slot: 1000n, prices, capUsd: 10_000n * U, minUsd: 5n * U } }), it0); type("seat-money", "50");expect(btn("seat-submit").disabled).toBe(true); cleanup(); __forgetTypedForTest(); }
  });
  it("the token's pool has crashed: every number says so, and the second press agrees to that price", () => {
    const L = P / 20n, lane = { alive: 3, away: false, slot: 1000n, prices: [L, L, L], capUsd: 10_000n * U, minUsd: 5n * U }, view = seat({ side: "long", size: (100n * U * U) / P }); let dropped = 0;
    render(<SeatClose it={item()} d={desk({ view, lane, far: null })} />); expect(btn("seat-close").textContent).toBe("Close all $5.00"); expect(screen.getByTestId("seat-close-worst").textContent).toMatch(/pool is 95% below the price shown/); expect(screen.queryByTestId("seat-far")).toBeNull(); cleanup();
    render(<SeatClose it={item()} d={desk({ view, lane, far: { share: 25 }, dropFar: () => { dropped++; } })} />); expect(screen.getByTestId("seat-far").textContent).toMatch(/Closing 25% now fills near .*about \$1\.2/);
    fireEvent.click(btn("seat-far-yes")); expect(closed).toEqual([[P, 25, L]]); fireEvent.click(btn("seat-far-no")); expect(dropped).toBe(1); cleanup();
    // the price has caught up in the meantime: nothing is left to ask
    render(<SeatClose it={item()} d={desk({ view, far: { share: 25 } })} />); expect(screen.queryByTestId("seat-far")).toBeNull(); expect(btn("seat-close").textContent).toBe("Close all $100.00");
  });
});
void PublicKey;

describe("said before a signature", () => {
  const keyed = (n: number, o: object = {}) => { const v = seat(); return { ...v, slot: 1000n, seat: { ...v.seat, askSlot: 900n, keys: Array.from({ length: n }, (_, i) => ({ place: i, key: k(), end: BigInt(5000 - i) })), ...o } }; };
  it("a fifth device names the one whose place it takes; with room, or with a place of its own, nothing is said", () => {
    const four = keyed(4), last = four.seat.keys[3]!.key.toBase58();
    show(desk({ view: four, mayTrade: false })); expect(screen.getByTestId("seat-loses").textContent).toContain(last.slice(0, 4)); cleanup();
    show(desk({ view: keyed(3), mayTrade: false })); expect(screen.queryByTestId("seat-loses")).toBeNull(); cleanup();
    show(desk({ view: four, mayTrade: false, myKey: four.seat.keys[0]!.key })); expect(screen.queryByTestId("seat-loses")).toBeNull();
  });
  it("money added that puts this browser back on the list says so; with a position only what is free can leave", () => {
    const view = seat({ side: "long", size: U });
    render(<SeatMoney it={item()} d={desk({ view, mayTrade: false })} />); fireEvent.click(btn("seat-money-open")); expect(screen.queryByTestId("seat-deposit-allows")).toBeNull(); type("seat-amount", "5"); expect(btn("seat-deposit").textContent).toBe("Add $5.00"); expect(screen.getByTestId("seat-deposit-allows").textContent).toContain(CONSENT); cleanup(); __forgetTypedForTest();
    render(<SeatMoney it={item()} d={desk({ view })} />); fireEvent.click(btn("seat-money-open")); expect(btn("seat-withdraw").textContent).toBe("Send all of that"); expect(screen.getByTestId("seat-free").textContent).toBe("$449.50"); type("seat-amount", "5"); expect(screen.queryByTestId("seat-deposit-allows")).toBeNull();
  });
  it("a position that was cut down to nothing is cleared with the wallet; no close is offered, asked or not", () => {
    for (const asked of [false, true]) {
      const v = seat({ side: "long", size: U, asked }), none = { ...v, account: { ...v.account, positions: v.account.positions.map((x) => ({ ...x, closeSize: 0n })) } };
      render(<SeatClose it={item()} d={desk({ view: none })} />); expect(screen.queryByTestId("seat-close")).toBeNull(); expect(screen.queryByTestId("seat-asked")).toBeNull(); fireEvent.click(btn("seat-clear")); expect(closed.at(-1)).toEqual(["clear"]); cleanup();
    }
  });
  it("a close that no price was agreed for in time can be asked again or cancelled, and is not called pending", () => {
    const at = (askSlot: bigint) => { const v = seat({ side: "long", size: U, asked: true }); return desk({ view: { ...v, seat: { ...v.seat, askSlot, ownSlot: askSlot } } }); }; // the servers are at slot 1000
    render(<SeatClose it={item()} d={at(850n)} />); expect(screen.getByTestId("seat-asked")).toBeTruthy(); cleanup();
    render(<SeatClose it={item()} d={at(849n)} />); expect(screen.queryByTestId("seat-asked")).toBeNull(); expect(screen.getByTestId("seat-ask-over").textContent).toMatch(/position is unchanged.*until then no money can go to your wallet/); fireEvent.click(btn("seat-ask-again")); expect(closed).toEqual([["ask"]]); expect(btn("seat-drop")).toBeTruthy();
  });
});

/** 27 Dec, seen in the browser: $500 for a side with room for $68 would have left the wallet whole, for a position of $68 */
describe("more money than the side has room for", () => {
  const tight = () => item({ coreState: { maxOi: 40n * U * U / P, oiLong: 0n, oiShort: 0n } }), text = (id: string) => screen.getByTestId(id).textContent ?? "";
  it("is refused with the amount that fits, and one press puts that in; the order then takes that and no cent more", () => {
    show(desk({ view: null }), tight()); type("seat-money", "500"); expect(btn("seat-submit").disabled).toBe(true); expect(btn("seat-submit").textContent).toBe("More than there is room for");
    const fits = /^There is room for less than that here\. Put in \$(\d+\.\d\d) or less\.$/.exec(text("seat-stop"))![1]!; expect(Number(fits)).toBeGreaterThan(38); expect(Number(fits)).toBeLessThan(43);
    fireEvent.click(btn("seat-use-less")); expect(box("seat-money").value).toBe(fits); expect(screen.queryByTestId("seat-stop")).toBeNull(); expect(screen.queryByTestId("seat-use-less")).toBeNull(); expect(btn("seat-submit").disabled).toBe(false);
    fireEvent.click(btn("seat-submit")); const { w, first } = sent[0]!; expect(first!.amount).toBe(BigInt(Math.round(Number(fits) * 100)) * 10_000n); expect((w.qty * P * 100n) / (U * first!.amount)).toBeGreaterThan(92n);
  });
  it("for every amount and room: what the button sends is worth at least nine tenths of the money at 1x, or the button is off", () => {
    let seen = 0, off = 0; for (const room of [6n, 23n, 68n, 300n]) for (const m of ["5.50", "9", "24", "31.07", "70", "71.5", "140", "301", "999.99"]) {
      show(desk({ view: null }), item({ coreState: { maxOi: (room * U * U) / P, oiLong: 0n, oiShort: 0n } })); type("seat-money", m); if (btn("seat-submit").disabled) off++; else { sent = []; fireEvent.click(btn("seat-submit")); const { w, first } = sent[0]!; seen++; expect((w.qty * P * 10n) / (U * first!.amount), `${m} for ${room}`).toBeGreaterThanOrEqual(9n); }
      cleanup(); __forgetTypedForTest();
    }
    expect(seen).toBeGreaterThan(8); expect(off).toBeGreaterThan(8);
  });
  it("a wallet without that much is told so first, and what does not leave it is not shown", () => {
    acc.tokenBalance = 30n * U; show(desk({ view: null }), tight()); type("seat-money", "500"); expect(text("seat-money-short")).toBe("You have $30.00 to use."); expect(btn("seat-submit").textContent).toBe("Not enough in your wallet"); expect(text("seat-pays")).toBe("–"); expect(screen.queryByTestId("seat-use-less")).toBeNull();
  });
});

describe("without a wallet (first update, 30 Dec)", () => {
  // the price servers are not asked without a wallet (useSeat.ts), so nothing of theirs is known
  const out = () => { acc.wallet = null; acc.tokenBalance = null; return desk({ view: undefined, mayTrade: false, knows: false, lane: { alive: 0, away: false, slot: null, prices: [], capUsd: null, minUsd: null } }); };
  it("what would leave the wallet is said, and is not $0.00", () => {
    show(out()); type("seat-money", "100"); expect(screen.getByTestId("seat-pays").textContent).toContain("$100.00"); expect(screen.getByText("fees included")).toBeTruthy();
  });
  it("so little that no order can be made of it: the same sentence", () => {
    show(out(), item({ limitsInput: { ...fixtureLimits, market: { ...fixtureLimits.market, minMm: 500_000n } } })); type("seat-money", "0.01"); expect(screen.getByTestId("seat-size").textContent).toContain("–"); expect(screen.getByTestId("seat-stop").textContent).toContain("The smallest order here is $5.00");
  });
  it("an amount that makes no order says why, as it does with a wallet", () => {
    show(out()); type("seat-money", "0.01"); expect(screen.getByTestId("seat-stop").textContent).toContain("The smallest order here is $5.00"); expect(screen.queryByTestId("seat-submit")).toBeNull();
    type("seat-money", "3"); expect(screen.getByTestId("seat-stop").textContent).toContain("The smallest order here is $5.00"); type("seat-money", "100"); expect(screen.queryByTestId("seat-stop")).toBeNull();
  });
});

describe("close with your wallet, sent and not yet read back", () => {
  it("the busy button says the close is asked", () => {
    render(<SeatClose it={item()} d={desk({ view: seat({ side: "long", size: U }), byWallet: true, busy: "ask", status: { tone: "good", text: ASKED, was: U } })} />);
    expect(btn("seat-ask-close").textContent).toContain("Asked"); expect(btn("seat-ask-close").textContent).not.toContain("Preparing");
  });
});
