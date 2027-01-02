// @vitest-environment happy-dom
/**
 * The market panel of the trade page: five questions, each answered from what the page has read, in under 120 words; all the rest behind one "Details", and no fact a second time in view.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", async (orig) => ({
  ...(await orig<typeof import("@/components/lean/app/LeanAppProvider")>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanAccount: () => ({ wallet: null, tokenBalance: null, actions: { busy: null }, refresh: async () => {} }),
}));
import { MarketInfo } from "@/components/lean/app/trade/MarketInfo";
import { answersOf, exampleOf, inputOf, moveToLine, sidesOpen } from "@/components/lean/app/trade/market-answers";
import { afterOrder } from "@/lib/engine/after-order";
import { largestOpen, opening, qtyForLever, type Lever } from "@/lib/engine/addons/seat/leverage";
import { quoteFor } from "@/lib/engine/addons/views/quote";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { closeLineOf, type MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, P = fixtureLimits.market.markPrice, creator = Keypair.generate().publicKey;
/** the launcher's own terms of a token's market: 20 % to open, 10 % to keep, spread 1 %, fee 0.10 %, a side full at a fifth of the vault */
const limitsOf = (lp: bigint) => ({ ...fixtureLimits, lpEquity: lp, book: { loss: 0n, closeWinners: false }, cfg: { ...fixtureLimits.cfg, spreadBps: 100n }, market: { ...fixtureLimits.market, imBps: 2000n, mmBps: 1000n } });
const item = (o: object = {}, lp = 18_000n * U) => { const i = limitsOf(lp); return ({ address: Keypair.generate().publicKey, label: "RAY", asset: "RAY", markPrice: P, limitsInput: i, limits: limitsView(i as never), margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
  funding: { kind: "none", rule: "This market has no funding." }, trading: { stage: "ready" }, status: 0, bySeat: true, smoothed: true, record: Keypair.generate().publicKey, creator, coreState: { ...i.market, maxOi: 1_000_000n * U, liqFeeBps: 50n, buffer: 200n * U }, ...o }) as unknown as MarketItem; };
const show = (it: MarketItem) => render(<MarketInfo it={it} m={{ busy: null } as never} />);
const said = (id: string) => screen.getByTestId(id).textContent!.replace(/\s+/g, " ");
const words = (s: string) => s.split(/\s+/).filter((w) => /[\p{L}\d]/u.test(w)).length;
/** the text in view, a space between blocks */
const inView = () => { const c = screen.getByTestId("lean-market-info").cloneNode(true) as HTMLElement; c.querySelectorAll("details > :not(summary)").forEach((x) => x.remove()); return [...c.querySelectorAll("dt,dd,summary")].map((x) => x.textContent).join(" "); };
afterEach(cleanup);

