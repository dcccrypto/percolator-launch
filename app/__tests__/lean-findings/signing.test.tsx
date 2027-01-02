// @vitest-environment happy-dom
/**
 * What the page must never do: (what is signed differs from what was shown: market/wallet switch while pending, two-tab partial close double-reduction).
 * Each test asserts the EXPECTED safe behavior.
 */
import { fixtureLimits as TERMS } from "@/__tests__/engine/addons/limits-fixture"; // cheap terms, read: an order that opens may go out
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, cleanup } from "@testing-library/react";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import type { SeatView } from "@/lib/engine/addons/seat/read";
import { tellSeat, seatKey } from "@/lib/engine/addons/seat/live";

const U = 1_000_000n;
const walletA = Keypair.generate().publicKey;
const walletB = Keypair.generate().publicKey;
const cfgA = Keypair.generate().publicKey;
const cfgB = Keypair.generate().publicKey;
const mktA = Keypair.generate().publicKey;
const mktB = Keypair.generate().publicKey;
const riskProg = Keypair.generate().publicKey;
const keyPub = Keypair.generate().publicKey;

const wState = vi.hoisted(() => ({
  pk: null as PublicKey | null,
  signTransaction: vi.fn(async (tx: unknown) => tx),
}));

vi.mock("@/hooks/useWalletCompat", () => ({
  useWalletCompat: () => ({ publicKey: wState.pk, signTransaction: wState.signTransaction }),
  useConnectionCompat: () => ({ connection: {} }),
}));

const seatMocks = vi.hoisted(() => ({
  readSeatView: vi.fn(),
  readPool: vi.fn(),
  planEnter: vi.fn(),
  planAskClose: vi.fn(async () => ({ label: "close with your wallet", instructions: [], signers: [] })),
  seatOrder: vi.fn(),
  sendTx: vi.fn(),
  keyGet: vi.fn(),
  laneState: vi.fn(),
  readLiquidity: vi.fn(),
  planLpWithdraw: vi.fn(),
  simulatePlan: vi.fn(),
}));

vi.mock("@/lib/tx", async (orig) => ({
  ...(await orig<typeof import("@/lib/tx")>()),
  sendTx: (...a: unknown[]) => seatMocks.sendTx(...a),
}));
vi.mock("@/lib/engine/addons/seat/keys", () => ({
  browserKeys: () => ({
    get: (...a: unknown[]) => seatMocks.keyGet(...a),
    make: async () => ({ publicKey: keyPub, kept: true, sign: async () => new Uint8Array(64) }),
    put: async () => {},
    drop: async () => {},
  }),
}));
vi.mock("@/lib/engine/addons/seat/read", async (orig) => ({
  ...(await orig<typeof import("@/lib/engine/addons/seat/read")>()),
  readPool: (...a: unknown[]) => seatMocks.readPool(...a),
  readSeatView: (...a: unknown[]) => seatMocks.readSeatView(...a),
  keyWorks: () => true,
}));
vi.mock("@/lib/engine/addons/seat/plans", async (orig) => ({
  ...(await orig<typeof import("@/lib/engine/addons/seat/plans")>()),
  planEnter: (...a: unknown[]) => seatMocks.planEnter(...a),
  planAskClose: () => seatMocks.planAskClose(),
}));
vi.mock("@/lib/engine/addons/seat/flow", async (orig) => ({
  ...(await orig<typeof import("@/lib/engine/addons/seat/flow")>()),
  seatOrder: (...a: unknown[]) => seatMocks.seatOrder(...a),
}));
vi.mock("@/lib/engine/addons/seat/servers", async (orig) => ({
  ...(await orig<typeof import("@/lib/engine/addons/seat/servers")>()),
  laneFor: () => ({
    subscribe: () => () => {},
    open: () => () => {},
    slot: () => 1000n,
    state: (...a: unknown[]) => seatMocks.laneState(...a),
  }),
}));

import { useSeat } from "@/hooks/lean/addons/useSeat";
import { useWatchWallet } from "@/hooks/lean/usePress";
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { withdrawPress } from "@/lib/engine/addons/views/lp-withdraw";

