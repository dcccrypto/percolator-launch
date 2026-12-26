// @vitest-environment happy-dom
/**
 * Repro + Control for Idea #9 & #10:
 *  - (A) `SeatTicket.tsx:87`: `capLine(capUsd ? { capUsd } : undefined, ...)` treats `capUsd === 0n`
 *    as falsy (`undefined`!). When `d.lane.capUsd === null` (servers haven't sent cap yet) and
 *    `it.tokenPrice.capUsd === 0n`, `waits` only checks `d.lane.capUsd === 0n`, so BOTH `waits` and
 *    `cap` are `null`, leaving `seat-submit` ENABLED to submit an opening order on a $0-cap market!
 *  - (B) `MarketLimitsPanel.tsx:30` + `LaunchTokenPanel.tsx:156`: `EnableTradingBox` removed the
 *    open form for `item.mint && stage === "no-risk"` and links to `/create`, while `LaunchTokenPanel`
 *    renders only `half.slice(0, 3)` — so a creator's 4th unfinished token market has NO Finish button
 *    on `/my-markets` AND is hidden on `/create`!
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

describe("aw2-15: SeatTicket treats tokenPrice.capUsd === 0n as falsy (unlimited) when lane.capUsd is null", () => {
  beforeEach(() => { __forgetTypedForTest(); acc.wallet = k(); acc.tokenBalance = 500n * U; });
  afterEach(() => { cleanup(); __forgetTypedForTest(); });

  it("control: when tokenPrice.capUsd is 1n ($0.000001) and lane.capUsd is null, capLine blocks a $50 opening", () => {
    const it = {
      address: k(), label: "BONK", asset: "BONK", markPrice: P,
      limitsInput: limits,
      limits: { spreadBps: 100n, roomBuy: 100_000n * U, roomSell: 100_000n * U, maxLevX100: 500n, usersLong: 0n, usersShort: 0n },
      margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
      tokenPrice: { capUsd: 1n, ageSlots: 1n },
      position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" },
    } as unknown as MarketItem;
    const desk = {
      view: { address: k(), seat: { wallet: acc.wallet, asked: false, forced: false, seq: 1n, keys: [], portfolio: k() }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] }, slot: 100n },
      readError: null,
      lane: { alive: 3, away: false, slot: 100n, prices: [P, P], capUsd: null, minUsd: 5n * U },
      mayTrade: true, knows: true, myKey: k(), busy: null, status: null,
      trade: vi.fn(async () => true), close: async () => true,
    } as unknown as SeatDesk;

    render(<SeatTicket it={it} d={desk} buys={true} setBuys={() => {}} />);
    fireEvent.change(screen.getByTestId("seat-size-input"), { target: { value: "50" } });
    expect((screen.getByTestId("seat-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("seat-stop").textContent).toMatch(/cap|limit|room|open/i);
  });

  it("repro: when tokenPrice.capUsd is 0n (falsy!) and lane.capUsd is null, SeatTicket passes undefined to capLine and enables Buy $50!", () => {
    const it = {
      address: k(), label: "BONK", asset: "BONK", markPrice: P,
      limitsInput: limits,
      limits: { spreadBps: 100n, roomBuy: 100_000n * U, roomSell: 100_000n * U, maxLevX100: 500n, usersLong: 0n, usersShort: 0n },
      margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
      tokenPrice: { capUsd: 0n, ageSlots: 1n },
      position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" },
    } as unknown as MarketItem;
    const desk = {
      view: { address: k(), seat: { wallet: acc.wallet, asked: false, forced: false, seq: 1n, keys: [], portfolio: k() }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] }, slot: 100n },
      readError: null,
      lane: { alive: 3, away: false, slot: 100n, prices: [P, P], capUsd: null, minUsd: 5n * U },
      mayTrade: true, knows: true, myKey: k(), busy: null, status: null,
      trade: vi.fn(async () => true), close: async () => true,
    } as unknown as SeatDesk;

    render(<SeatTicket it={it} d={desk} buys={true} setBuys={() => {}} />);
    fireEvent.change(screen.getByTestId("seat-size-input"), { target: { value: "50" } });
    // Expected: capUsd === 0n MUST block opening (even stricter than capUsd === 1n)!
    expect((screen.getByTestId("seat-submit") as HTMLButtonElement).disabled).toBe(true);
  });
});