describe("the five answers", () => {
  it("stand in view in under 120 words, and one press holds all the rest", () => {
    show(item()); expect(words(inView())).toBeLessThan(120); expect(words(inView())).toBeGreaterThan(60);
    const open = [...screen.getByTestId("lean-market-info").querySelectorAll("details")].filter((d) => !d.parentElement!.closest("details")); expect(open).toHaveLength(1); expect(open[0]!.open).toBe(false); expect(open[0]!.querySelector("summary")!.textContent).toBe("Details");
  });
  it("an empty vault: the box that opens the market again, and none once the market has ended or its closing date has come", () => {
    const box = (o: object) => { cleanup(); show(item({ trading: { stage: "no-liquidity", lpEquity: 0n, lpAuth: creator }, ...o }, 0n)); return /open the market again/.test(screen.getByTestId("lean-market-info").textContent!); };
    expect([box({}), box({ status: 1 }), box({ status: 2 }), box({ lock: { end: 5n, now: 4n } }), box({ lock: { end: 5n, now: 5n } })]).toEqual([true, false, false, true, false]);
  });
  it("say each fact once: the vault, the insurance and the creator are not in the figures again", () => {
    show(item()); const all = screen.getByTestId("lean-market-info").textContent!;
    expect(all.match(/Insurance: \$200/g)).toHaveLength(1); expect(all.match(/vault of \$18,000/g)).toHaveLength(1);
    expect([...screen.getByTestId("info-advanced").querySelectorAll("dt")].map((x) => x.textContent!.replace("?", ""))).not.toEqual(expect.arrayContaining([expect.stringMatching(/^(Vault|Highest leverage|Insurance fund)/)]));
  });
  it("can I get in: yes on both sides, on one, on none, not now with the reason, and a dash for what was not read", () => {
    show(item()); expect(said("answer-in")).toMatch(/^Can I get in\?Yes, up to [\d.]+× leverage/); cleanup();
    expect([sidesOpen({ roomLong: 5n * U, roomShort: 5n * U }), sidesOpen({ roomLong: 5n * U, roomShort: 4n * U }), sidesOpen({ roomLong: 0n, roomShort: 9n * U }), sidesOpen({ roomLong: 1n, roomShort: 1n }), sidesOpen({ roomLong: null, roomShort: 9n * U })]).toEqual(["both", "long", "short", "none", null]);
    show(item({ halted: true })); expect(said("answer-in")).toContain("Not nowOpening is paused on this market."); cleanup();
    show(item({ priceCheck: "far" })); expect(said("answer-in")).toContain("Not now"); cleanup();
    show(item({ limitsInput: null, limits: null })); expect(said("answer-in")).toBe("Can I get in?––"); expect(said("answer-cost")).toMatch(/^What does it cost\?–/); expect(screen.getByTestId("info-liquidity").textContent).toBe("–");
  });
  it("what does it cost: spread and fee in one figure, of the position, with an example this market takes and no ceiling that a price gap could break", () => {
    const it_ = item(); show(it_); const a = answersOf(it_), i = inputOf(it_)!; expect(a.openBps).toBe(110n);
    expect(said("answer-cost")).toMatch(/from 1\.10% to openFrom \$\d+\.\d\d on \$100 at [\d.]+×\./); expect(said("answer-cost")).not.toContain("up to");
    expect(said("info-cost")).toContain(`a size cost of up to ${(Number(i.cfg.utilMaxBps) / 100).toFixed(2)}%, plus any gap between live and market price.`); expect(said("info-cost")).toContain("the order box cannot show the exact cost");
    expect(said("info-cost")).toMatch(/\$100 at ([\d.]+)× holds a little less than \$\d+\./); expect(a.example!.cost).toBeGreaterThan(0n);
    // never less than the rate on the size that the order box would open
    const l: Lever = { limits: i, mark: P, base: P, capUsd: i.capUsd, held: 0n, buys: true, money: 100n * U, feeBps: 10n }, at = opening(l, qtyForLever(l, Number(a.leverX100) / 100, largestOpen(l)))!;
    expect(a.example!.cost).toBeGreaterThanOrEqual(at.cost); expect(Number(a.example!.cost)).toBeLessThan(Number(at.value) * 0.0115);
  });
  it("a market too small for $100 names $10, one too small for that names no money", () => {
    const small = item({}, 400n * U), none = item({}, 20n * U); expect(exampleOf(small, inputOf(small), answersOf(small).leverX100)?.money).toBe(10n * U); expect(answersOf(none).example).toBeNull();
    show(none); expect(said("answer-cost")).toContain("Of the whole position, not of your money."); expect(said("answer-cost")).not.toContain("$");
  });
  it("how far until it ends: the nearer side, never farther than the order box's own liquidation price for the same order", () => {
    const it_ = item(), a = answersOf(it_), i = inputOf(it_)!, line = closeLineOf(it_)!;
    const far = [true, false].map((buys) => {
      const l: Lever = { limits: i, mark: P, base: P, capUsd: i.capUsd, held: 0n, buys, money: 100n * U, feeBps: 10n }, qty = qtyForLever(l, Number(a.leverX100) / 100, largestOpen(l)), px = quoteFor(i, buys, qty)!.px;
      const liq = afterOrder({ held: 0n, buys, qty, px, mark: P, feeBps: 10n, mmBps: line, minMm: i.market.minMm, imBps: 2000n, equity: 100n * U, others: false }).liq as bigint; return (Math.abs(Number(liq - P)) / Number(P)) * 100;
    });
    expect(a.move!).toBeLessThanOrEqual(Math.min(...far) + 0.5); expect(a.move!).toBeGreaterThan(Math.min(...far) - 1.5);
    expect([moveToLine(300n, 1250n), moveToLine(200n, 1250n), moveToLine(500n, 1250n), moveToLine(1000n, 1250n), moveToLine(0n, 1250n)]).toEqual([18, 33, 6, null, null]);
    show(it_); expect(said("answer-loss")).toContain(`about ${a.move}% against you can end it. A fast move may leave nothing.`);
  });
  it("how much can I lose: 'not more' only where the money of a market stands apart", () => {
    show(item()); expect(said("answer-loss")).toContain("All you put in, not more"); cleanup();
    show(item({ bySeat: undefined })); expect(said("answer-loss")).toContain("All your money here"); expect(said("answer-loss")).not.toContain("not more");
    // a market of the kind from before the price servers: the page has no order box for it, and a close there can be refused
    expect(said("answer-in")).toContain("Not nowThis market takes no orders."); expect(said("answer-out")).toContain("Not always"); expect(said("answer-out")).not.toContain("Yes");
  });
  it("can I get out: no plain yes without a price or after the end, and with one the three things that can go wrong", () => {
    show(item()); for (const x of ["Without a fee", "At the worse of live and market price.", "With price jumps or a thin vault: minutes, or only part.", "The market can close you early: see Details."]) expect(said("answer-out")).toContain(x); expect(said("info-others-close")).toContain("closed without its owner"); cleanup();
    show(item({ priceCheck: "old" })); expect(said("answer-out")).toContain("Once there is a price"); expect(said("answer-out")).toContain("If no fresh price comes soon, ask again."); expect(said("answer-out")).not.toContain("Yes"); cleanup();
    show(item({ status: 2 })); expect(said("answer-out")).toContain("At the last price"); expect(said("answer-out")).not.toContain("Yes"); expect(said("answer-in")).toContain("This market has ended.");
  });
  it("who is behind it: the creator with a way to them, their vault, the insurance; what a gain can meet is in Details", () => {
    show(item()); const k = creator.toBase58(); expect(screen.getByTestId("answer-who").querySelector("a")!.getAttribute("href")).toBe(`/trader/${k}`); expect(said("answer-who")).toContain(`${k.slice(0, 4)}…${k.slice(-4)}`); expect(said("answer-who")).toContain("The creator's vault of $18,000 takes the other side. Insurance: $200.");
    expect(said("info-vault")).toContain("may not be paid in full"); expect(said("info-vault")).toContain("While the market is running, the creator cannot take it out as long as someone holds a position opened from the order box."); cleanup();
    for (const o of [{ status: 2 }, { bySeat: undefined }]) { show(item(o)); expect(said("info-vault")).not.toContain("cannot take it out"); cleanup(); }
    show(item({ creator: null })); expect(said("answer-who")).toContain("Who is behind it?–The vault of");
  });
});