function makeSeatView(cfg: PublicKey, owner: PublicKey, seq: bigint, size: bigint): SeatView {
  return {
    address: Keypair.generate().publicKey,
    at: Date.now(),
    slot: 1000n,
    seat: {
      version: 8, pool: cfg, owner, portfolio: Keypair.generate().publicKey,
      seq, asked: false, forced: false, askSlot: 0n, askTime: 0n, askQty: 0n, askWorst: 0n,
      keys: [{ place: 0, key: keyPub, end: 2_000_000n }],
    } as never,
    account: {
      address: Keypair.generate().publicKey, owner, capital: 500n * U, lockedMargin: 0n, equity: 500n * U,
      totalMaintenanceMargin: 0n, totalInitialMargin: 0n, bookedFlat: 0n,
      positions: size > 0n ? [{
        marketId: "M", symbol: "M", side: "long", size, rawSize: size, closeSize: size,
        notional: size * 100n, unsettledPnl: 0n, bookedPnl: 0n, pnl: 0n, maintenanceMargin: 10n * U,
      }] : [],
    },
  };
}

const makeCtx = () => ({
  conn: {
    getSignatureStatus: async () => ({ value: { slot: 1001 } }),
    getSlot: async () => 1000,
    getAccountInfo: async () => null,
    getMultipleAccountsInfo: async () => [],
  },
  dep: { risk: { program: riskProg }, orderServers: ["wss://s1", "wss://s2", "wss://s3"] },
  lean: { isTransientError: () => false, explainError: (e: unknown) => String(e), deployment: { programs: { percolator: Keypair.generate().publicKey }, dex: Keypair.generate().publicKey, quoteMint: Keypair.generate().publicKey } },
}) as never;

beforeEach(() => {
  vi.clearAllMocks();
  wState.pk = walletA;
  seatMocks.keyGet.mockResolvedValue({ publicKey: keyPub, kept: true, sign: async () => new Uint8Array(64) });
  seatMocks.laneState.mockReturnValue({ alive: 3, away: false, slot: 1000n, prices: [100n * U, 100n * U, 100n * U], capUsd: 10_000n * U, minUsd: 5n * U });
  seatMocks.readPool.mockImplementation(async (_ctx: unknown, cfg: PublicKey) => ({
    pool: { program: riskProg, cfg, percolator: Keypair.generate().publicKey, dex: Keypair.generate().publicKey, market: cfg.equals(cfgA) ? mktA : mktB, lpPortfolio: Keypair.generate().publicKey, rcPda: Keypair.generate().publicKey },
  }));
  // Real sendTx invokes wallet.signTransaction — intercept here to prove whether untilStopped blocked the wallet prompt!
  seatMocks.sendTx.mockImplementation(async ({ wallet }: { wallet: { signTransaction: (tx: Transaction) => Promise<Transaction> } }) => {
    await wallet.signTransaction(new Transaction());
    return "txSig";
  });
});

afterEach(() => cleanup());

