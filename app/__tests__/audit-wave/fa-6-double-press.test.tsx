// @vitest-environment happy-dom
/** fa-6 (final review A, 26 Dec): one press at a time for each wallet and market. The guard in hooks/lean/addons/useSeat.ts `act` (`while (g.inflight)`) had no row that noticed when it was gone. */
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

const U1 = 10n * U;
describe("a second press on the same wallet and market while the first one is out", () => {
  beforeEach(() => vi.clearAllMocks()); afterEach(() => cleanup());
  const open = async () => {
    const t = setup(); const { result } = renderHook(() => useSeat(t.ctx, t.itemA, async () => {}), { wrapper: wrap }); await waitFor(() => expect(result.current.view).toBeTruthy());
    let finish!: (ok: boolean) => void; mockState.runPlan.mockImplementationOnce(() => new Promise((res, rej) => { finish = (ok) => (ok ? res({ signature: "sigA", plan: { label: "deposit", closes: false } }) : rej(new Error("declined"))); })); mockState.runPlan.mockResolvedValue({ signature: "sigB", plan: { label: "deposit", closes: false } });
    return { result, finish: (ok: boolean) => finish(ok) };
  };
  it("two clicks in the same moment, before anything was drawn again: one request to the wallet", async () => {
    const { result, finish } = await open(), said: string[] = []; let one!: Promise<boolean>, two!: Promise<boolean>;
    act(() => { one = result.current.enter(U1, false, (o) => said.push(`one ${o}`)); two = result.current.enter(U1, false, (o) => said.push(`two ${o}`)); });
    await waitFor(() => expect(mockState.runPlan).toHaveBeenCalled()); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); expect(mockState.runPlan).toHaveBeenCalledTimes(1); expect(said).toEqual(["two failed"]);
    await act(async () => { finish(true); await one; await two; }); expect(await two).toBe(false); expect(mockState.runPlan).toHaveBeenCalledTimes(1);
  });
  it("a different button of the same market waits too, and once the first press is over the next one goes", async () => {
    const { result, finish } = await open(); let one!: Promise<boolean>; act(() => { one = result.current.enter(U1, false); }); await waitFor(() => expect(mockState.runPlan).toHaveBeenCalledTimes(1)); expect(result.current.busy).not.toBeNull();
    let two = true; await act(async () => { two = await result.current.leave(U1); }); expect(two).toBe(false); expect(mockState.runPlan).toHaveBeenCalledTimes(1);
    await act(async () => { finish(false); await one; }); await waitFor(() => expect(result.current.busy).toBeNull()); await act(async () => { await result.current.enter(U1, false); }); expect(mockState.runPlan).toHaveBeenCalledTimes(2);
  });
});