/** what the programs do not do is not said (the sentence check of 30 Dec; row numbers are its table's) */
const noBook = (o: object = {}) => { const { book: _b, ...plain } = limitsOf(18_000n * U); return item({ limitsInput: plain, limits: limitsView(plain as never), ...o }); };
/** all of the panel, every "?" opened */
const allSaid = () => { const p = screen.getByTestId("lean-market-info"); p.querySelectorAll("dt button").forEach((b) => fireEvent.click(b)); return p.textContent!.replace(/\s+/g, " "); };
describe("only what is true here", () => {
  it("rows 8 and 52: where nothing new can be opened there is no room to name, and an ended market has none left", () => {
    show(item()); expect(said("answer-in")).toContain("Long up to $"); expect(said("lean-limits")).toContain("Room left"); cleanup();
    show(item({ halted: true })); expect(screen.queryByTestId("info-room")).toBeNull(); expect(said("answer-in")).not.toContain("more"); cleanup();
    show(item({ status: 2 })); expect(screen.queryByTestId("info-room")).toBeNull(); expect(said("answer-in")).toBe("Can I get in?Not nowThis market has ended."); expect(said("lean-limits")).not.toContain("Room left");
  });
  it("rows 6 and 22: no price at all is no price: no yes", () => {
    show(item({ priceCheck: "no-price" })); expect(said("answer-out")).toContain("Once there is a price"); expect(said("answer-out")).not.toMatch(/Yes|without a fee/i);
  });
  it("row 25: 'the market can close you early' only where Details lists such closes", () => {
    show(item()); expect(said("answer-out")).toContain("The market can close you early: see Details."); expect(screen.queryByTestId("info-others-close")).not.toBeNull(); cleanup();
    show(noBook()); expect(screen.queryByTestId("info-others-close")).toBeNull(); expect(said("answer-out")).not.toContain("close you early");
  });
  it("rows 28 and 36: a close at a worse price by force only where the page's program does it", () => {
    show(item()); expect(said("info-protection")).toContain("closed 0.50% worse than the market's price"); expect(allSaid()).toContain("They fill 0.50% worse than it"); cleanup();
    show(item({ bySeat: undefined })); expect(said("info-protection")).not.toContain("worse than the market"); const all = allSaid(); expect(all).toContain("Liquidations are checked at it."); expect(all).not.toContain("They fill");
  });
});

