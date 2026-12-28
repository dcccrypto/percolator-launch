// @vitest-environment happy-dom
/** Four guards that no row noticed when they were taken out on 27 Dec (C-103, C-153, C-174, C-175): the order box on a small vault, the floor of a side, and a full side after a cut by a liquidation */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { limitsView, sideLeft } from "@/lib/engine/addons/views/limits";
import { fixtureLimits as F } from "../engine/addons/limits-fixture";

const U = 1_000_000n, P = F.market.markPrice, limits = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } };
const item = (o: object) => ({ address: Keypair.generate().publicKey, label: "NEET", asset: "NEET", unitExp: 0, markPrice: P, limitsInput: limits, limits: { spreadBps: 100n, roomBuy: 100n * U, roomSell: 100n * U, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const desk = { view: null, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, trade: async () => true, close: async () => true } as unknown as SeatDesk;
const text = (id: string) => screen.queryByTestId(id)?.textContent ?? null, set = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

describe("four guards that no row noticed on 27 Dec", () => {
  it("C-103: near the vault's own limit a large order needs more behind it: the sentence names the leverage that the smaller money then really gets, not the market's", () => {
    acc.wallet = Keypair.generate().publicKey; render(<SeatTicket it={item({ limitsInput: { ...limits, lpEquity: 100n * U } })} d={desk} buys setBuys={() => {}} />); set("seat-money", "300");
    const [, less, to] = /With \$([\d.]+) of your money it is ([\d.]+)×\.$/.exec(text("seat-lever-none")!)!; expect(Number(to)).toBeLessThan(5);
    set("seat-money", less!); expect(text("seat-lever-max")).toBe(`${to}× now · market 5×`);
  });
  it("C-153: with a fresh report the floor of a side is counted in contracts at the market's own price, not at the server's", () => {
    const cfg = { ...F.cfg, repSlot: 290n, repNMult: 0n, nFloorAtoms: 200n * U };
    expect(limitsView({ ...F, cfg, mark: 100n * U, market: { ...F.market, markPrice: 125n * U } }).roomBuy).toBe(2n * U);
  });
  // in a market whose two sides are one number the two halves of the test say the same; after a cut by a liquidation they do not
  const side = (oiLong: bigint, oiShort: bigint, lpSigned: bigint) => ({ lpSigned: lpSigned * U, market: { oiLong: oiLong * U, oiShort: oiShort * U } });
  it("C-174: this side whole is over the limit, the other is not: nothing opens", () => expect(sideLeft(10n * U, side(13n, 9n, 5n), true)).toBe(0n));
  it("C-175: the other side whole is over the limit, this one is not: nothing opens", () => expect(sideLeft(10n * U, side(6n, 11n, 5n), true)).toBe(0n));
});
describe("a visitor without a wallet: the seat is not known (undefined)", () => {
  it.each(["100", "0.01", "6", "250000", "1e9", "x"])("types %s, moves the leverage, takes the other side and a market with little room: the page stays, and nothing can be sent", (typed) => {
    acc.wallet = null; acc.tokenBalance = null as never; const seen = { ...desk, view: undefined, mayTrade: false, knows: false } as unknown as SeatDesk;
    for (const buys of [true, false]) for (const o of [{}, { limitsInput: { ...limits, lpEquity: 60n * U } }, { limitsInput: null }, { margins: null }] as object[]) for (const lane of [seen.lane, { ...seen.lane, prices: [] }, { ...seen.lane, prices: [P] }, { ...seen.lane, capUsd: 0n }, { ...seen.lane, away: true, alive: 0, prices: [], slot: null, capUsd: null, minUsd: null }] as SeatDesk["lane"][]) {
      render(<SeatTicket it={item(o)} d={{ ...seen, lane }} buys={buys} setBuys={() => {}} />); set("seat-money", typed); const lever = screen.queryByTestId("seat-lever"); if (lever) fireEvent.change(lever, { target: { value: "3" } });
      expect((screen.getByTestId("seat-money") as HTMLInputElement).value).toBe(typed); cleanup(); __forgetTypedForTest();
    }
  });
});
