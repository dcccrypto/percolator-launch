// @vitest-environment happy-dom
/**
 * Two things the ticket must get right for a person (ui-ticket-0126):
 *   1. entry against price, said in place, is the known split of the result (seat/pnl.ts) and adds up to it;
 *   2. a working button keeps the words it was pressed with, also when the page around it has moved on, and may grow instead of letting them out.
 * No money rule is tested or changed here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { SeatClose, SeatTicket } from "@/components/lean/addons/SeatTicket";
import { SplitLine, signedUsd, splitParts } from "@/components/lean/app/SplitLine";
import { __forgetEntriesForTest, put, type Book } from "@/lib/engine/addons/seat/entry";
import { pnlParts } from "@/lib/engine/addons/seat/pnl";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "./limits-fixture";
import { K_SCALE } from "@percolator/lean";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, me = k(), at: PublicKey = k(), P = fixtureLimits.market.markPrice;
/** the position of Khubair's test: 100.086 contracts, the price 1.39 at the fill, got in at 1.4156 */
const HELD = 100_086_000n, AT_FILL = 1_390_000n, FILL = 1_415_600n, book: Book = { seq: 3n, held: HELD, cost: HELD * FILL, mark: HELD * AT_FILL, k: 0n };
const item = (o: object = {}) => ({ address: at, label: "RAY", asset: "RAY", markPrice: P, limitsInput: fixtureLimits, limits: { spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, riskCfg: k(), position: null, status: 0,
  funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const seat = (size = 0n) => ({ address: at, seat: { asked: false, askTime: 0n, askSlot: 990n, ownSlot: 990n, askQty: 1n << 63n, keys: [], portfolio: at, seq: 3n }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: size ? [{ side: "long", size, notional: (size * P) / U, pnl: 0n }] : [] } });
const desk = (o: object = {}) => ({ view: null, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: false, knows: true, myKey: null, busy: null, status: null,
  trade: async () => true, enter: async () => true, leave: async () => true, close: async () => true, askClose: async () => true, removeKey: async () => true, settleClose: async () => true, dropClose: async () => true, clear: async () => true, ...o }) as unknown as SeatDesk;
/** "+$1.00" / "-$2.70" as cents */
const centsOf = (t: string): number => { const m = /([+-]?)\$([\d,]+\.\d\d)/.exec(t); if (!m) throw new Error(`no amount in "${t}"`); return Math.round(Number(m[2]!.replace(/,/g, "")) * 100) * (m[1] === "-" ? -1 : 1); };

beforeEach(() => { acc.wallet = me; acc.tokenBalance = 5_000n * U; });
afterEach(() => { cleanup(); __forgetTypedForTest(); __forgetEntriesForTest(); window.localStorage.clear(); });

describe("entry against price is the known split", () => {
  const market = (mark: bigint) => ({ markPrice: mark, kLong: 0n, kShort: 0n, oiLong: HELD, oiShort: HELD, rawBasisLong: HELD, rawBasisShort: HELD });

  it("price moved and cost to open are the parts of the result, to the unit", () => {
    const p = pnlParts(book, market(1_400_000n), 1_400_000n, 10n)!, parts = splitParts(p);
    expect(parts.map((x) => x.label).slice(0, 2)).toEqual(["price moved", "cost to open"]);
    expect(parts[0]!.v).toBe(p.priceMove);
    expect(parts[1]!.v).toBe(-(p.entryCost! + p.fee));
    expect(parts.reduce((s, x) => s + x.v!, 0n)).toBe(p.net);
    render(<SplitLine p={p} testid="s" />); expect(screen.getByTestId("s-funding").textContent).toBe(signedUsd(p.funding!));
    expect(screen.getByTestId("s-move").textContent).toBe("+$1.00");
    expect(screen.getByTestId("s-cost").textContent).toBe(signedUsd(-(p.entryCost! + p.fee)));
  });

  it("where the price at the fill is not known here it does not make one up: the price since the fill, and the fee", () => {
    const p = pnlParts({ seq: 3n, held: HELD, cost: HELD * FILL }, market(1_390_000n), 1_390_000n, 10n)!, parts = splitParts(p);
    expect(p.entryCost).toBeNull();
    expect(parts.map((x) => x.label)).toEqual(["price since your fill", "fee to open", "funding"]);
    expect(parts.reduce((s, x) => s + (x.v ?? 0n), 0n)).toBe(p.net);
  });

  it("funding is always one of the parts: what it came to, nothing, or that it is not known here", () => {
    const paid = pnlParts({ ...book, k: book.mark! * K_SCALE + 5_000_000n * K_SCALE * U }, { ...market(1_390_000n), kLong: 1_390_000n * K_SCALE }, 1_390_000n, 10n)!; expect(paid.funding).toBe(-5_000_000n);
    render(<><SplitLine p={paid} testid="a" /><SplitLine p={{ ...paid, funding: 0n }} testid="b" /><SplitLine p={{ ...paid, funding: null }} testid="c" short /></>);
    expect(["a", "b", "c"].map((x) => screen.getByTestId(`${x}-funding`).textContent)).toEqual(["-$5.00", "$0.00", "not known"]);
  });

  it("over the close buttons: the entry, and two parts that add up to what closing all would come to", () => {
    put(at.toBase58(), { ...book, held: 10n * U, cost: 10n * U * ((P * 102n) / 100n), mark: 10n * U * P });
    render(<SeatClose it={item()} d={desk({ view: seat(10n * U), mayTrade: true })} />);
    const whole = centsOf(screen.getByTestId("seat-close-result").textContent!);
    const move = centsOf(screen.getByTestId("seat-split-move").textContent!), cost = centsOf(screen.getByTestId("seat-split-cost").textContent!);
    expect(cost).toBeLessThan(0);
    expect(Math.abs(move + cost - whole)).toBeLessThanOrEqual(1);
    expect(screen.getByTestId("seat-open").textContent).toContain("got in at");
  });
});

describe("a working button", () => {
  it("keeps the words it was pressed with when the seat appears half-way, says what it does, and may grow with them", () => {
    const view = (d: SeatDesk) => <SeatTicket it={item()} d={d} buys setBuys={() => {}} />;
    const r = render(view(desk()));
    fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "100" } });
    const button = () => screen.getByTestId("seat-submit") as HTMLButtonElement, pressed = button().textContent!;
    expect(pressed).toMatch(/^Buy \$(99\.\d\d) RAY$/); // $100 leaves the wallet, fee and spread inside it
    // the money has landed, the order is still out: the page would now work the order out of the money that is here
    r.rerender(view(desk({ view: seat(), busy: "buy" })));
    expect(button().textContent).toContain(pressed);
    expect(button().textContent).toContain("Preparing"); expect(button().textContent).not.toContain("wallet"); // it has not been asked yet
    expect(button().disabled).toBe(true);
    expect(button().getAttribute("aria-busy")).toBe("true");
    r.rerender(view(desk({ view: seat(), busy: "buy", status: { tone: "busy", text: "Waiting for your wallet…", wallet: true } })));
    expect(button().textContent).toContain(pressed);
    expect(button().textContent).toContain("Confirm in wallet");
    // held back by the servers: it is being checked, not filled
    r.rerender(view(desk({ view: seat(), busy: "buy", status: { tone: "busy", stage: "held", text: "x" } })));
    expect(button().textContent).toContain("Checking");
    expect(button().textContent).not.toContain("Filling");
    for (const cls of ["h-auto!", "min-h-11", "whitespace-normal"]) expect(button().className).toContain(cls);
  });
});