describe("the words say no more than the programs do", () => {
  it("rows 1, 14, 39, 42, 53, 54, 55 and 56", () => {
    const it_ = item(); (it_ as { limits: object }).limits = { ...it_.limits, alwaysExitUnits: U, targetX100: 2000n }; show(it_);
    expect(said("answer-in")).toContain("Less leverage if crowded.");
    expect(screen.getByTestId("lean-funding-line").getAttribute("title")).toMatch(/^When there is funding,/); expect(allSaid()).not.toContain("all the time");
    expect(said("info-others-close")).toContain("In three more cases"); expect(said("info-others-close")).toContain("when a position on the other side ends owing more than it had, yours can be made smaller.");
    expect(said("info-protection")).toContain("insurance fund pays, and positions on the other side can be made smaller in the same step."); expect(said("info-protection")).not.toContain("pays first");
    const lines = said("lean-limits"); expect(lines).toContain("at most 1x each epoch."); expect(lines).not.toContain("as the vault grows");
    expect(lines).toContain("A close costs no spread and no fee."); expect(lines).toContain("or go only in part."); expect(lines).not.toContain("at any time");
    expect(lines).toContain("close without a spread, at the worse of market and live price."); cleanup();
    show(noBook()); expect(said("lean-limits")).toContain("you may have to wait."); expect(said("lean-limits")).not.toContain("peer-to-peer");
  });
  it("row 22 where the page has no order box: nothing to ask", () => {
    show(item({ bySeat: undefined, priceCheck: "old" })); expect(said("answer-out")).toContain("A close needs a fresh price."); expect(said("answer-out")).not.toContain("ask");
  });
});

describe("what the release review found (rw-release4268-1231-r1)", () => {
  it("R2: where the first answer is 'Not now', no part of the panel names room to open", () => {
    show(item()); expect(said("lean-limits")).toContain("Room left"); cleanup();
    for (const o of [{ halted: true }, { held: true }, { priceCheck: "old" }, { unlisted: true }, { status: 2 }]) {
      show(item(o)); expect(said("answer-in")).toContain("Not now"); expect(screen.getByTestId("lean-market-info").textContent).not.toMatch(/Room left|to buy, \$|Long up to/); cleanup();
    }
  });
  it("R3: a halted market whose price is old or absent says 'Once there is a price', whatever refusal comes first", () => {
    for (const ageSlots of [null, 3_000n]) {
      show(item({ halted: true, priceCheck: "halted", tokenPrice: { price: ageSlots === null ? 0n : P, ageSlots, capUsd: 0n, check: "halted" } }));
      expect(said("answer-out")).toContain("Once there is a price"); expect(said("answer-out")).not.toContain("Without a fee"); cleanup();
    }
    show(item({ halted: true, priceCheck: "halted", tokenPrice: { price: P, ageSlots: 5n, capUsd: 0n, check: "halted" } })); expect(said("answer-out")).toContain("Without a fee");
  });
});

it("a price is gone from the 101st slot on, not at the 100th", async () => {
  const { priceGone } = await import("@/lib/engine/addons/views/user-price");
  expect([priceGone({ ageSlots: 100n }), priceGone({ ageSlots: 101n }), priceGone({ ageSlots: null })]).toEqual([false, true, true]);
});
