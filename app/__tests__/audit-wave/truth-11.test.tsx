// @vitest-environment jsdom
/**
 * Repro + Control for aw-app-truth-1225-11:
 * Three UI truth glitches on `SeatTicket` / `SeatClose` / `SeatMoney` (`components/lean/addons/SeatTicket.tsx`):
 *   (1) Line 314 (`SeatMoney`): "Withdraw free" stays ENABLED even when `freeOf === 0n` ("Free: $0.00"),
 *       letting traders click a guaranteed-failing button.
 *   (2) Line 287 (`SeatClose`): "Close all $X" displays `pos.notional` (chain mark, $100) instead of live
 *       `worth(100)` ($98) whenever `0 < gap < 3%` (`CLOSE_ASK_BPS`), contradicting "Closes at about $98" right below it.
 *   (3) Line 157 (`SeatTicket`): "Away from price now" renders "−0.00%" (buy) / "+0.00%" (sell) when `offBps === 0n`,
 *       and lines 160-161 show "Cost to close: 5.00%" above "Spread + size cost + fee: 0.00 + 0.00 + 0.00%".
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { STATUS } from "@percolator/lean";

vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanAccount: () => ({ wallet: Keypair.generate().publicKey, tokenBalance: 500_000_000n, actions: { busy: null } }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: vi.fn() }),
}));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));

import { SeatClose, SeatMoney, SeatTicket } from "@/components/lean/addons/SeatTicket";
import { expectedFill } from "@/lib/engine/addons/seat/cost";

const U = 1_000_000n;
const pk = () => Keypair.generate().publicKey;

function makeSeat(opts: { capital: bigint; equity: bigint; mark: bigint; live: bigint; size: bigint }) {
  const dex = pk(), mktAddr = pk(), seatAddr = pk(), pfAddr = pk();
  const zero = Object.fromEntries(["maxFrontBps", "maxMoveBps", "fundingCfg", "premiumDecaySlots", "premiumEwma", "totalPosPnl", "insurance", "insFronted", "buffer", "rewardAccrued", "resolvedNum", "resolvedDen"].map((k) => [k, 0n]));
  const coreMarket: any = {
    ...zero, rawBasisLong: opts.size, rawBasisShort: opts.size, activeLegs: 2n,
    dex,
    marketId: 1n, status: STATUS.ACTIVE, markPrice: opts.mark,
    imBps: 2000n, mmBps: 1000n, minMm: 0n, tradeFeeBps: 10n, liqFeeBps: 50n,
    oiLong: opts.size, oiShort: opts.size, maxOi: 1_000_000n * U,
    lastOracleSlot: 100n, maxStaleness: 4500n, realizedPool: 0n, kLong: 0n, kShort: 0n,
  };
  const limitsInput: any = {
    cfg: { bump: 255, venueMode: 0, attMaxTier: 1, version: 1, kinkBps: 5_000n, utilMaxBps: 200n, lLaunch: 500n, lTier: 2_000n, thr: [5_000n * U, 20_000n * U, 100_000n * U], lev: [500n, 1_000n, 2_000n], epochSlots: 12n, minAgeSlots: 0n, t0Slot: 0n, ceilSlot: 0n, bufferSeen: 0n, badDebtSlot: 0n, repLCap: 0n, repNMult: 0n, repDepth: 0n, repSlot: 0n, reportTtl: 216_000n, nFloorAtoms: 200n * U, lastTarget: 500n, padBps: 2_000n, spreadBps: 100n, ceilX100: 500n, maxLevX100: 500n, initLevX100: 500n, rampSlots: 1n, startSlot: 0n, lambdaBps: 5000n, alphaBps: 0n, kCrowdBps: 0n, lpPortfolio: pk(), rcLong: opts.size, rcShort: 0n },
    market: coreMarket, lpEquity: 50_000n * U, lpSigned: -opts.size, nowSlot: 105n,
  };
  const view: any = {
    address: seatAddr, slot: 105n,
    seat: { seq: 1n, portfolio: pfAddr, asked: false, forced: false, askSlot: 0n, askQty: 0n, keys: [] },
    core: { market: coreMarket, portfolio: { dex, owner: pk(), capital: opts.capital, totalLockedMm: 10n * U, totalMm: 10n * U, totalIm: 20n * U, bookedFlat: 0n, legs: [{ index: 0, side: 1, sideName: "long", market: mktAddr, marketId: 1n, rawBasis: opts.size, entryK: 0n, posPnl: 0n, cachedMm: 10n * U, cachedIm: 20n * U, lockedMm: 10n * U }] }, key: mktAddr, slot: 105n },
    account: {
      capital: opts.capital, lockedMargin: 10n * U, equity: opts.equity,
      positions: [{ side: "long", size: opts.size, notional: (opts.size * opts.mark) / U, closeSize: opts.size, pnl: 0n, health: { liqPrice: 80n * U } }],
    },
  };
  const it: any = {
    address: mktAddr, markPrice: opts.mark, coreState: coreMarket, limitsInput,
    margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
    limits: { maxLevX100: 500n, spreadBps: 100n, roomBuy: 10_000n * U, roomSell: 10_000n * U, usersLong: opts.size, usersShort: 0n },
    funding: { kind: "none" }, asset: "TKN", unitExp: -6, bySeat: true,
  };
  const d: any = {
    view, busy: null, knows: true, mayTrade: true, myKey: null, byWallet: false, far: null, stuck: false, under: null, status: null,
    lane: { prices: [opts.live, opts.live, opts.live], slot: 105n, capUsd: 50_000n * U, minUsd: 5n * U, away: false, unknown: false },
    close: vi.fn(), leave: vi.fn(), enter: vi.fn(), askClose: vi.fn(), settleClose: vi.fn(), dropClose: vi.fn(), clear: vi.fn(), end: vi.fn(), removeKey: vi.fn(), trade: vi.fn(), dropFar: vi.fn(),
  };
  return { it, d };
}

afterEach(cleanup);

describe("aw-app-truth-1225-11: SeatMoney zero-free button, SeatClose 2% gap amount, and -0.00% sign", () => {
  it("REPRO: SeatMoney offers to send money at $0.00 free, SeatClose shows mark $100 instead of live $98, and offBps=0 shows '−0.00%'", () => {
    // 1) Free === 0n (capital $10 + locked $10 = $20 == 20% IM on $100 position)
    const zeroFree = makeSeat({ capital: 10n * U, equity: 20n * U, mark: 100n * U, live: 98n * U, size: 1n * U });
    render(<><SeatMoney d={zeroFree.d} it={zeroFree.it} /><SeatClose d={zeroFree.d} it={zeroFree.it} /></>);
    const freeText = screen.queryByTestId("seat-free");
    const withdrawBtn = screen.queryByTestId("seat-withdraw");
    const closeBtnText = screen.getByTestId("seat-close-size").textContent;
    const closeAboutText = screen.getByTestId("seat-close-about").textContent;
    cleanup();

    // 2) offBps === 0n on close when live === mark === $100
    const even = makeSeat({ capital: 100n * U, equity: 110n * U, mark: 100n * U, live: 100n * U, size: 1n * U });
    const c = expectedFill({ limits: even.it.limitsInput, prices: [100n * U, 100n * U, 100n * U], mark: 100n * U, capUsd: 50_000n * U, held: 1n * U, buys: false, qty: 1n * U, feeBps: 10n })!;
    expect(c.offBps).toBe(0n);
    render(<SeatTicket it={even.it} d={even.d} buys={false} setBuys={vi.fn()} />);
    const offDisplay = screen.queryByTestId("seat-off")?.textContent ?? ""; // no distance: nothing is said

    console.log("REPRO-11:", { freeText, withdrawBtn, closeBtnText, closeAboutText, offDisplay });
    // nothing is free: no figure and no button that could only fail
    expect(freeText).toBeNull();
    expect(withdrawBtn).toBeNull();
    expect(closeBtnText).toContain("$98");
    expect(offDisplay).not.toMatch(/[+−]0\.00%/);
  });

  it("CONTROL (passes): when free > $0 and gap >= 3% (far), SeatMoney allows withdraw and SeatClose shows live worth", () => {
    const far = makeSeat({ capital: 80n * U, equity: 90n * U, mark: 100n * U, live: 95n * U, size: 1n * U });
    render(<><SeatMoney d={far.d} it={far.it} /><SeatClose d={far.d} it={far.it} /></>);
    expect(screen.getByTestId("seat-free").textContent).not.toBe("$0.00");
    expect((screen.getByTestId("seat-withdraw") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId("seat-close-size").textContent).toContain("$95");
  });
});
