// @vitest-environment happy-dom
/**
 * What the page must never do: (missing accounts, live price stopped/stale, servers disagreeing: wrong number without a word).
 * Each test asserts the EXPECTED honest behavior.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";

const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;

const mocks = vi.hoisted(() => ({
  markets: [] as unknown[],
  wallet: null as PublicKey | null,
  account: null as unknown,
}));

vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ error: null, adapter: {}, connection: undefined, addons: { ctx: null, caps: { tokenMarkets: true }, loaded: true } }),
  useLeanAccount: () => ({ wallet: mocks.wallet, account: mocks.account, tokenBalance: 0n, quoteDecimals: 6, actions: { busy: null, status: null, error: null }, refresh: async () => {} }),
  useLeanMarkets: () => ({ items: mocks.markets, early: undefined, error: null, addonsError: null, busy: null, status: null, actionError: null, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
}));
vi.mock("@/hooks/lean/useIndexStats", () => ({ useIndexStats: () => ({ forMarket: () => null, volumeOf: () => null }) }));
vi.mock("@/hooks/lean/useEntryPrices", () => ({ useEntryPrices: () => () => null }));
vi.mock("@/hooks/lean/addons/useLivePrice", () => ({
  useLivePrices: () => (it: { markPrice: bigint }) => ({ px: it.markPrice, state: "none" }),
  sinceRead: () => 0n,
  liqAway: () => null,
}));

import { Lane, type Socket } from "@/lib/engine/addons/seat/servers";
import { PositionsTable } from "@/components/lean/app/shared";

function makeSockets() {
  const list: (Socket & { sent: string[]; emit: (msg: unknown) => void })[] = [];
  const make = () => {
    const s: Socket & { sent: string[]; emit: (msg: unknown) => void } = {
      readyState: 1,
      sent: [],
      send(str) { this.sent.push(str); },
      close() { this.readyState = 3; },
      onopen: null, onmessage: null, onclose: null, onerror: null,
      emit(msg) { this.onmessage?.({ data: JSON.stringify(msg) }); },
    };
    list.push(s);
    return s;
  };
  return { list, make };
}

afterEach(() => {
  cleanup();
  mocks.markets = [];
  mocks.wallet = null;
  mocks.account = null;
});

describe("stale prices, server disagreement, missing accounts", () => {
  it("Lane.state() must NOT report server prices as fresh when servers themselves report ageMs = 120,000 ms (stopped 2 min ago)", () => {
    let now = 1_000_000;
    const pool = k();
    const { list, make } = makeSockets();
    const lane = new Lane(["wss://s1", "wss://s2", "wss://s3"], make, () => now);
    const stop = lane.open({ pool, seat: pool, portfolio: null });
    list.forEach((s) => s.onopen?.());

    // Servers reply with a 2-minute-old price (ageMs = 120_000 > PRICE_OLD_MS = 8_000)
    list[0]!.emit({ t: "ready", pool: pool.toBase58(), slot: "100", price: "100000000", capUsd: "1000000000", minUsd: "5000000", ageMs: 120_000 });
    list[1]!.emit({ t: "ready", pool: pool.toBase58(), slot: "100", price: "100000000", capUsd: "1000000000", minUsd: "5000000", ageMs: 120_000 });

    // Lane.live() correctly sees that the price is stopped
    expect(lane.live(pool).state).toBe("stopped");
    // Expected: Lane.state() (consumed by SeatTicket and LeanChart!) must ALSO NOT serve that 2-minute-old price as live prices!
    expect(lane.state(pool).prices).toEqual([]);
    stop();
  });

  it("Lane.live() must NOT silently average two servers that disagree by 100% ($100 vs $200) and call the midpoint '$150 · live'", () => {
    const now = 1_000_000;
    const pool = k();
    const { list, make } = makeSockets();
    const lane = new Lane(["wss://s1", "wss://s2", "wss://s3"], make, () => now);
    const stop = lane.watch(pool);
    list[0]!.onopen?.();
    list[1]!.onopen?.();
    // Server 2 is down; Server 0 reports $100, Server 1 reports $200 (100% disagreement!)
    list[0]!.emit({ t: "ready", pool: pool.toBase58(), slot: "100", price: "100000000", capUsd: "1000000000", minUsd: "5000000", ageMs: 500 });
    list[1]!.emit({ t: "ready", pool: pool.toBase58(), slot: "100", price: "200000000", capUsd: "1000000000", minUsd: "5000000", ageMs: 500 });

    const live = lane.live(pool);
    // Expected: when the only two answering servers disagree by 100%, must NOT return state: "live" with fabricated midpoint $150!
    expect(live.state).not.toBe("live");
    stop();
  });

  it("PositionsTable must NOT show 'No open positions.' without a word when seats could not be read (walletUnknown=true, seat=undefined)", () => {
    const me = k();
    mocks.wallet = me;
    mocks.account = null;
    // Exactly what readMarketItems (views/read.ts:266) produces when readSeats throws on a missing/corrupted portfolio account:
    // position: null, walletUnknown: true, bySeat: true, seat: undefined
    mocks.markets = [{
      address: k(),
      label: "PENGU",
      asset: "PENGU",
      markPrice: 100n * U,
      funding: { kind: "none" },
      relayCfg: null,
      limits: null,
      limitsInput: null,
      riskCfg: k(),
      position: null,
      walletUnknown: true,
      bySeat: true,
      seat: undefined,
      nowSlot: 1000n,
      status: 0,
    }];

    render(<PositionsTable />);
    // Expected: must warn that positions could not be read, NOT flatly claim "No open positions."!
    expect(screen.queryByTestId("lean-no-positions")).toBeNull();
  });

  it("readMarketItems must NOT set position=null and walletUnknown=false on a seated market when seat has an open position but readLimitsInput fails", async () => {
    const { readMarketItems } = await import("@/lib/engine/addons/views/read");
    const { rcCfgBytes, marketBytes, portfolioBytes } = await import("../engine/addons/rc-bytes");
    const { companions, MktOff } = await import("@percolator/lean");

    const me = k(), dex = k(), percolator = k(), riskProg = k(), mkt = k(), cfg = k(), lpPf = k(), seatPf = k();
    const [seatAddr, seatBump] = companions.poolOrders.deriveSeat(riskProg, cfg, me);

    // Build real version-8 (bySeat) RiskCfg + real Core market + real seat account + real seat portfolio with an OPEN LONG position
    const cfgBuf = rcCfgBytes({ percolator, dex, market: mkt, marketId: 7n, lpPortfolio: lpPf, lpAuth: k() });
    cfgBuf[7] = 8; // ORDERS_VERSION (bySeat = true)

    const mktBuf = marketBytes({ marketId: 7n, status: 0, dex });
    mktBuf.writeBigUInt64LE(100n * U, MktOff.markPrice);
    mktBuf.writeBigUInt64LE(2_000n, MktOff.imBps);
    mktBuf.writeBigUInt64LE(1_000n, MktOff.mmBps);
    mktBuf.writeBigUInt64LE(10n, MktOff.tradeFeeBps);
    mktBuf.writeBigUInt64LE(5n * U, MktOff.oiLong);
    mktBuf.writeBigUInt64LE(5n * U, MktOff.rawBasisLong);

    // Build real Seat bytes matching companions.poolOrders.seatFields layout (SEAT_MAGIC = 0x54534c50 "PLST")
    const seatBuf = Buffer.alloc(companions.poolOrders.SEAT_SIZE);
    seatBuf.writeUInt32LE(0x54534c50, 0);
    seatBuf[4] = seatBump;
    seatBuf[5] = 1; // version
    seatBuf[6] = 0; // asked = false
    seatBuf.writeBigUInt64LE(3n, 8); // seq = 3
    me.toBuffer().copy(seatBuf, 16); // wallet
    cfg.toBuffer().copy(seatBuf, 48); // rcfg
    seatPf.toBuffer().copy(seatBuf, 80); // portfolio

    const seatPfBuf = portfolioBytes({
      dex, owner: seatAddr, capital: 500n * U,
      places: [{ market: mkt, marketId: 7n, side: 1, rawBasis: 5n * U }],
    });

    // LP portfolio is MISSING (returns null) -> readLimitsInput throws -> caught in views/read.ts:253 -> lim = null!
    const acctMap = new Map<string, { owner: PublicKey; data: Buffer; lamports: number; executable: boolean }>([
      [cfg.toBase58(), { owner: riskProg, data: cfgBuf, lamports: 1, executable: false }],
      [mkt.toBase58(), { owner: percolator, data: mktBuf, lamports: 1, executable: false }],
      [seatAddr.toBase58(), { owner: riskProg, data: seatBuf, lamports: 1, executable: false }],
      [seatPf.toBase58(), { owner: percolator, data: seatPfBuf, lamports: 1, executable: false }],
    ]);

    const conn = {
      getSlot: async () => 1000,
      getAccountInfo: async (pk: PublicKey) => acctMap.get(pk.toBase58()) ?? null,
      getMultipleAccountsInfo: async (pks: PublicKey[]) => pks.map((pk) => acctMap.get(pk.toBase58()) ?? null),
      getMultipleAccountsInfoAndContext: async (pks: PublicKey[]) => ({ context: { slot: 1000 }, value: pks.map((pk) => acctMap.get(pk.toBase58()) ?? null) }),
      getProgramAccounts: async () => [],
    };
    const ctx = {
      conn,
      dep: { risk: { program: riskProg, cfgs: [cfg] } },
      lean: {
        deployment: { programs: { percolator }, dex, quoteMint: k() },
        getMarkets: async () => [],
        findAccount: async () => null,
        accountOf: (addr: PublicKey, p: { owner: PublicKey; capital: bigint; legs: { rawBasis: bigint; side: number }[] }) => ({
          address: addr, owner: p.owner, capital: p.capital, lockedMargin: 0n, equity: p.capital,
          totalMaintenanceMargin: 0n, totalInitialMargin: 0n, bookedFlat: 0n,
          positions: p.legs.filter((l) => l.rawBasis > 0n).map((l) => ({
            marketId: "M", symbol: "M", side: "long" as const, size: l.rawBasis, rawSize: l.rawBasis,
            closeSize: l.rawBasis, notional: (l.rawBasis * 100n * U) / U, unsettledPnl: 0n, bookedPnl: 0n, pnl: 0n, maintenanceMargin: 50n * U,
          })),
        }),
      },
    } as never;

    const items = await readMarketItems(ctx, me);
    const it0 = items.find((x) => x.address.equals(mkt))!;
    expect(it0).toBeTruthy();
    // Sanity: seat WAS successfully read and holds the trader's 5-unit LONG position!
    expect(it0.seat?.account.positions).toHaveLength(1);
    // Expected: it0.position MUST reflect the seat's open position (or mark walletUnknown=true), NEVER position=null + walletUnknown=false!
    expect(it0.position !== null || it0.walletUnknown === true).toBe(true);
  });
});
