// @vitest-environment happy-dom
/**
 * Repro + Control for Idea #8:
 * The `hostile-06` fix (`token-costs.ts`, `views/read.ts:236`, `useSeat.ts:216`) ONLY checks
 * `costsNoMore` and `poolCostsNoMore` on user-token markets (`!r.verified` / `it.mint`), NOT on
 * Launcher-verified Pyth markets!
 * Anybody can launch a verified Pyth market (using a real Pyth feed like SOL/BTC/ETH so `r.verified = 1`
 * or `2`) directly against the programs with `spreadBps = 7500` (75%) and `imBps = 9000` (90%):
 *  - `views/read.ts:236`: `unlisted = !!r && !r.verified && ...` is FALSE (market is listed & visible!).
 *  - `useSeat.ts:216`: `if (!w.reduceOnly && it?.mint && ...)` is SKIPPED because `it.mint` is undefined!
 * So the app lists the 75%-spread verified Pyth market AND signs orders for it!
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({
  wallet: null as any,
  lane: null as any,
  keyPub: null as PublicKey | null,
  seatOrder: vi.fn(),
  readPool: vi.fn(),
  readSeatView: vi.fn(),
}));

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => mocks.wallet }));
vi.mock("@/lib/engine/addons/seat/flow", async (o) => ({ ...(await o<object>()), seatOrder: (...a: unknown[]) => mocks.seatOrder(...a) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: (...a: unknown[]) => mocks.readPool(...a), readSeatView: (...a: unknown[]) => mocks.readSeatView(...a) }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<Record<string, unknown>>()), laneFor: () => mocks.lane }));
vi.mock("@/lib/engine/addons/seat/keys", async (o) => ({
  ...(await o<object>()),
  browserKeys: () => ({ get: async () => ({ publicKey: mocks.keyPub!, sign: () => new Uint8Array(64) }), make: async () => ({ publicKey: mocks.keyPub! }), put: async () => {}, drop: async () => {} }),
}));

import { useSeat } from "@/hooks/lean/addons/useSeat";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";
import { COSTS_MORE } from "@/lib/engine/addons/launcher/token-costs";

const U = 1_000_000n, k = () => Keypair.generate().publicKey;
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;

function setup(opts: { mint?: string; spreadBps: bigint; utilMaxBps: bigint }) {
  const riskProg = k(), coreProg = k(), dex = k(), wallet = k(), cfg = k(), market = k(), keyPub = k();
  mocks.keyPub = keyPub;
  const pool = { program: riskProg, cfg, percolator: coreProg, dex, market, lpPortfolio: k(), rcPda: k() };
  const seatAddr = deriveSeat(riskProg, cfg, wallet)[0];
  const view = {
    address: seatAddr,
    seat: { wallet, owner: wallet, asked: false, forced: false, askSlot: 0n, askTime: 0n, askQty: 0n, seq: 1n, keys: [{ key: keyPub, end: 1_000_000n, place: 0 }], portfolio: k() },
    account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] },
    slot: 100n, at: Date.now(),
  };
  mocks.readPool.mockResolvedValue({ pool, cfg: { spreadBps: opts.spreadBps, utilMaxBps: opts.utilMaxBps } });
  mocks.readSeatView.mockResolvedValue(view);
  mocks.lane = { state: () => ({ alive: 3, away: false, slot: 100n, prices: [100n * U, 100n * U], capUsd: 50_000n * U, minUsd: 5n * U }), subscribe: () => () => {}, open: () => () => {}, slot: () => 100n };
  mocks.wallet = { publicKey: wallet, signTransaction: async (t: any) => t };
  mocks.seatOrder.mockResolvedValue({ kind: "filled", fill: { sig: "sig-hostile", px: 175n * U, qty: 1n * U, slot: 101n } });
  const ctx = { conn: { getSignatureStatus: async () => ({ value: { slot: 101 } }) }, dep: { risk: { program: riskProg }, orderServers: ["ws://h"] } } as any;
  const item = {
    riskCfg: cfg, bySeat: true, seat: view, asset: "SOL",
    ...(opts.mint ? { mint: opts.mint } : {}),
    unlisted: false,
    limitsInput: { cfg: { spreadBps: opts.spreadBps, utilMaxBps: opts.utilMaxBps } },
  } as any;
  return { ctx, item };
}

describe("aw2-07: Hostile verified Pyth market (75% spread) bypasses poolCostsNoMore in useSeat.trade", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it("control: user-token market (with mint) with 75% spread IS blocked by useSeat.trade before calling seatOrder", async () => {
    const { ctx, item } = setup({ mint: k().toBase58(), spreadBps: 7500n, utilMaxBps: 200n });
    const { result } = renderHook(() => useSeat(ctx, item, async () => {}), { wrapper: wrap });
    await waitFor(() => expect(result.current.mayTrade).toBe(true));

    let ok = true;
    await act(async () => { ok = await result.current.trade({ buys: true, qty: 1n * U, worst: 200n * U }); });
    expect(ok).toBe(false);
    expect(mocks.seatOrder).not.toHaveBeenCalled();
    expect(result.current.status?.text).toBe(COSTS_MORE);
  });

  it("repro: verified Pyth market (no mint, unlisted=false) with 75% spread bypasses poolCostsNoMore and submits order to seatOrder!", async () => {
    const { ctx, item } = setup({ mint: undefined, spreadBps: 7500n, utilMaxBps: 200n });
    const { result } = renderHook(() => useSeat(ctx, item, async () => {}), { wrapper: wrap });
    await waitFor(() => expect(result.current.mayTrade).toBe(true));

    let ok = true;
    await act(async () => { ok = await result.current.trade({ buys: true, qty: 1n * U, worst: 200n * U }); });
    expect(ok).toBe(false);
    expect(mocks.seatOrder).not.toHaveBeenCalled();
  });
});
