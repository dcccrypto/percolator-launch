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
const box = () => screen.getByTestId("seat-size-input") as HTMLInputElement, text = (id: string) => screen.getByTestId(id).textContent!;
const type = (v: string) => fireEvent.change(box(), { target: { value: v } });
afterEach(() => { cleanup(); __forgetTypedForTest(); sent = []; });

describe("a market of 1,000 tokens a unit", () => {
  it("is named by its ticker alone", () => { expect(marketName(item, [item])).toBe("PENGU"); });
  it("tokens in, units signed; one token's price shown, and the limit shown is never stricter than the signed one", () => {
    acc.wallet = me; render(<SeatTicket it={item} d={desk()} buys setBuys={() => {}} />);
    expect(text("seat-price")).toBe("$0.1");
    fireEvent.click(screen.getByTestId("seat-size-unit")); type("2500"); // 2,500 tokens = 2.5 units = $250
    expect(text("seat-size-other")).toBe("≈ $250.00 · all your money here: 0.5×"); expect(text("seat-expected")).toBe("$0.1002");
    fireEvent.click(screen.getByTestId("seat-submit"));
    expect(sent[0]!.qty).toBe(2_500_000n);
    expect(Number(text("seat-worst").slice(1)) * 1e6 * 1000).toBeGreaterThanOrEqual(Number(sent[0]!.worst));
  });
  it("with a unit that could not be read nothing opens, in tokens or in dollars, and no price is guessed", () => {
    acc.wallet = me; render(<SeatTicket it={{ ...item, unitExp: null } as never} d={desk()} buys setBuys={() => {}} />);
    for (const press of [() => {}, () => fireEvent.click(screen.getByTestId("seat-size-unit"))]) {
      press(); fireEvent.change(screen.getByTestId("seat-size-input"), { target: { value: "100" } });
      expect((screen.getByTestId("seat-submit") as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByTestId("seat-expected").textContent).not.toMatch(/\d\.\d{3}/);
    }
    expect(screen.getByTestId("seat-stop").textContent).toBe(NO_UNIT);
  });
  it("switching from dollars gives the size in tokens, and it signs as the same units", () => {
    acc.wallet = me; render(<SeatTicket it={item} d={desk()} buys setBuys={() => {}} />);
    type("100"); expect(text("seat-size-other")).toBe("≈ 1,000 PENGU · all your money here: 0.2×");
    fireEvent.click(screen.getByTestId("seat-size-unit")); expect(box().value).toBe("1000");
    fireEvent.click(screen.getByTestId("seat-submit")); expect(sent[0]!.qty).toBe(1n * U);
  });
});
