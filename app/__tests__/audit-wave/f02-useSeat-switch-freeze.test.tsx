// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";

const mockState = vi.hoisted(() => ({
  wallet: null as null | { publicKey: PublicKey | null; signTransaction: (tx: any) => Promise<any> },
  lane: null as any,
  runPlan: vi.fn(),
  readSeatView: vi.fn(),
  readPool: vi.fn(),
}));

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => mockState.wallet ?? { publicKey: null } }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => mockState.runPlan(...a) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: (...a: unknown[]) => mockState.readPool(...a), readSeatView: (...a: unknown[]) => mockState.readSeatView(...a) }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<Record<string, unknown>>()), laneFor: () => mockState.lane }));

import { useSeat } from "@/hooks/lean/addons/useSeat";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";

const U = 1_000_000n, k = () => Keypair.generate().publicKey;
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;

function setup() {
  const riskProg = k(), coreProg = k(), dex = k(), walletA = k(), cfgA = k(), cfgB = k(), mktA = k(), mktB = k();
  const poolA = { program: riskProg, cfg: cfgA, percolator: coreProg, dex, market: mktA, lpPortfolio: k(), rcPda: k() };
  const poolB = { program: riskProg, cfg: cfgB, percolator: coreProg, dex, market: mktB, lpPortfolio: k(), rcPda: k() };
  mockState.readPool.mockImplementation(async (_c: any, cfg: PublicKey) => ({ pool: cfg.equals(cfgA) ? poolA : poolB, cfg: {} }));
  const mkView = (pool: typeof poolA, owner: PublicKey) => ({
    address: deriveSeat(riskProg, pool.cfg, owner)[0],
    seat: { wallet: owner, owner, asked: false, forced: false, askSlot: 0n, askTime: 0n, askQty: 0n, seq: 1n, keys: [], portfolio: k() },
    account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] },
    slot: 100n, at: Date.now(),
  });
  mockState.readSeatView.mockImplementation(async (_c: any, pool: typeof poolA, owner: PublicKey) => mkView(pool, owner));
  mockState.lane = { state: () => ({ alive: 3, away: false, slot: 100n, prices: [100n * U, 100n * U], capUsd: 10_000n * U, minUsd: 5n * U }), subscribe: () => () => {}, open: () => () => {}, slot: () => 100n };
  mockState.wallet = { publicKey: walletA, signTransaction: async (t) => t };
  const ctx = { conn: { getSignatureStatus: async () => ({ value: { slot: 101 } }) }, dep: { risk: { program: riskProg }, orderServers: ["ws://f02"] } } as any;
  const itemA = { riskCfg: cfgA, bySeat: true, seat: mkView(poolA, walletA), asset: "AAA" } as any;
  const itemB = { riskCfg: cfgB, bySeat: true, seat: mkView(poolB, walletA), asset: "BBB" } as any;
  return { riskProg, walletA, cfgB, ctx, itemA, itemB };
}

describe("F02: useSeat switching markets/wallets while a press is in flight freezes the new market/wallet", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it("control: switching to Market B when Market A has no press in flight leaves Market B idle and actionable", async () => {
    const { riskProg, walletA, cfgB, ctx, itemA, itemB } = setup();
    mockState.runPlan.mockResolvedValue({ signature: "sigB", plan: { label: "deposit", closes: false } });
    const { result, rerender } = renderHook(({ it }) => useSeat(ctx, it, async () => {}), { initialProps: { it: itemA }, wrapper: wrap });
    rerender({ it: itemB });
    await waitFor(() => expect(result.current.view?.address.equals(deriveSeat(riskProg, cfgB, walletA)[0])).toBe(true));
    expect(result.current.busy).toBeNull();
    let okB = false;
    await act(async () => { okB = await result.current.enter(10n * U, false); });
    expect(okB).toBe(true);
    expect(mockState.runPlan).toHaveBeenCalledTimes(1);
  });

  it("repro: switching to Market B while Market A's press is pending leaves Market B stuck with Market A's busy spinner and drops clicks", async () => {
    const { riskProg, walletA, cfgB, ctx, itemA, itemB } = setup();
    let finishA!: () => void;
    mockState.runPlan
      .mockImplementationOnce(() => new Promise((res) => { finishA = () => res({ signature: "sigA", plan: { label: "deposit", closes: false } }); }))
      .mockResolvedValueOnce({ signature: "sigB", plan: { label: "deposit", closes: false } });

    const { result, rerender } = renderHook(({ it }) => useSeat(ctx, it, async () => {}), { initialProps: { it: itemA }, wrapper: wrap });
    let pA!: Promise<boolean>;
    act(() => { pA = result.current.enter(10n * U, false); });
    await waitFor(() => expect(result.current.busy).toBe("deposit"));
    await waitFor(() => expect(finishA).toBeTypeOf("function"));

    rerender({ it: itemB });
    await waitFor(() => expect(result.current.view?.address.equals(deriveSeat(riskProg, cfgB, walletA)[0])).toBe(true));

    const busyOnB = result.current.busy;
    let okB = false;
    await act(async () => { okB = await result.current.enter(10n * U, false); });
    finishA();
    await act(async () => { await pA; });

    expect(busyOnB).toBeNull();
    expect(okB).toBe(true);
  });
});
