// @vitest-environment happy-dom
/**
 * truth-06 through the order box itself: LONG 8 at $100 with a cap of $1,000 on each side. Selling 12 closes 8 and opens SHORT 4 ($400), which the program takes (truth-06.it.test.ts);
 * the box compared all 12 ($1,200) with the cap and kept its button off.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";

const acc = vi.hoisted(() => ({ wallet: null as any, tokenBalance: 500_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
}));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));

import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, F = fixtureLimits, P = F.market.markPrice;
const limits = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } };

const PX = 100n * U;
const flip = (tokens: string) => {
  const pos = { side: "long", size: 8n * U, notional: 800n * U, marketId: "x", marketAddress: "x", unsettledPnl: 0n };
  const it = {
    address: k(), label: "BONK", asset: "BONK", markPrice: PX, limitsInput: { ...limits, lpSigned: -8n * U, taker: { signed: 8n * U, recSigned: 8n * U }, market: { ...limits.market, markPrice: PX, oiLong: 8n * U, oiShort: 8n * U, rawBasisLong: 8n * U, rawBasisShort: 8n * U } },
    limits: { spreadBps: 100n, roomBuy: 100_000n * U, roomSell: 100_000n * U, maxLevX100: 500n, usersLong: 8n * U, usersShort: 0n },
    margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, tokenPrice: { capUsd: 1_000n * U, ageSlots: 1n },
    position: { side: "long", notional: 800n * U }, status: 0, funding: { kind: "none" }, trading: { stage: "ready" },
  } as unknown as MarketItem;
  const desk = {
    view: { address: k(), seat: { wallet: acc.wallet, asked: false, forced: false, seq: 1n, keys: [], portfolio: k() }, account: { equity: 1_000n * U, capital: 840n * U, lockedMargin: 160n * U, positions: [pos] }, slot: 100n },
    readError: null, lane: { alive: 3, away: false, slot: 100n, prices: [PX, PX], capUsd: 1_000n * U, minUsd: 5n * U },
    mayTrade: true, knows: true, myKey: k(), busy: null, status: null, trade: vi.fn(async () => true), close: async () => true,
  } as unknown as SeatDesk;
  render(<SeatTicket it={it} d={desk} buys={false} setBuys={() => {}} />);
  if (screen.getByTestId("seat-size-unit").textContent !== "BONK") fireEvent.click(screen.getByTestId("seat-size-unit"));
  fireEvent.change(screen.getByTestId("seat-size-input"), { target: { value: tokens } });
  return { off: (screen.getByTestId("seat-submit") as HTMLButtonElement).disabled, why: screen.queryByTestId("seat-stop")?.textContent ?? null };
};
describe("truth-06: an order that turns the position round, in the order box", () => {
  beforeEach(() => { __forgetTypedForTest(); acc.wallet = k(); acc.tokenBalance = 500n * U; });
  afterEach(() => { cleanup(); __forgetTypedForTest(); });
  it("only the part that opens is held against the cap: 12 sold with 8 held goes out", () => { expect(flip("12")).toEqual({ off: false, why: null }); });
  it("control: 8 closed and 11 opened is over the cap", () => { const r = flip("19"); expect(r.off).toBe(true); expect(r.why).toMatch(/limit on this side|full|too large/); });
});