describe("what is signed differs from what was shown", () => {
  it("switching from Market A to Market B (same wallet) while Market A's deposit+trade is preparing must NOT prompt wallet or send Market A's order", async () => {
    const ctx = makeCtx();
    let releasePlan!: (p: unknown) => void;
    seatMocks.planEnter.mockImplementation(() => new Promise((r) => { releasePlan = r; }));
    seatMocks.readSeatView.mockResolvedValue(makeSeatView(cfgA, walletA, 1n, 0n));
    seatMocks.seatOrder.mockResolvedValue({ kind: "filled", fill: { sig: "sigA", slot: 1002n, px: 100n * U, qty: 1n * U, exit: false } });

    const itemA = { riskCfg: cfgA, bySeat: true as const, limitsInput: TERMS, seat: null, asset: "TOKA" };
    const itemB = { riskCfg: cfgB, bySeat: true as const, limitsInput: TERMS, seat: null, asset: "TOKB" };

    const { result, rerender } = renderHook(
      ({ it0 }) => useSeat(ctx, it0, async () => {}),
      { initialProps: { it0: itemA } },
    );

    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.trade({ buys: true, qty: 1n * U, worst: 103n * U }, { amount: 100n * U });
    });

    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(seatMocks.planEnter).toHaveBeenCalledTimes(1);

    // User switches to Market B (same wallet A!) BEFORE Market A's wallet prompt opens
    rerender({ it0: itemB });

    // Now Market A's slow planEnter resolves
    await act(async () => {
      releasePlan({ label: "open your account here", instructions: [], signers: [] });
      await pending;
    });

    // Expected: Market A's wallet prompt AND browser-signed order MUST be aborted!
    expect(wState.signTransaction).not.toHaveBeenCalled();
    expect(seatMocks.seatOrder).not.toHaveBeenCalled();
  });

  it("switching wallet A -> B while wallet A's deposit is confirming must NOT sign and submit wallet A's trade order afterwards", async () => {
    const ctx = makeCtx();
    let releaseConfirm!: (sig: string) => void;
    seatMocks.planEnter.mockResolvedValue({ label: "open your account here", instructions: [], signers: [] });
    seatMocks.sendTx.mockImplementation(async ({ wallet }: { wallet: { signTransaction: (tx: Transaction) => Promise<Transaction> } }) => {
      await wallet.signTransaction(new Transaction());
      return new Promise<string>((r) => { releaseConfirm = r; });
    });
    seatMocks.readSeatView.mockResolvedValue(makeSeatView(cfgA, walletA, 1n, 0n));
    seatMocks.seatOrder.mockResolvedValue({ kind: "filled", fill: { sig: "sigA", slot: 1002n, px: 100n * U, qty: 1n * U, exit: false } });

    const itemA = { riskCfg: cfgA, bySeat: true as const, limitsInput: TERMS, seat: null, asset: "TOKA" };
    const { result, rerender } = renderHook(() => useSeat(ctx, itemA, async () => {}));

    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.trade({ buys: true, qty: 1n * U, worst: 103n * U }, { amount: 100n * U });
    });
    await act(async () => {
      for (let i = 0; i < 10 && !releaseConfirm; i++) await new Promise((r) => setTimeout(r, 5));
    });
    expect(releaseConfirm).toBeTypeOf("function");

    // User switches wallet A -> wallet B while wallet A's deposit tx is confirming
    wState.pk = walletB;
    rerender();

    // Deposit confirms; trade() must NOT proceed to sign & submit wallet A's order!
    await act(async () => {
      releaseConfirm("depositSigA");
      await pending;
    });

    expect(seatMocks.seatOrder).not.toHaveBeenCalled();
  });

  it("two-tab partial close (50%) must NOT automatically close another 50% when seq incremented because Tab 1 already closed 50%", async () => {
    const ctx = makeCtx();
    const before = makeSeatView(cfgA, walletA, 5n, 100n * U);
    const afterTab1 = makeSeatView(cfgA, walletA, 6n, 50n * U);
    tellSeat(seatKey(cfgA, walletA), before);

    seatMocks.readSeatView.mockResolvedValue(afterTab1);
    seatMocks.seatOrder
      .mockResolvedValueOnce({ kind: "refused", why: "number", text: "Another device was faster." })
      .mockResolvedValueOnce({ kind: "filled", fill: { sig: "secondClose", slot: 1005n, px: 100n * U, qty: 25n * U, exit: true } });

    const itemA = { riskCfg: cfgA, bySeat: true as const, limitsInput: TERMS, seat: before, asset: "TOKA" };
    const { result } = renderHook(() => useSeat(ctx, itemA, async () => {}));
    await act(async () => { await Promise.resolve(); });

    await act(async () => {
      await result.current.close(100n * U, 50);
    });

    // Expected: seeing held changed 100 -> 50 (Tab 1 already reduced it!), Tab 2 MUST NOT silently send a second close!
    expect(seatMocks.seatOrder).toHaveBeenCalledTimes(1);
  });

  it("a close that was pressed goes out although the page was left; an opening does not, and neither goes out for another wallet", async () => {
    const hold = makeSeatView(cfgA, walletA, 5n, 100n * U), itemA = { riskCfg: cfgA, bySeat: true as const, limitsInput: TERMS, seat: hold, asset: "TOKA" }, itemB = { riskCfg: cfgB, bySeat: true as const, limitsInput: TERMS, seat: null, asset: "TOKB" };
    const press = async (how: "close" | "open", then: "market" | "wallet") => {
      cleanup(); seatMocks.seatOrder.mockClear(); wState.pk = walletA; tellSeat(seatKey(cfgA, walletA), hold); seatMocks.readSeatView.mockResolvedValue(hold);
      seatMocks.seatOrder.mockResolvedValue({ kind: "filled", fill: { sig: "s", slot: 1002n, px: 100n * U, qty: U, exit: how === "close" } });
      const { result, rerender } = renderHook(({ it0 }) => useSeat(ctx, it0, async () => {}), { initialProps: { it0: itemA as typeof itemA | typeof itemB } });
      await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
      let free!: (k: unknown) => void; seatMocks.keyGet.mockImplementationOnce(() => new Promise((r) => { free = r; }));
      let pending!: Promise<boolean>; act(() => { pending = how === "close" ? result.current.close(100n * U) : result.current.trade({ buys: true, qty: U, worst: 103n * U }); });
      if (then === "wallet") wState.pk = walletB;
      rerender({ it0: then === "wallet" ? itemA : itemB });
      await act(async () => { free({ publicKey: keyPub, kept: true, sign: async () => new Uint8Array(64) }); await pending; });
      return seatMocks.seatOrder.mock.calls.length;
    };
    const ctx = makeCtx();
    expect([await press("close", "market"), await press("open", "market"), await press("close", "wallet"), await press("open", "wallet")]).toEqual([1, 0, 0, 0]);
  });

  it("a close of all of it does not go again by itself when the position is not what it was: it says so", async () => {
    const cfg = Keypair.generate().publicKey; // a market of its own: whether the page reads before the press then does not hang on how long the row before took
    const before = makeSeatView(cfg, walletA, 15n, 100n * U); tellSeat(seatKey(cfg, walletA), before);
    seatMocks.readSeatView.mockResolvedValueOnce(before).mockResolvedValue(makeSeatView(cfg, walletA, 16n, 50n * U));
    seatMocks.seatOrder.mockResolvedValueOnce({ kind: "refused", why: "number", text: "Another device was faster." }).mockResolvedValueOnce({ kind: "filled", fill: { sig: "s", slot: 1005n, px: 100n * U, qty: 50n * U, exit: true } });
    const ctx = makeCtx(), itemA = { riskCfg: cfg, bySeat: true as const, limitsInput: TERMS, seat: before, asset: "TOKA" };
    const { result } = renderHook(() => useSeat(ctx, itemA, async () => {})); await act(async () => { await Promise.resolve(); });
    await act(async () => { await result.current.close(100n * U, 100); });
    expect(seatMocks.seatOrder).toHaveBeenCalledTimes(1);
    expect(result.current.status?.text).toMatch(/it is smaller now/);
  });

  it("a deposit must NOT prompt Wallet A after user switched to Wallet B while it was being planned", async () => {
    let releasePlan!: (p: unknown) => void;
    seatMocks.planEnter.mockImplementation(() => new Promise((r) => { releasePlan = r; }));
    seatMocks.readSeatView.mockResolvedValue(makeSeatView(cfgA, walletA, 1n, 0n));
    const { result, rerender } = renderHook(() => useSeat(makeCtx(), { riskCfg: cfgA, bySeat: true as const, limitsInput: TERMS, seat: null, asset: "TOKA" }, async () => {}));
    let pending!: Promise<boolean>;
    act(() => { pending = result.current.enter(50n * U, false); });
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(seatMocks.planEnter).toHaveBeenCalledTimes(1);

    // Switch wallet A -> B while the plan is in flight
    wState.pk = walletB;
    rerender();

    await act(async () => { releasePlan({ label: "deposit", instructions: [], signers: [] }); await pending; });

    // Expected: wallet A's signTransaction must NOT be called after switching to wallet B!
    expect(wState.signTransaction).not.toHaveBeenCalled();
  });

  it("Close 50 % pressed on a page that still shows the whole position, after another tab halved it: the FIRST order is not sent", async () => {
    const ctx = makeCtx(), cfg = Keypair.generate().publicKey; // a market this page has not read before
    const shown = { ...makeSeatView(cfg, walletA, 5n, 100n * U), at: Date.now() - 60_000 }; // read a while ago: nothing is sent from memory
    const halved = makeSeatView(cfg, walletA, 6n, 50n * U);
    seatMocks.readSeatView.mockResolvedValueOnce(shown).mockResolvedValue(halved);
    seatMocks.seatOrder.mockResolvedValue({ kind: "filled", fill: { sig: "second", slot: 1005n, px: 100n * U, qty: 25n * U, exit: true } });

    const item = { riskCfg: cfg, bySeat: true as const, limitsInput: TERMS, seat: shown, asset: "TOKC" };
    const { result } = renderHook(() => useSeat(ctx, item, async () => {}));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(result.current.view?.account.positions[0]?.size).toBe(100n * U);

    await act(async () => { await result.current.close(100n * U, 50); });

    expect(seatMocks.seatOrder).not.toHaveBeenCalled();
    expect(result.current.status?.text).toMatch(/it is smaller now/);
  });

  it("the wallet is switched while it is open: what it signed is not sent on", async () => {
    const sent = vi.fn();
    let approve = () => {};
    wState.signTransaction.mockImplementationOnce((tx: unknown) => new Promise((r) => { approve = () => r(tx); }));
    seatMocks.sendTx.mockImplementation(async ({ wallet }: { wallet: { signTransaction: (tx: Transaction) => Promise<Transaction> } }) => {
      await wallet.signTransaction(new Transaction());
      sent();
      return "sig";
    });
    seatMocks.planEnter.mockResolvedValue({ label: "deposit", instructions: [], signers: [] });
    seatMocks.readSeatView.mockResolvedValue(makeSeatView(cfgA, walletA, 1n, 0n));
    const { result, rerender } = renderHook(() => useSeat(makeCtx(), { riskCfg: cfgA, bySeat: true as const, limitsInput: TERMS, seat: null, asset: "TOKA" }, async () => {}));
    let pending!: Promise<boolean>;
    await act(async () => { pending = result.current.enter(50n * U, false); await new Promise((r) => setTimeout(r, 10)); });
    wState.pk = walletB;
    rerender(); // while the wallet is still open
    await act(async () => { approve(); await pending; });

    expect(wState.signTransaction).toHaveBeenCalledTimes(1);
    expect(sent).not.toHaveBeenCalled();
  });

  it("a deposit is out, the wallet changes, it lands: the other wallet is neither blocked by it nor told of it", async () => {
    let land!: () => void;
    seatMocks.sendTx.mockImplementation(() => new Promise<string>((ok) => { land = () => ok("sig"); }));
    seatMocks.planEnter.mockResolvedValue({ label: "deposit", instructions: [], signers: [] });
    seatMocks.readSeatView.mockResolvedValue(makeSeatView(cfgA, walletA, 1n, 0n));
    const { result, rerender } = renderHook(() => useSeat(makeCtx(), { riskCfg: cfgA, bySeat: true as const, limitsInput: TERMS, seat: null, asset: "TOKA" }, async () => {}));
    let pending!: Promise<boolean>;
    await act(async () => { pending = result.current.enter(50n * U, false); await new Promise((r) => setTimeout(r, 10)); });
    expect(result.current.busy).toBe("deposit");
    wState.pk = walletB; rerender();
    expect(result.current).toMatchObject({ busy: null, status: null });
    await act(async () => { land(); await pending; });
    expect(result.current).toMatchObject({ busy: null, status: null });
    wState.pk = walletA; rerender();
    expect(result.current.busy).toBeNull();
  });

  it("the press costs the fast order nothing: with the seat just read, the order goes out without waiting for any read of the chain", async () => {
    const ctx = makeCtx(), cfg = Keypair.generate().publicKey;
    const seen = makeSeatView(cfg, walletA, 5n, 100n * U);
    seatMocks.readSeatView.mockResolvedValue(seen);
    seatMocks.seatOrder.mockReset(); // an answer another test queued and did not use would be given first
    seatMocks.seatOrder.mockResolvedValue({ kind: "filled", fill: { sig: "s", slot: 1002n, px: 100n * U, qty: 50n * U, exit: true } });
    const { result } = renderHook(() => useSeat(ctx, { riskCfg: cfg, bySeat: true as const, limitsInput: TERMS, seat: seen, asset: "TOKD" }, async () => {}));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    seatMocks.readSeatView.mockImplementation(() => new Promise(() => {})); // from the click on, the chain never answers

    act(() => { void result.current.close(100n * U, 50); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    expect(seatMocks.seatOrder).toHaveBeenCalledTimes(1);
  });

  it("Close with your wallet, then another page and another wallet: the first wallet is not asked", async () => {
    const ctx = makeCtx(), cfg = Keypair.generate().publicKey;
    const seen = makeSeatView(cfg, walletA, 5n, 100n * U);
    let answer!: (v: SeatView) => void;
    seatMocks.readSeatView.mockReset().mockResolvedValue(seen);
    const provider = renderHook(() => useWatchWallet(wState.pk?.toBase58() ?? null)); // the app's provider stays when a page goes
    const page = renderHook(() => useSeat(ctx, { riskCfg: cfg, bySeat: true as const, limitsInput: TERMS, seat: seen, asset: "TOKE" }, async () => {}));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    seatMocks.readSeatView.mockImplementation(() => new Promise((r) => { answer = r; }));

    let pending!: Promise<boolean>;
    await act(async () => { pending = page.result.current.askClose(); await new Promise((r) => setTimeout(r, 20)); });
    page.unmount();
    wState.pk = walletB;
    provider.rerender();
    await act(async () => { answer(seen); await pending; });

    expect(wState.signTransaction).not.toHaveBeenCalled();
  });

  it("withdrawPress must NOT prompt Wallet A when caller's stopped() flips true during simulation", async () => {
    // Build minimal real accounts for readLiquidity + planLpWithdraw + simulatePlan using the SDK's real layout
    const { companions } = await import("@percolator/lean");
    const RC = companions.riskController;
    const percolator = Keypair.generate().publicKey;
    const dex = Keypair.generate().publicKey;
    const quoteMint = Keypair.generate().publicKey;
    const lpPortfolio = Keypair.generate().publicKey;
    const vault = Keypair.generate().publicKey;
    const mkt = Keypair.generate().publicKey;

    // Construct a valid RiskCfg buffer via real SDK bytes helper from existing test fixture
    const { rcCfgBytes, portfolioBytes } = await import("../engine/addons/rc-bytes");
    const cfgBuf = rcCfgBytes({ percolator, dex, market: mkt, marketId: 1n, lpPortfolio, lpAuth: walletA });
    const pfBuf = portfolioBytes({ owner: lpPortfolio, dex, capital: 500n * U });
    const destAfterBuf = Buffer.alloc(165);
    destAfterBuf.writeBigUInt64LE(100n * U, 64);

    let releaseSim!: () => void;
    const conn = {
      getAccountInfo: async (pk: PublicKey) => pk.equals(cfgA) ? { owner: riskProg, data: cfgBuf, lamports: 1, executable: false } : null,
      getMultipleAccountsInfo: async () => [null, { owner: percolator, data: pfBuf, lamports: 1, executable: false }, null],
      simulateTransaction: () => new Promise((resolve) => {
        releaseSim = () => resolve({ value: { err: null, logs: [], unitsConsumed: 1000, accounts: [{ data: [destAfterBuf.toString("base64"), "base64"] }] } });
      }),
    };
    const ctx = {
      conn,
      dep: { risk: { program: riskProg } },
      lean: { deployment: { programs: { percolator }, dex, quoteMint }, client: { vaultAccounts: async () => ({ dex, mint: quoteMint, vault }) } },
    } as never;

    let stopped = false;
    const signTx = vi.fn(async (tx: Transaction) => tx);
    const pressPromise = withdrawPress(
      { ctx, wallet: { publicKey: walletA, signTransaction: signTx }, stopped: () => stopped },
      { cfgAddress: cfgA, amount: 100n * U },
    );

    // Wait for simulateTransaction to be called
    for (let i = 0; i < 20 && !releaseSim; i++) await new Promise((r) => setTimeout(r, 5));
    expect(releaseSim).toBeTypeOf("function");

    // User switches wallet / navigates away while simulation is in flight!
    stopped = true;
    releaseSim();
    await pressPromise;

    // Expected: withdrawPress honors d.stopped() and does NOT open walletA's prompt!
    expect(signTx).not.toHaveBeenCalled();
  });
});
