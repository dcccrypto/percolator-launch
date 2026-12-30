// @vitest-environment happy-dom
/**
 * The market panel of the trade page: five questions, each answered from what the page has read, in under 120 words; all the rest behind one "Details", and no fact a second time in view.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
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
  it("what does it cost: spread and fee in one figure, of the position, with an example this market takes and the most a big order pays", () => {
    const it_ = item(); show(it_); const a = answersOf(it_), i = inputOf(it_)!; expect(a.openBps).toBe(110n);
    expect(said("answer-cost")).toMatch(/1\.10% to openOf the position: \$\d+\.\d\d on \$100 at [\d.]+×\./); expect(said("answer-cost")).toContain(`Big orders up to ${(Number(110n + i.cfg.utilMaxBps) / 100).toFixed(2)}%.`);
    expect(said("info-cost")).toMatch(/\$100 at ([\d.]+)× holds a little less than \$\d+\./); expect(a.example!.cost).toBeGreaterThan(0n);
    // never less than the rate on the size that the order box would open
    const l: Lever = { limits: i, mark: P, base: P, capUsd: i.capUsd, held: 0n, buys: true, money: 100n * U, feeBps: 10n }, at = opening(l, qtyForLever(l, Number(a.leverX100) / 100, largestOpen(l)))!;
    expect(a.example!.cost).toBeGreaterThanOrEqual(at.cost); expect(Number(a.example!.cost)).toBeLessThan(Number(at.value) * 0.0115);
  });
  it("a market too small for $100 names $10, one too small for that names no money", () => {
    const small = item({}, 400n * U), none = item({}, 20n * U); expect(exampleOf(small, inputOf(small), answersOf(small).leverX100)?.money).toBe(10n * U); expect(answersOf(none).example).toBeNull();
    show(none); expect(said("answer-cost")).toMatch(/Of the whole position, not of your money\. Big orders/); expect(said("answer-cost")).not.toContain("$");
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
    show(item()); for (const x of ["Yes, without a fee", "At the worse of live and market price.", "After price jumps it can take minutes.", "The market can close you early: see Details."]) expect(said("answer-out")).toContain(x); expect(said("info-others-close")).toContain("closed without its owner"); cleanup();
    show(item({ priceCheck: "old" })); expect(said("answer-out")).toContain("Once there is a price"); expect(said("answer-out")).not.toContain("Yes"); cleanup();
    show(item({ status: 2 })); expect(said("answer-out")).toContain("At the last price"); expect(said("answer-out")).not.toContain("Yes"); expect(said("answer-in")).toContain("This market has ended.");
  });
  it("who is behind it: the creator with a way to them, their vault, the insurance; what a gain can meet is in Details", () => {
    show(item()); const k = creator.toBase58(); expect(screen.getByTestId("answer-who").querySelector("a")!.getAttribute("href")).toBe(`/trader/${k}`); expect(said("answer-who")).toContain(`${k.slice(0, 4)}…${k.slice(-4)}`); expect(said("answer-who")).toContain("The creator's vault of $18,000 takes the other side. Insurance: $200.");
    expect(said("info-vault")).toContain("may not be paid in full"); expect(said("info-vault")).toContain("cannot take it out while anyone has a position here"); cleanup();
    show(item({ creator: null })); expect(said("answer-who")).toContain("Who is behind it?–The vault of");
  });
});
