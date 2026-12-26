// @vitest-environment happy-dom
import { fixtureLimits as TERMS } from "@/__tests__/engine/addons/limits-fixture"; // cheap terms, read: an order that opens may go out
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
import { tellSeat, seatKey } from "@/lib/engine/addons/seat/live";
import { __forgetTypedForTest, useTypedAmount, type Outcome } from "@/hooks/lean/useTypedAmount";

const U = 1_000_000n, k = () => Keypair.generate().publicKey;
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;

async function mountReadySeat(sendResult: any) {
  const riskProg = k(), coreProg = k(), dex = k(), owner = k(), cfg = k(), mkt = k(), lp = k(), portfolio = k();
  const pool = { program: riskProg, cfg, percolator: coreProg, dex, market: mkt, lpPortfolio: lp, rcPda: k() };
  const [seatAddr] = deriveSeat(riskProg, cfg, owner);
  const baseSeat = { wallet: owner, owner, asked: false, forced: false, askSlot: 0n, askTime: 0n, askQty: 0n, seq: 5n, keys: [] as any[], portfolio };
  const view0 = { address: seatAddr, seat: baseSeat, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] }, slot: 100n, at: Date.now() };
  mockState.readPool.mockResolvedValue({ pool, cfg: {} });
  mockState.readSeatView.mockResolvedValue(view0);
  tellSeat(seatKey(cfg, owner), view0 as any);
  mockState.lane = {
    state: () => ({ alive: 3, away: false, slot: 100n, prices: [100n * U, 100n * U], capUsd: 10_000n * U, minUsd: 5n * U }),
    subscribe: () => () => {}, open: () => () => {}, slot: () => 100n,
    send: async (_d: any, _o: any, _k: any, stage: any) => { stage?.("sent"); return sendResult; },
  };
  const conn = {
    getAccountInfoAndContext: vi.fn(async () => { throw new Error("rpc timeout"); }),
    getSlot: vi.fn(async () => 100),
    getSignatureStatus: vi.fn(async () => ({ value: { slot: 100 } })),
  };
  mockState.runPlan.mockResolvedValueOnce({ signature: "allowSig", plan: { label: "allow" } });
  mockState.wallet = { publicKey: owner, signTransaction: async (t) => t };
  const ctx = { conn, lean: { deployment: { programs: { percolator: coreProg }, dex }, accountOf: () => view0.account }, dep: { risk: { program: riskProg }, orderServers: [`ws://f03-${mkt.toBase58()}`] } } as any;
  const item = { riskCfg: cfg, bySeat: true, limitsInput: TERMS, seat: view0, asset: "AAA" } as any;
  const hook = renderHook(() => ({ seat: useSeat(ctx, item, async () => {}), box: useTypedAmount("order", mkt.toBase58()) }), { wrapper: wrap });
  await act(async () => { await hook.result.current.seat.enter(0n, true); });
  const myKey = hook.result.current.seat.myKey!;
  const viewWithKey = { ...view0, slot: 101n, at: Date.now() + 1000, seat: { ...baseSeat, keys: [{ place: 0, key: myKey, end: 1_000_000n }] } };
  mockState.readSeatView.mockResolvedValue(viewWithKey);
  act(() => { tellSeat(seatKey(cfg, owner), viewWithKey as any); });
  await waitFor(() => expect(hook.result.current.seat.mayTrade).toBe(true));
  return { ...hook, conn };
}

describe("F03: useSeat optimistic 'filled' settles box as 'landed' and unlocks buttons before chain confirmation", () => {
  beforeEach(() => { vi.clearAllMocks(); __forgetTypedForTest(); });
  afterEach(() => cleanup());

  it("control: when server returns 'late' and chain check fails (unsure), done is called once with 'unknown'", async () => {
    const { result } = await mountReadySeat({ kind: "late" });
    act(() => { result.current.box.type("100"); });
    vi.useFakeTimers();
    try {
      const outcomes: Outcome[] = [];
      const orig = result.current.box.sending();
      const p = result.current.seat.trade({ buys: true, qty: 1n * U, worst: 105n * U }, undefined, (o) => { outcomes.push(o); orig(o); });
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      await act(async () => { await p; });
      expect(outcomes).toEqual(["unknown"]);
      expect(result.current.seat.status?.unsure).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it("repro: when server returns 'filled' and chain check fails (unsure), done('landed') and setBusy(null) already fired before confirmation", async () => {
    const { result, conn } = await mountReadySeat({ kind: "filled", fill: { sig: "unconfirmedSig", slot: 101n, px: 100n * U, qty: 1n * U, exit: false } });
    act(() => { result.current.box.type("100"); });
    vi.useFakeTimers();
    try {
      const outcomes: Outcome[] = [];
      let busyDuringCheck: string | null = "unset";
      conn.getAccountInfoAndContext.mockImplementation(async () => {
        throw new Error("rpc timeout");
      });
      const orig = result.current.box.sending();
      let p!: Promise<boolean>;
      await act(async () => { p = result.current.seat.trade({ buys: true, qty: 1n * U, worst: 105n * U }, undefined, (o) => { outcomes.push(o); orig(o); }); await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      busyDuringCheck = result.current.seat.busy; // the server has said "filled" and the chain has not answered yet
      expect(outcomes).toEqual([]);
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      await act(async () => { await p; });
      expect(busyDuringCheck).not.toBeNull();
      expect(outcomes).toEqual(["unknown"]);
    } finally { vi.useRealTimers(); }
  });
});
