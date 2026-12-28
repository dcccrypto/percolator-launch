// @vitest-environment happy-dom
/** A market that counts in 1,000 tokens (a cheap token): the ticket is typed and read in tokens at one token's price, and what is signed is the market's units. */
import { NO_UNIT } from "@/lib/engine/per-token";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { marketName } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "./limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, me = k(), at = k(), P = fixtureLimits.market.markPrice; // $100 per unit of 1,000 tokens = $0.10 a token
const item = { address: at, label: "PENGU", asset: "PENGU", unitExp: -9, mint: k().toBase58(), markPrice: P, limitsInput: fixtureLimits, limits: { spreadBps: 20n, roomBuy: 1_000n * U, roomSell: 1_000n * U }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, riskCfg: k(), position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" } } as unknown as MarketItem;
let sent: Parameters<SeatDesk["trade"]>[0][] = [];
const desk = () => ({ view: { address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] } }, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, trade: async (w: Parameters<SeatDesk["trade"]>[0]) => { sent.push(w); return true; } }) as unknown as SeatDesk;
/** long 5 units (5,000 tokens): only on the other side of a position is a size typed */
const held = () => { const d = desk(); return { ...d, view: { ...d.view!, account: { ...d.view!.account, positions: [{ side: "long", size: 5n * U, notional: 500n * U, pnl: 0n }] } } } as unknown as SeatDesk; };
const box = () => screen.getByTestId("seat-size-input") as HTMLInputElement, text = (id: string) => screen.getByTestId(id).textContent!;
const type = (v: string) => fireEvent.change(box(), { target: { value: v } });
afterEach(() => { cleanup(); __forgetTypedForTest(); sent = []; });

describe("a market of 1,000 tokens a unit", () => {
  it("is named by its ticker alone", () => { expect(marketName(item, [item])).toBe("PENGU"); });
  it("money in: the size is said in tokens, units are signed; one token's price shown, and the limit shown is never stricter than the signed one", () => {
    acc.wallet = me; render(<SeatTicket it={item} d={desk()} buys setBuys={() => {}} />);
    expect(text("seat-price")).toBe("0.1000");
    fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "250" } }); // $250 at 1x: a little under 2,500 tokens, fee and spread inside
    expect(text("seat-expected")).toBe("0.1002");
    fireEvent.click(screen.getByTestId("seat-submit"));
    const { qty } = sent[0]!; expect(qty).toBeGreaterThan(2_480_000n); expect(qty).toBeLessThan(2_500_000n);
    expect(Math.abs(Number(screen.getByTestId("seat-size").parentElement!.textContent!.split(/\$[\d,]+\.\d\d/)[1]!.replace(/[^0-9.]/g, "")) - Number(qty) / 1_000)).toBeLessThanOrEqual(0.5); // 1,000 tokens are 1,000,000 units
    expect(Number(text("seat-worst").slice(1)) * 1e6 * 1000).toBeGreaterThanOrEqual(Number(sent[0]!.worst));
  });
  it("tokens in, units signed: how much of a position goes", () => {
    acc.wallet = me; render(<SeatTicket it={item} d={held()} buys={false} setBuys={() => {}} />);
    fireEvent.click(screen.getByTestId("seat-size-unit")); type("2500"); // 2,500 of 5,000 tokens = 2.5 units = $250
    expect(text("seat-size-other")).toBe("$250.00"); expect(text("seat-expected")).toBe("0.1000"); // closing pays no spread
    fireEvent.click(screen.getByTestId("seat-submit"));
    expect(sent[0]!.qty).toBe(2_500_000n);
    expect(Number(text("seat-worst").slice(1)) * 1e6 * 1000).toBeLessThanOrEqual(Number(sent[0]!.worst));
  });
  it("with a unit that could not be read nothing opens and nothing is sized in tokens or in dollars, and no price is guessed", () => {
    const off = () => (screen.getByTestId("seat-submit") as HTMLButtonElement).disabled, unread = { ...item, unitExp: null } as never;
    acc.wallet = me; render(<SeatTicket it={unread} d={desk()} buys setBuys={() => {}} />);
    fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "100" } });
    expect(off()).toBe(true); expect(text("seat-stop")).toBe(NO_UNIT); expect(text("seat-expected")).not.toMatch(/\d\.\d{3}/); cleanup(); __forgetTypedForTest();
    render(<SeatTicket it={unread} d={held()} buys setBuys={() => {}} />); // adding to a position is opening
    fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "100" } });
    expect(off()).toBe(true); expect(text("seat-stop")).toBe(NO_UNIT); expect(text("seat-expected")).not.toMatch(/\d\.\d{3}/);
  });
  it("switching from dollars gives the size in tokens, and it signs as the same units", () => {
    acc.wallet = me; render(<SeatTicket it={item} d={held()} buys={false} setBuys={() => {}} />);
    type("100"); expect(text("seat-size-other")).toBe("1,000");
    fireEvent.click(screen.getByTestId("seat-size-unit")); expect(box().value).toBe("1000");
    fireEvent.click(screen.getByTestId("seat-submit")); expect(sent[0]!.qty).toBe(1n * U);
  });
});
